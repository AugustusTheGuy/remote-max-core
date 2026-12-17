// One command vocabulary for every transport. Transports declare what they can do via supports().
export type Cmd =
  | { kind: 'key'; key: string }
  | { kind: 'keys'; keys: string[]; gapMs?: number } // per-app macros (src/apps.ts)
  | { kind: 'volume'; level: number } // absolute 0–100
  | { kind: 'mute'; on: boolean }
  | { kind: 'power'; on: boolean }
  | { kind: 'launch'; appId: string }
  | { kind: 'input'; source: string } // e.g. 'HDMI1'
  | { kind: 'text'; text: string };

export type TransportId = 'tizen' | 'vizio' | 'upnp' | 'smartthings' | 'ha' | 'ir' | 'ble';

export interface TvTransport {
  id: TransportId;
  label: string;
  /** Configured and (cheaply) reachable right now. */
  available(): Promise<boolean>;
  supports(c: Cmd): boolean;
  send(c: Cmd): Promise<void>;
  /** Absolute volume readback 0–100, if this transport can read it. */
  getVolume?(): Promise<number>;
}

export interface Status {
  transport: TransportId | null;
  latencyMs: number | null;
  queued: number;
  error?: string;
}

const withTimeout = <T>(p: Promise<T>, ms: number) =>
  Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error(`timeout ${ms}ms`)), ms))]);

/**
 * Tries transports in the fixed priority order, skipping ones that are unavailable or can't do the command.
 * Commands are serialized through a queue; if every transport fails, the command stays queued and is retried
 * with backoff (the failover order is re-evaluated each attempt, so a transport coming back is picked up).
 */
export class Failover {
  status: Status = { transport: null, latencyMs: null, queued: 0 };
  private chain: Promise<unknown> = Promise.resolve();
  private listeners = new Set<(s: Status) => void>();

  constructor(
    public transports: TvTransport[],
    private opts = { timeoutMs: 4000, retries: 3, backoffMs: 800 },
  ) {}

  onStatus(fn: (s: Status) => void) {
    this.listeners.add(fn);
    fn(this.status);
    return () => this.listeners.delete(fn);
  }

  private emit(patch: Partial<Status>) {
    this.status = { ...this.status, ...patch };
    this.listeners.forEach((l) => l(this.status));
  }

  /** Transports that could handle `c`, in priority order. */
  async candidates(c: Cmd): Promise<TvTransport[]> {
    const out: TvTransport[] = [];
    for (const t of this.transports) {
      if (!t.supports(c)) continue;
      if (await t.available().catch(() => false)) out.push(t);
    }
    return out;
  }

  send(c: Cmd): Promise<TransportId> {
    this.emit({ queued: this.status.queued + 1 });
    const run = this.chain.then(() => this.attempt(c)).finally(() => this.emit({ queued: this.status.queued - 1 }));
    this.chain = run.catch(() => {});
    return run;
  }

  private async attempt(c: Cmd): Promise<TransportId> {
    let lastErr: unknown = new Error('no transport supports this command');
    for (let i = 0; i <= this.opts.retries; i++) {
      if (i) await new Promise((r) => setTimeout(r, this.opts.backoffMs * i));
      for (const t of await this.candidates(c)) {
        const t0 = performance.now();
        try {
          await withTimeout(t.send(c), this.opts.timeoutMs);
          this.emit({ transport: t.id, latencyMs: Math.round(performance.now() - t0), error: undefined });
          return t.id;
        } catch (e) {
          lastErr = e;
        }
      }
    }
    const error = lastErr instanceof Error ? lastErr.message : String(lastErr);
    this.emit({ error });
    throw new Error(error);
  }

  /** First transport (in priority order) that can read absolute volume. */
  async readVolume(): Promise<{ level: number; via: TransportId } | null> {
    for (const t of this.transports) {
      if (!t.getVolume || !(await t.available().catch(() => false))) continue;
      const t0 = performance.now();
      try {
        const level = await withTimeout(t.getVolume(), this.opts.timeoutMs);
        if (!this.status.queued) this.emit({ transport: t.id, latencyMs: Math.round(performance.now() - t0), error: undefined });
        return { level, via: t.id };
      } catch {
        /* next */
      }
    }
    return null;
  }
}
