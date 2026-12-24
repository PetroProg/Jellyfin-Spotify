import { RepeatMode, Track } from '../types';
import { getToken } from '../api/client';
import {
  buildStreamUrl,
  getPreferredStreamFormat,
  ResolvedStreamQuality,
  resolveEffectiveStreamQuality,
  StreamQualityPreference,
} from './networkQuality';

export interface NativeTrackItem {
  id: number;
  title: string;
  artist: string;
  album: string;
  artworkUrl: string;
  streamUrl: string;
  durationMs: number;
}

export interface NativeStateEvent {
  type: 'state';
  hasMedia: boolean;
  isPlaying: boolean;
  isBuffering: boolean;
  currentTime: number;
  duration: number;
  bufferedEnd: number;
  currentIndex: number;
  trackId: number;
  repeatMode?: RepeatMode;
}

export interface NativeTrackChangedEvent {
  type: 'trackChanged';
  currentIndex: number;
  trackId: number;
  duration: number;
  isPlaying: boolean;
}

export interface NativeQueueEndedEvent {
  type: 'queueEnded';
}

export interface NativeErrorEvent {
  type: 'error';
  trackId: number;
  message: string;
  httpStatus?: number;
}

export type NativeUpdateStatus =
  | 'idle'
  | 'downloading'
  | 'verifying'
  | 'permission_required'
  | 'installing'
  | 'error';

export interface NativeUpdateStateEvent {
  type: 'updateState';
  status: NativeUpdateStatus;
  progress?: number;
  downloadedBytes?: number;
  totalBytes?: number;
  versionName?: string;
  message?: string;
}

export type NativeAudioEvent =
  | NativeStateEvent
  | NativeTrackChangedEvent
  | NativeQueueEndedEvent
  | NativeErrorEvent
  | NativeUpdateStateEvent;

interface JellyfyNativeAudioInterface {
  isAvailable(): boolean;
  getAppVersion?(): string;
  getAppVersionCode?(): number;
  setQueue(payloadJson: string): void;
  updateQueue(payloadJson: string): void;
  play(): void;
  pause(): void;
  stop(): void;
  seekTo(positionMs: number): void;
  next(): void;
  prev(): void;
  setRepeatMode(mode: string): void;
  setVolume(volume: number): void;
  setEqualizer(bandsJson: string, normalizerEnabled: boolean): void;
  requestStateSync(): void;
  openServerSettings?(): void;
  isIgnoringBatteryOptimizations?(): boolean;
  requestIgnoreBatteryOptimizations?(): void;
  canInstallPackages?(): boolean;
  installUpdate?(payloadJson: string): void;
  cancelUpdateDownload?(): void;
}

declare global {
  interface Window {
    JellyfyNativeAudio?: JellyfyNativeAudioInterface;
    __jellyfyNativeEvent?: (event: NativeAudioEvent | string) => void;
  }
}

export function isNativeAndroidAudio(): boolean {
  if (typeof window === 'undefined') return false;
  const bridge = window.JellyfyNativeAudio;
  if (!bridge) return false;
  try {
    return typeof bridge.isAvailable === 'function' ? Boolean(bridge.isAvailable()) : true;
  } catch {
    return false;
  }
}

function toAbsoluteUrl(url: string | null | undefined): string {
  if (!url) return '';
  const trimmed = String(url).trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    return trimmed;
  }
  if (typeof window === 'undefined' || !window.location?.origin) {
    return trimmed;
  }
  const normalized = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  return `${window.location.origin}${normalized}`;
}

export function resolveNativeStreamQuality(pref: StreamQualityPreference): ResolvedStreamQuality {
  return resolveEffectiveStreamQuality(pref);
}

export function buildNativeTrackItem(
  track: Track,
  quality: ResolvedStreamQuality
): NativeTrackItem {
  const fmt = getPreferredStreamFormat();
  let streamUrl = '';
  if (track.streamUrl) {
    streamUrl = toAbsoluteUrl(track.streamUrl);
  } else if (track.id > 0) {
    streamUrl = toAbsoluteUrl(buildStreamUrl(track.id, quality, fmt));
  } else {
    streamUrl = `jellyfy://pending/${track.id}`;
  }

  const artworkUrl = toAbsoluteUrl(track.cover_url || '/pwa-512x512.png');

  return {
    id: track.id,
    title: track.title || 'Unknown Title',
    artist: track.artist || 'Unknown Artist',
    album: track.album || 'Jellyfy',
    artworkUrl,
    streamUrl,
    durationMs: Math.max(0, Math.round(Number(track.duration_ms) || 0)),
  };
}

export function nativeSetQueue(params: {
  queue: Track[];
  startIndex: number;
  startPositionSec: number;
  autoPlay: boolean;
  repeatMode: RepeatMode;
  volume: number;
  qualityPref: StreamQualityPreference;
}): ResolvedStreamQuality | null {
  if (!isNativeAndroidAudio()) return null;
  const quality = resolveNativeStreamQuality(params.qualityPref);
  const items = params.queue.map((t) => buildNativeTrackItem(t, quality));
  const payload = {
    items,
    startIndex: Math.max(0, Math.min(params.startIndex, Math.max(0, items.length - 1))),
    startPositionMs: Math.max(0, Math.round((params.startPositionSec || 0) * 1000)),
    autoPlay: Boolean(params.autoPlay),
    repeatMode: params.repeatMode || 'off',
    volume: Math.max(0, Math.min(1, Number(params.volume ?? 1))),
    token: getToken() || '',
  };
  try {
    window.JellyfyNativeAudio!.setQueue(JSON.stringify(payload));
  } catch (err) {
    console.warn('[NativeAudio] setQueue failed:', err);
  }
  return quality;
}

export function nativeUpdateQueue(params: {
  queue: Track[];
  currentIndex: number;
  currentTrackId: number | null;
  qualityPref: StreamQualityPreference;
}): void {
  if (!isNativeAndroidAudio()) return;
  const quality = resolveNativeStreamQuality(params.qualityPref);
  const items = params.queue.map((t) => buildNativeTrackItem(t, quality));
  const payload = {
    items,
    currentIndex: Math.max(0, Math.min(params.currentIndex, Math.max(0, items.length - 1))),
    currentTrackId: params.currentTrackId ?? 0,
    token: getToken() || '',
  };
  try {
    window.JellyfyNativeAudio!.updateQueue(JSON.stringify(payload));
  } catch (err) {
    console.warn('[NativeAudio] updateQueue failed:', err);
  }
}

export function nativePlay(): void {
  if (!isNativeAndroidAudio()) return;
  try {
    window.JellyfyNativeAudio!.play();
  } catch (err) {
    console.warn('[NativeAudio] play failed:', err);
  }
}

export function nativePause(): void {
  if (!isNativeAndroidAudio()) return;
  try {
    window.JellyfyNativeAudio!.pause();
  } catch (err) {
    console.warn('[NativeAudio] pause failed:', err);
  }
}

export function nativeStop(): void {
  if (!isNativeAndroidAudio()) return;
  try {
    window.JellyfyNativeAudio!.stop();
  } catch (err) {
    console.warn('[NativeAudio] stop failed:', err);
  }
}

export function nativeSeekTo(seconds: number): void {
  if (!isNativeAndroidAudio()) return;
  try {
    window.JellyfyNativeAudio!.seekTo(Math.max(0, Math.round(seconds * 1000)));
  } catch (err) {
    console.warn('[NativeAudio] seekTo failed:', err);
  }
}

export function nativeNext(): void {
  if (!isNativeAndroidAudio()) return;
  try {
    window.JellyfyNativeAudio!.next();
  } catch (err) {
    console.warn('[NativeAudio] next failed:', err);
  }
}

export function nativePrev(): void {
  if (!isNativeAndroidAudio()) return;
  try {
    window.JellyfyNativeAudio!.prev();
  } catch (err) {
    console.warn('[NativeAudio] prev failed:', err);
  }
}

export function nativeSetRepeatMode(mode: RepeatMode): void {
  if (!isNativeAndroidAudio()) return;
  try {
    window.JellyfyNativeAudio!.setRepeatMode(mode);
  } catch (err) {
    console.warn('[NativeAudio] setRepeatMode failed:', err);
  }
}

export function nativeSetVolume(volume: number): void {
  if (!isNativeAndroidAudio()) return;
  try {
    window.JellyfyNativeAudio!.setVolume(Math.max(0, Math.min(1, volume)));
  } catch (err) {
    console.warn('[NativeAudio] setVolume failed:', err);
  }
}

export function nativeSetEqualizer(bands: number[], normalizerEnabled: boolean): void {
  if (!isNativeAndroidAudio()) return;
  try {
    window.JellyfyNativeAudio!.setEqualizer(JSON.stringify(bands), Boolean(normalizerEnabled));
  } catch (err) {
    console.warn('[NativeAudio] setEqualizer failed:', err);
  }
}

export function nativeRequestStateSync(): void {
  if (!isNativeAndroidAudio()) return;
  try {
    window.JellyfyNativeAudio!.requestStateSync();
  } catch (err) {
    console.warn('[NativeAudio] requestStateSync failed:', err);
  }
}

export function isNativeBatteryUnrestricted(): boolean {
  if (!isNativeAndroidAudio()) return true;
  try {
    return Boolean(window.JellyfyNativeAudio?.isIgnoringBatteryOptimizations?.());
  } catch {
    return false;
  }
}

export function requestNativeBatteryUnrestricted(): void {
  if (!isNativeAndroidAudio()) return;
  try {
    window.JellyfyNativeAudio?.requestIgnoreBatteryOptimizations?.();
  } catch (err) {
    console.warn('[NativeAudio] requestIgnoreBatteryOptimizations failed:', err);
  }
}

export function getNativeAppVersion(): string | null {
  if (!isNativeAndroidAudio()) return null;
  try {
    const v = window.JellyfyNativeAudio?.getAppVersion?.();
    return v ? String(v).trim() : null;
  } catch {
    return null;
  }
}

export function getNativeAppVersionCode(): number {
  if (!isNativeAndroidAudio()) return 0;
  try {
    const code = Number(window.JellyfyNativeAudio?.getAppVersionCode?.());
    return Number.isInteger(code) && code > 0 ? code : 0;
  } catch {
    return 0;
  }
}

export function supportsNativeInAppUpdates(): boolean {
  if (!isNativeAndroidAudio()) return false;
  try {
    return typeof window.JellyfyNativeAudio?.installUpdate === 'function';
  } catch {
    return false;
  }
}

export function nativeInstallUpdate(params: {
  downloadUrl: string;
  sha256: string;
  versionCode: number;
  versionName: string;
}): boolean {
  if (!supportsNativeInAppUpdates()) return false;
  const payload = {
    downloadUrl: toAbsoluteUrl(params.downloadUrl),
    sha256: params.sha256,
    versionCode: params.versionCode,
    versionName: params.versionName,
    token: getToken() || '',
  };
  try {
    window.JellyfyNativeAudio!.installUpdate!(JSON.stringify(payload));
    return true;
  } catch (err) {
    console.warn('[NativeAudio] installUpdate failed:', err);
    return false;
  }
}

export function nativeCancelUpdateDownload(): void {
  if (!isNativeAndroidAudio()) return;
  try {
    window.JellyfyNativeAudio?.cancelUpdateDownload?.();
  } catch (err) {
    console.warn('[NativeAudio] cancelUpdateDownload failed:', err);
  }
}

const nativeEventListeners = new Set<(event: NativeAudioEvent) => void>();
let nativeDispatcherAttached = false;

export function registerNativeAudioListener(
  handler: (event: NativeAudioEvent) => void
): () => void {
  if (typeof window === 'undefined') return () => {};
  nativeEventListeners.add(handler);
  if (!nativeDispatcherAttached) {
    nativeDispatcherAttached = true;
    window.__jellyfyNativeEvent = (raw: NativeAudioEvent | string) => {
      try {
        const parsed: NativeAudioEvent =
          typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (parsed && typeof parsed.type === 'string') {
          nativeEventListeners.forEach((listener) => {
            try {
              listener(parsed);
            } catch (err) {
              console.warn('[NativeAudio] Listener threw error:', err);
            }
          });
        }
      } catch (err) {
        console.warn('[NativeAudio] Failed to parse event:', err);
      }
    };
  }
  return () => {
    nativeEventListeners.delete(handler);
  };
}
