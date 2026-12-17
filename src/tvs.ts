// TV list + "Scan / Set up TVs": finds TVs over Bonjour (or by IP), identifies brand/model, and switches the active TV.
// Control pathways per TV: LAN (Samsung Tizen+UPnP, Vizio SmartCast), IR (Broadlink via HA, or the ESP32 BLE bridge).
import { TvNative, isNative } from './native';
import { loadSettings, saveSettings, type Brand, type Settings } from './settings';

export interface TvProfile {
  id: string; // stable: wifi MAC / serial / 'ir:<name>'
  brand: Brand;
  name: string;
  model: string;
  host: string; // '' for IR-only
  mac: string;
  irDevice: string; // Broadlink learned-command device name
}

/** Samsung GET :8001/api/v2/ → profile. */
export function parseSamsung(host: string, j: any): TvProfile | null {
  const d = j?.device;
  if (!d || d.OS !== 'Tizen') return null;
  return { id: (d.wifiMac || d.id || host).toLowerCase(), brand: 'samsung', name: String(d.name || 'Samsung TV').replace(/^\[TV\]\s*/, ''), model: d.modelName || '', host, mac: d.wifiMac || '', irDevice: slug(d.name || 'samsung_tv') };
}

/** Vizio GET https://:7345/state/device/deviceinfo → profile. */
export function parseVizio(host: string, j: any): TvProfile | null {
  const v = j?.ITEMS?.[0]?.VALUE;
  if (!v?.MODEL_NAME) return null;
  return { id: `vizio:${(v.SERIAL_NUMBER || v.CAST_NAME || host).toLowerCase()}`, brand: 'vizio', name: v.CAST_NAME || 'Vizio TV', model: v.MODEL_NAME, host, mac: '', irDevice: slug(v.CAST_NAME || 'vizio_tv') };
}

export const slug = (s: string) => s.toLowerCase().replace(/^\[tv\]\s*/, '').replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'tv';

async function getJson(url: string, timeout = 3) {
  if (url.startsWith('https:')) {
    const r = await TvNative.tvRequest({ url, timeout });
    if (r.status !== 200) throw new Error(`${r.status}`);
    return JSON.parse(r.body);
  }
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeout * 1000);
  try {
    const r = await fetch(url, { signal: ctl.signal });
    if (!r.ok) throw new Error(`${r.status}`);
    return await r.json();
  } finally {
    clearTimeout(t);
  }
}

/** Identify whatever TV answers at `host` (Samsung first, then Vizio). */
export async function identify(host: string): Promise<TvProfile | null> {
  const sam = await getJson(`http://${host}:8001/api/v2/`).then((j) => parseSamsung(host, j)).catch(() => null);
  if (sam) return sam;
  if (!isNative) return null; // Vizio's self-signed HTTPS needs the native plugin
  return getJson(`https://${host}:7345/state/device/deviceinfo`)
    .then((j) => parseVizio(host, j))
    .catch(() => null);
}

/** Bonjour scan of the LAN (+ known IPs, in case a TV doesn't advertise). `denied` = Local Network permission is off. */
export async function scanLan(extraHosts: string[] = []): Promise<{ tvs: TvProfile[]; denied: boolean }> {
  const hosts = new Set(extraHosts.filter(Boolean));
  let denied = false;
  if (isNative) {
    const r = await TvNative.discover({ seconds: 4 }).catch(() => ({ services: [], denied: false }));
    denied = !!r.denied;
    r.services.forEach((x) => hosts.add(x.ip));
  }
  const found = await Promise.all([...hosts].map(identify));
  const byId = new Map<string, TvProfile>();
  for (const p of found) if (p) byId.set(p.id, p);
  return { tvs: [...byId.values()], denied };
}

// ---------------------------------------------------------------- saved TV list
const LIST = 'drm.tvs';
export function savedTvs(): TvProfile[] {
  try {
    return JSON.parse(localStorage.getItem(LIST) || '[]');
  } catch {
    return [];
  }
}
export function saveTv(p: TvProfile) {
  const list = savedTvs().filter((x) => x.id !== p.id);
  try {
    localStorage.setItem(LIST, JSON.stringify([...list, p]));
  } catch {}
}
export function forgetTv(id: string) {
  try {
    localStorage.setItem(LIST, JSON.stringify(savedTvs().filter((x) => x.id !== id)));
  } catch {}
}

/** Make `p` the active TV. Transports are built from Settings at startup, so the caller reloads the page. */
export function activate(p: TvProfile, s: Settings = loadSettings()) {
  saveTv(p);
  Object.assign(s, { brand: p.brand, tvName: p.name, tvModel: p.model, tvHost: p.host, tvMac: p.mac, irDevice: p.irDevice, stDeviceId: '' });
  saveSettings(s);
}

export const isActive = (p: TvProfile, s: Settings) => p.brand === s.brand && p.host === s.tvHost && p.name === s.tvName;
