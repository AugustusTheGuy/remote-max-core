import { Failover, type Cmd, type TransportId, type TvTransport } from '../src/transport';

function fake(id: TransportId, o: { up?: boolean; kinds?: Cmd['kind'][]; fail?: number; vol?: number } = {}) {
  const t = {
    id, label: id, up: o.up ?? true, failsLeft: o.fail ?? 0, sent: [] as Cmd[],
    available: async () => t.up,
    supports: (c: Cmd) => (o.kinds ?? ['key', 'volume']).includes(c.kind),
    send: async (c: Cmd) => {
      if (t.failsLeft > 0) { t.failsLeft--; throw new Error(`${id} down`); }
      t.sent.push(c);
    },
    ...(o.vol != null ? { getVolume: async () => o.vol! } : {}),
  };
  return t as TvTransport & typeof t;
}
const opts = { timeoutMs: 200, retries: 2, backoffMs: 1 };
const KEY: Cmd = { kind: 'key', key: 'KEY_INFO' };

test('uses the first transport in priority order', async () => {
  const a = fake('tizen'), b = fake('upnp');
  expect(await new Failover([a, b], opts).send(KEY)).toBe('tizen');
  expect(b.sent).toEqual([]);
});

test('skips unavailable and unsupporting transports, keeping order', async () => {
  const a = fake('tizen', { up: false }), b = fake('upnp', { kinds: ['volume'] }), c = fake('smartthings'), d = fake('ha');
  expect(await new Failover([a, b, c, d], opts).send(KEY)).toBe('smartthings');
  expect(d.sent).toEqual([]);
});

test('fails over to the next transport when one throws', async () => {
  const a = fake('tizen', { fail: 1 }), b = fake('upnp');
  const fo = new Failover([a, b], opts);
  expect(await fo.send(KEY)).toBe('upnp');
  expect(fo.status.transport).toBe('upnp');
});

test('full order tizen → upnp → smartthings → ha → ir → ble', async () => {
  const ids: TransportId[] = ['tizen', 'upnp', 'smartthings', 'ha', 'ir', 'ble'];
  const ts = ids.map((id, i) => fake(id, { fail: i < 5 ? 1 : 0 }));
  expect(await new Failover(ts, { ...opts, retries: 0 }).send(KEY)).toBe('ble');
});

test('queues and retries: a command survives a total outage if a transport comes back', async () => {
  const a = fake('tizen', { fail: 2 });
  const fo = new Failover([a], { ...opts, retries: 3 });
  expect(await fo.send(KEY)).toBe('tizen');
  expect(a.sent).toHaveLength(1);
});

test('rejects after retries are exhausted and reports the error', async () => {
  const fo = new Failover([fake('tizen', { fail: 99 })], opts);
  await expect(fo.send(KEY)).rejects.toThrow('tizen down');
  expect(fo.status.error).toBe('tizen down');
});

test('commands are serialized in order', async () => {
  const a = fake('tizen');
  const fo = new Failover([a], opts);
  await Promise.all(['1', '2', '3'].map((k) => fo.send({ kind: 'key', key: k })));
  expect(a.sent.map((c: any) => c.key)).toEqual(['1', '2', '3']);
  expect(fo.status.queued).toBe(0);
});

test('a hung transport times out and fails over', async () => {
  const a = fake('tizen');
  a.send = () => new Promise(() => {});
  expect(await new Failover([a, fake('upnp')], opts).send(KEY)).toBe('upnp');
});

test('volume readback comes from the first readable transport', async () => {
  const fo = new Failover([fake('tizen'), fake('upnp', { vol: 23 }), fake('smartthings', { vol: 40 })], opts);
  expect(await fo.readVolume()).toEqual({ level: 23, via: 'upnp' });
});
