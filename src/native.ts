import { registerPlugin, Capacitor, type PluginListenerHandle } from '@capacitor/core';

// Local Swift plugin: ios/App/App/TvNativePlugin.swift
export interface TvNativePlugin {
  wsConnect(o: { host: string; name: string; token?: string }): Promise<{ token?: string }>;
  wsSend(o: { text: string }): Promise<void>;
  wsClose(): Promise<void>;
  keychainGet(o: { key: string }): Promise<{ value?: string }>;
  keychainSet(o: { key: string; value: string }): Promise<void>;
  keychainDelete(o: { key: string }): Promise<void>;
  wakeOnLan(o: { mac: string; host?: string }): Promise<void>;
  haptic(o: { style: 'light' | 'medium' | 'heavy' | 'error' }): Promise<void>;
  volumeButtons(o: { enabled: boolean }): Promise<{ supported: boolean }>;
  bleScan(): Promise<{ id: string; name: string }>;
  bleConnect(o: { id: string }): Promise<void>;
  bleWrite(o: { text: string }): Promise<void>;
  discover(o?: { types?: string[]; seconds?: number }): Promise<{ services: { ip: string; type: string; name: string }[]; denied?: boolean }>;
  /** HTTPS to a LAN TV with a self-signed cert (private IPv4 on :7345/:8002 only). */
  tvRequest(o: { url: string; method?: string; headers?: Record<string, string>; body?: string; timeout?: number }): Promise<{ status: number; body: string }>;
  addListener(e: 'wsMessage', fn: (d: { text: string }) => void): Promise<PluginListenerHandle>;
  addListener(e: 'wsClosed', fn: (d: { reason: string }) => void): Promise<PluginListenerHandle>;
  addListener(e: 'appState', fn: (d: { active: boolean }) => void): Promise<PluginListenerHandle>;
  addListener(e: 'volumeButton', fn: (d: { direction: 1 | -1 }) => void): Promise<PluginListenerHandle>;
}

export const TvNative = registerPlugin<TvNativePlugin>('TvNative');
export const isNative = Capacitor.isNativePlatform();

export const secrets = {
  async get(key: string) {
    if (!isNative) return undefined;
    return (await TvNative.keychainGet({ key })).value || undefined;
  },
  set: (key: string, value: string) => (value ? TvNative.keychainSet({ key, value }) : TvNative.keychainDelete({ key })),
};

export const haptic = (style: 'light' | 'medium' | 'heavy' | 'error' = 'light') => {
  if (isNative) TvNative.haptic({ style }).catch(() => {});
};
