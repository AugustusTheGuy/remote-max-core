// Keeps the slider honest: the TV's polled volume is the truth; user writes are debounced and then verified.
export type VolumeState = 'verified' | 'drift' | 'pending' | 'unknown';

export interface VolumeView {
  level: number | null; // what the slider should show
  state: VolumeState;
}

export class VolumeSync {
  private view: VolumeView = { level: null, state: 'unknown' };
  private target: number | null = null; // last value we asked the TV for
  private writeTimer: ReturnType<typeof setTimeout> | null = null;
  private settleUntil = 0; // ignore polls until the TV has had time to apply our write
  private dragging = false;

  constructor(
    private write: (level: number) => Promise<unknown>,
    private onChange: (v: VolumeView) => void,
    private opts = { debounceMs: 250, settleMs: 1500 },
  ) {}

  get current() {
    return this.view;
  }

  private set(v: Partial<VolumeView>) {
    this.view = { ...this.view, ...v };
    this.onChange(this.view);
  }

  setDragging(on: boolean) {
    this.dragging = on;
  }

  /** Slider moved / ± pressed. Coalesces rapid input into one absolute write. */
  userSet(level: number) {
    level = Math.max(0, Math.min(100, Math.round(level)));
    this.target = level;
    this.set({ level, state: 'pending' });
    if (this.writeTimer) clearTimeout(this.writeTimer);
    this.writeTimer = setTimeout(() => {
      this.writeTimer = null;
      this.settleUntil = Date.now() + this.opts.settleMs;
      this.write(level).catch(() => this.set({ state: 'drift' }));
    }, this.opts.debounceMs);
  }

  /** Poll result from UPnP/SmartThings/HA. */
  polled(level: number) {
    // Don't fight the finger or an in-flight write.
    if (this.dragging || this.writeTimer || Date.now() < this.settleUntil) return;
    if (this.target !== null) {
      const ok = level === this.target;
      this.target = null;
      this.set({ level, state: ok ? 'verified' : 'drift' });
      return;
    }
    // No write outstanding: any change came from the TV (physical remote etc.). Adopt it.
    this.set({ level, state: 'verified' });
  }

  pollFailed() {
    if (this.view.state !== 'pending') this.set({ state: 'unknown' });
  }
}
