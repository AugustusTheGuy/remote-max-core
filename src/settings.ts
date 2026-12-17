// Non-secret, per-device config. Tokens never live here — they go to the Keychain via secrets (src/native.ts).
export type Brand = 'samsung' | 'vizio' | 'ir';

export interface Settings {
  brand: Brand;
  tvModel: string;
  tvHost: string;
  tvMac: string;
  tvName: string;
  stDeviceId: string;
  haUrl: string; // e.g. http://homeassistant.your-tailnet.ts.net:8123
  haEntity: string; // media_player.samsung_tv
  haRemote: string; // remote.samsung_tv (optional, enables keys via HA)
  irRemote: string; // remote.broadlink_rm4 (optional, IR hidden unless set)
  irDevice: string; // Broadlink learned-command device name for this TV
  bleId: string; // paired ESP32 bridge (optional, BLE hidden unless set)
  hwVolume: boolean;
  jellyfinUrl: string;
  immichUrl: string;
}

// Placeholder defaults; Settings can override.
export const DEFAULTS: Settings = {
  brand: 'samsung',
  tvModel: '',
  tvHost: '192.168.1.100',
  tvMac: 'AA:BB:CC:00:00:01',
  tvName: 'Samsung TV',
  stDeviceId: '',
  haUrl: '',
  haEntity: '',
  haRemote: '',
  irRemote: '',
  irDevice: 'samsung_tv',
  bleId: '',
  hwVolume: false,
  jellyfinUrl: '',
  immichUrl: '',
};

const KEY = 'drm.settings';

export function loadSettings(): Settings {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || '{}') };
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveSettings(s: Settings) {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* private mode etc. — settings just won't persist */
  }
}

export const SECRET = {
  tvToken: (host: string) => `tvToken:${host}`,
  vizioToken: (host: string) => `vizioToken:${host}`,
  stToken: 'smartthingsPAT',
  haToken: 'homeAssistantToken',
};
