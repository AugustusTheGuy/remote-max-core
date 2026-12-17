import { parseSamsung, parseVizio, slug } from '../src/tvs';

// Trimmed example discovery responses (sanitized).
const SAMSUNG = { device: { OS: 'Tizen', name: '[TV] Samsung Smart TV', modelName: 'TIZEN-TV-MODEL', wifiMac: 'AA:BB:CC:00:00:02' } };
const VIZIO = { STATUS: { RESULT: 'SUCCESS' }, ITEMS: [{ VALUE: { MODEL_NAME: 'VIZIO-TV-MODEL', CAST_NAME: 'Smart TV', SETTINGS_ROOT: 'tv_settings' } }] };

test('identifies a Samsung Tizen TV', () => {
  expect(parseSamsung('192.168.1.50', SAMSUNG)).toEqual({
    id: 'aa:bb:cc:00:00:02', brand: 'samsung', name: 'Samsung Smart TV', model: 'TIZEN-TV-MODEL',
    host: '192.168.1.50', mac: 'AA:BB:CC:00:00:02', irDevice: 'samsung_smart_tv',
  });
});

test('identifies a Vizio SmartCast TV', () => {
  expect(parseVizio('192.168.1.51', VIZIO)).toMatchObject({ brand: 'vizio', name: 'Smart TV', model: 'VIZIO-TV-MODEL', host: '192.168.1.51' });
});

test('rejects non-TV answers', () => {
  expect(parseSamsung('x', { device: { OS: 'Linux' } })).toBeNull();
  expect(parseSamsung('x', {})).toBeNull();
  expect(parseVizio('x', { STATUS: { RESULT: 'REQUIRES_PAIRING' } })).toBeNull();
});

test('slug makes Broadlink device names', () => {
  expect(slug('[TV] Samsung Smart TV (Living Room)')).toBe('samsung_smart_tv_living_room');
  expect(slug('Bedroom TV')).toBe('bedroom_tv');
});
