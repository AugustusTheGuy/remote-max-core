import { VolumeSync, type VolumeView } from '../src/volume';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function setup() {
  const writes: number[] = [];
  const views: VolumeView[] = [];
  const vs = new VolumeSync(async (l) => void writes.push(l), (v) => views.push(v), { debounceMs: 250, settleMs: 1500 });
  return { vs, writes, views };
}

test('debounces rapid slider input into one absolute write', () => {
  const { vs, writes } = setup();
  for (const v of [10, 15, 20, 23]) { vs.userSet(v); vi.advanceTimersByTime(50); }
  vi.advanceTimersByTime(300);
  expect(writes).toEqual([23]);
});

test('clamps to 0–100', () => {
  const { vs, writes } = setup();
  vs.userSet(140);
  vi.advanceTimersByTime(300);
  expect(writes).toEqual([100]);
});

test('polls do not fight dragging or an in-flight write', () => {
  const { vs } = setup();
  vs.polled(59);
  vs.setDragging(true);
  vs.userSet(23);
  vs.polled(59); // stale TV value while dragging
  expect(vs.current.level).toBe(23);
  vs.setDragging(false);
  vs.polled(59); // write still debouncing
  expect(vs.current).toEqual({ level: 23, state: 'pending' });
  vi.advanceTimersByTime(300);
  vs.polled(59); // within settle window
  expect(vs.current.level).toBe(23);
});

test('reconcile: readback equal to target = verified', () => {
  const { vs } = setup();
  vs.userSet(23);
  vi.advanceTimersByTime(300 + 1500);
  vs.polled(23);
  expect(vs.current).toEqual({ level: 23, state: 'verified' });
});

test('reconcile: readback differs = drift, and slider snaps to TV truth', () => {
  const { vs } = setup();
  vs.userSet(23);
  vi.advanceTimersByTime(1800);
  vs.polled(30);
  expect(vs.current).toEqual({ level: 30, state: 'drift' });
});

test('external change (physical remote) is adopted on next poll', () => {
  const { vs } = setup();
  vs.polled(20);
  vs.polled(27);
  expect(vs.current).toEqual({ level: 27, state: 'verified' });
});

test('failed write shows drift', async () => {
  const vs = new VolumeSync(() => Promise.reject(new Error('x')), () => {});
  vs.userSet(5);
  await vi.advanceTimersByTimeAsync(300);
  expect(vs.current.state).toBe('drift');
});
