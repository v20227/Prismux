import type { EnvironmentId, ThreadId } from "@prismux/core-contracts";
import type { ClientSettings } from "@prismux/core-contracts/settings";
import { msg } from "gt-react";

import completionUrl from "./assets/notification-completion.mp3";
import inputUrl from "./assets/notification-input.mp3";

type NotificationMode = ClientSettings["notificationMode"];
export const NOTIFICATION_MODE_LABELS = {
  off: msg("Off", { $context: "notification setting, no notifications or sound" }),
  notifications: msg("Notifications only"),
  sound: msg("Sound only"),
  "notifications-and-sound": msg("Notifications with sound"),
} satisfies Record<NotificationMode, string>;

export function hasNotificationSound(mode: NotificationMode) {
  return mode === "sound" || mode === "notifications-and-sound";
}

export function hasDesktopNotifications(mode: NotificationMode) {
  return mode === "notifications" || mode === "notifications-and-sound";
}

export interface ThreadNotificationSoundSettings {
  readonly notificationMode: NotificationMode;
  readonly approvalSoundEnabled?: boolean | undefined;
  readonly completionSoundEnabled?: boolean | undefined;
  readonly chiefSoundEnabled?: boolean | undefined;
}

/**
 * Evaluates whether a notification sound should play for a given thread event.
 * - Ordinary workspaces: approval/input & completion sounds are ON by default and individually toggleable.
 * - Chief Secretary workspace: muted by default (`chiefSoundEnabled: false`) to avoid background chatter,
 *   unless explicitly enabled by the user.
 */
export function shouldPlayThreadNotificationSound(
  settings: ThreadNotificationSoundSettings,
  kind: "completion" | "input",
  isChiefWorkspace: boolean,
): boolean {
  if (!hasNotificationSound(settings.notificationMode)) {
    return false;
  }
  if (isChiefWorkspace) {
    if (settings.chiefSoundEnabled !== true) {
      return false;
    }
  }
  if (kind === "completion") {
    return settings.completionSoundEnabled !== false;
  }
  return settings.approvalSoundEnabled !== false;
}

const TAG_HASH_OFFSET_BASIS = 0xcbf29ce484222325n;
const TAG_HASH_PRIME = 0x100000001b3n;
const TAG_HASH_MASK = 0xffffffffffffffffn;

/** Default auto-dismiss lifetime for native OS notifications so Windows toasts never linger indefinitely. */
export const DESKTOP_NOTIFICATION_AUTO_CLOSE_MS = 8_000;

export interface DesktopNotificationLike {
  close: () => void;
  addEventListener: (type: string, listener: EventListenerOrEventListenerObject) => void;
  removeEventListener: (type: string, listener: EventListenerOrEventListenerObject) => void;
}

/**
 * Attaches a deterministic auto-close lifecycle timer to a native desktop `Notification`.
 * Automatically cleans up listeners and timers when the notification closes, errors, expires,
 * or when the returned `cancel` function is called.
 */
export function attachDesktopNotificationAutoClose(
  notification: DesktopNotificationLike,
  options?: {
    readonly durationMs?: number | undefined;
    readonly onFinish?: (() => void) | undefined;
  },
): () => void {
  const durationMs =
    typeof options?.durationMs === "number" &&
    Number.isFinite(options.durationMs) &&
    options.durationMs > 0
      ? options.durationMs
      : DESKTOP_NOTIFICATION_AUTO_CLOSE_MS;

  let finished = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const cleanup = () => {
    if (finished) return;
    finished = true;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    notification.removeEventListener("close", onClosed);
    notification.removeEventListener("error", onClosed);
    options?.onFinish?.();
  };

  const onClosed = () => {
    cleanup();
  };

  notification.addEventListener("close", onClosed);
  notification.addEventListener("error", onClosed);

  timer = setTimeout(() => {
    timer = null;
    cleanup();
    try {
      notification.close();
    } catch {
      // Ignore already-closed native notification handles.
    }
  }, durationMs);

  return cleanup;
}

/** Windows drops toast notifications with the 73-character environment/thread tag. */
export function threadNotificationTag(environmentId: EnvironmentId, threadId: ThreadId): string {
  const key = `${environmentId}:${threadId}`;
  let hash = TAG_HASH_OFFSET_BASIS;
  for (let index = 0; index < key.length; index += 1) {
    hash ^= BigInt(key.charCodeAt(index));
    hash = (hash * TAG_HASH_PRIME) & TAG_HASH_MASK;
  }
  return hash.toString(16).padStart(16, "0");
}

let originalFavicon: HTMLLinkElement | undefined;
let badgeFavicon: HTMLLinkElement | undefined;

export function setNotificationBadge(count: number) {
  const bridge = window.desktopBridge;
  let image: string | null = null;
  if (count > 0 && (!bridge || bridge.getClientPlatform() === "win32")) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 64;
    const context = canvas.getContext("2d");
    if (context) {
      context.fillStyle = "#e5484d";
      context.beginPath();
      context.arc(32, 32, 28, 0, Math.PI * 2);
      context.fill();
      context.fillStyle = "white";
      context.font = `600 ${count > 9 ? 30 : 40}px "Segoe UI", sans-serif`;
      context.textAlign = "center";
      context.textBaseline = "middle";
      context.fillText(count > 9 ? "9+" : String(count), 32, 34);
      image = canvas.toDataURL("image/png");
    }
  }
  if (!bridge) {
    if (image) {
      if (!badgeFavicon) {
        originalFavicon = document.querySelector<HTMLLinkElement>('link[rel="icon"]') ?? undefined;
        badgeFavicon = document.createElement("link");
        badgeFavicon.rel = "icon";
        badgeFavicon.type = "image/png";
        badgeFavicon.sizes.value = "64x64";
        originalFavicon?.remove();
        document.head.append(badgeFavicon);
      }
      badgeFavicon.href = image;
    } else if (badgeFavicon) {
      badgeFavicon.remove();
      badgeFavicon = undefined;
      if (originalFavicon) document.head.append(originalFavicon);
      originalFavicon = undefined;
    }
  }
  void bridge?.setNotificationBadge({ count, image }).catch(() => undefined);
}

let audioContext: AudioContext | undefined;
const buffers = new Map<string, Promise<AudioBuffer>>();
/** When each sound's current playback ends, on the audio context's clock. */
const playingUntil = new Map<string, number>();

export type NotificationSoundKind = "completion" | "input" | "approval";

function loadNotificationBuffer(context: AudioContext, url: string): Promise<AudioBuffer> {
  let buffer = buffers.get(url);
  if (!buffer) {
    buffer = fetch(url)
      .then((response) => {
        if (response.ok === false) {
          throw new Error(`HTTP ${response.status}`);
        }
        return response.arrayBuffer();
      })
      .then((data) => context.decodeAudioData(data))
      .catch((error: unknown) => {
        buffers.delete(url);
        throw error;
      });
    buffers.set(url, buffer);
  }
  return buffer;
}

/**
 * Pure Web Audio API harmonic chime fallback (zero network/decode dependency) so sound cues
 * still play reliably on cold desktop boot or if bundled MP3 decoding fails.
 */
function playSynthesizedNotificationChime(
  context: AudioContext,
  kind: NotificationSoundKind,
): number {
  const now = context.currentTime;
  const notes =
    kind === "completion"
      ? [
          { freq: 880, offset: 0, duration: 0.14, gain: 0.12 },
          { freq: 1174.66, offset: 0.09, duration: 0.22, gain: 0.14 },
        ]
      : kind === "approval"
        ? [
            { freq: 783.99, offset: 0, duration: 0.12, gain: 0.13 },
            { freq: 1046.5, offset: 0.11, duration: 0.18, gain: 0.15 },
          ]
        : [
            { freq: 659.25, offset: 0, duration: 0.11, gain: 0.12 },
            { freq: 987.77, offset: 0.09, duration: 0.18, gain: 0.13 },
          ];
  let endTime = now;
  for (const note of notes) {
    const osc = context.createOscillator();
    const env = context.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(note.freq, now + note.offset);
    env.gain.setValueAtTime(0.0001, now + note.offset);
    env.gain.exponentialRampToValueAtTime(note.gain, now + note.offset + 0.015);
    env.gain.exponentialRampToValueAtTime(0.0001, now + note.offset + note.duration);
    osc.connect(env);
    env.connect(context.destination);
    osc.start(now + note.offset);
    osc.stop(now + note.offset + note.duration + 0.02);
    endTime = Math.max(endTime, now + note.offset + note.duration);
  }
  return endTime;
}

/** Called from a gesture so browsers allow later background playback. */
export function unlockNotificationAudio() {
  if (typeof AudioContext === "undefined") return;
  const firstUnlock = audioContext === undefined;
  try {
    audioContext ??= new AudioContext();
  } catch {
    return;
  }
  void audioContext.resume().catch(() => undefined);
  if (!firstUnlock) return;
  // Fetch and decode during interaction so the first alert is ready when the thread finishes.
  for (const url of [completionUrl, inputUrl]) {
    void loadNotificationBuffer(audioContext, url).catch(() => undefined);
  }
}

export async function playNotificationSound(
  kind: NotificationSoundKind,
  shouldPlay: () => boolean,
) {
  if (!shouldPlay()) return;
  const url = kind === "completion" ? completionUrl : inputUrl;
  const slotKey = kind === "completion" ? "completion" : "input";
  if (!audioContext && typeof AudioContext !== "undefined") {
    try {
      audioContext = new AudioContext();
    } catch {
      audioContext = undefined;
    }
  }
  if (audioContext && audioContext.state === "suspended") {
    await audioContext.resume().catch(() => undefined);
  }
  if (audioContext && audioContext.state === "running") {
    const context = audioContext;
    if (context.currentTime < (playingUntil.get(slotKey) ?? 0)) return;
    try {
      const decoded = await loadNotificationBuffer(context, url);
      if (!shouldPlay() || context.state !== "running") return;
      if (context.currentTime < (playingUntil.get(slotKey) ?? 0)) return;
      const source = context.createBufferSource();
      source.buffer = decoded;
      source.connect(context.destination);
      source.start();
      playingUntil.set(slotKey, context.currentTime + decoded.duration);
      return;
    } catch {
      // Never swallow silently: synthesize a clean harmonic chime immediately if MP3 fetch/decode fails.
      if (!shouldPlay() || context.state !== "running") return;
      try {
        const endAt = playSynthesizedNotificationChime(context, kind);
        playingUntil.set(slotKey, endAt);
        return;
      } catch {
        // Fall through to HTMLAudioElement fallback below.
      }
    }
  }
  // Fallback for environments where AudioContext remained suspended (e.g. cold Electron launch).
  if (typeof Audio !== "undefined") {
    try {
      const element = new Audio(url);
      element.volume = 0.85;
      await element.play();
    } catch {
      // Autoplay blocked before first gesture; will play after gesture unlocks AudioContext.
    }
  }
}
