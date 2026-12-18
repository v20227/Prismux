import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const SOUND_SECONDS = 0.6;

const audio = { currentTime: 0, started: 0, synthOscillators: 0 };

class FakeAudioContext {
  state = "running";
  destination = {};
  get currentTime() {
    return audio.currentTime;
  }
  resume() {
    return Promise.resolve();
  }
  decodeAudioData() {
    return Promise.resolve({ duration: SOUND_SECONDS });
  }
  createBufferSource() {
    return {
      buffer: null,
      connect() {},
      start() {
        audio.started += 1;
      },
    };
  }
  createOscillator() {
    return {
      type: "sine",
      frequency: { setValueAtTime() {} },
      connect() {},
      start() {
        audio.synthOscillators += 1;
      },
      stop() {},
    };
  }
  createGain() {
    return {
      gain: {
        setValueAtTime() {},
        exponentialRampToValueAtTime() {},
      },
      connect() {},
    };
  }
}

async function loadUnlocked() {
  const notifications = await import("./threadNotifications");
  notifications.unlockNotificationAudio();
  return notifications;
}

beforeEach(() => {
  vi.resetModules();
  audio.currentTime = 0;
  audio.started = 0;
  audio.synthOscillators = 0;
  vi.stubGlobal("AudioContext", FakeAudioContext);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ arrayBuffer: async () => new ArrayBuffer(0) })),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("playNotificationSound", () => {
  it("preloads both sounds on unlock and reuses them for playback", async () => {
    const { unlockNotificationAudio, playNotificationSound } = await loadUnlocked();
    expect(fetch).toHaveBeenCalledTimes(2);
    unlockNotificationAudio();
    await playNotificationSound("completion", () => true);
    await playNotificationSound("input", () => true);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(audio.started).toBe(2);
  });

  it("retries failed preloads on an alert rather than every gesture and plays synthesized chime fallback when MP3 fetch fails", async () => {
    vi.mocked(fetch).mockRejectedValue(new Error("offline"));
    const { unlockNotificationAudio, playNotificationSound } = await loadUnlocked();
    await playNotificationSound("completion", () => true);
    expect(fetch).toHaveBeenCalledTimes(2);
    // Synthesized harmonic chime plays immediately instead of silently swallowing!
    expect(audio.synthOscillators).toBe(2);

    unlockNotificationAudio();
    expect(fetch).toHaveBeenCalledTimes(2);

    // Advance past chime duration so next real alert retries fetch and uses MP3 buffer
    audio.currentTime = 1;
    vi.mocked(fetch).mockResolvedValue(new Response(new ArrayBuffer(0)));
    await playNotificationSound("completion", () => true);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(audio.started).toBe(1);
  });

  it("plays one sound for threads that complete together", async () => {
    const { playNotificationSound } = await loadUnlocked();

    await Promise.all(
      Array.from({ length: 4 }, () => playNotificationSound("completion", () => true)),
    );

    expect(audio.started).toBe(1);
  });

  it("still plays an input alert over a completion sound", async () => {
    const { playNotificationSound } = await loadUnlocked();
    await playNotificationSound("completion", () => true);

    await playNotificationSound("input", () => true);

    expect(audio.started).toBe(2);
  });

  it("leaves the slot free when a sound is turned off before it plays", async () => {
    const { playNotificationSound } = await loadUnlocked();
    await playNotificationSound("completion", () => false);

    await playNotificationSound("completion", () => true);

    expect(audio.started).toBe(1);
  });
});

describe("shouldPlayThreadNotificationSound", () => {
  it("plays approval and completion sounds by default on normal workspaces and mutes Chief workspace by default", async () => {
    const { shouldPlayThreadNotificationSound } = await import("./threadNotifications");
    const defaults = {
      notificationMode: "notifications-and-sound" as const,
      approvalSoundEnabled: true,
      completionSoundEnabled: true,
      chiefSoundEnabled: false,
    };

    expect(shouldPlayThreadNotificationSound(defaults, "input", false)).toBe(true);
    expect(shouldPlayThreadNotificationSound(defaults, "completion", false)).toBe(true);
    expect(shouldPlayThreadNotificationSound(defaults, "input", true)).toBe(false);
    expect(shouldPlayThreadNotificationSound(defaults, "completion", true)).toBe(false);

    // Individual toggles work cleanly
    expect(
      shouldPlayThreadNotificationSound(
        { ...defaults, approvalSoundEnabled: false },
        "input",
        false,
      ),
    ).toBe(false);
    expect(
      shouldPlayThreadNotificationSound(
        { ...defaults, completionSoundEnabled: false },
        "completion",
        false,
      ),
    ).toBe(false);
    expect(
      shouldPlayThreadNotificationSound({ ...defaults, chiefSoundEnabled: true }, "input", true),
    ).toBe(true);
    expect(
      shouldPlayThreadNotificationSound(
        { ...defaults, notificationMode: "notifications" },
        "input",
        false,
      ),
    ).toBe(false);
  });
});

describe("attachDesktopNotificationAutoClose", () => {
  it("auto-closes desktop notifications after DESKTOP_NOTIFICATION_AUTO_CLOSE_MS and cleans up on early close or cancel", async () => {
    vi.useFakeTimers();
    try {
      const { attachDesktopNotificationAutoClose, DESKTOP_NOTIFICATION_AUTO_CLOSE_MS } =
        await import("./threadNotifications");

      // 1. Expires after default 8s duration and invokes close() once
      const n1 = Object.assign(new EventTarget(), { close: vi.fn() });
      const onFinish1 = vi.fn();
      attachDesktopNotificationAutoClose(n1, { onFinish: onFinish1 });
      vi.advanceTimersByTime(DESKTOP_NOTIFICATION_AUTO_CLOSE_MS - 1);
      expect(n1.close).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(n1.close).toHaveBeenCalledTimes(1);
      expect(onFinish1).toHaveBeenCalledTimes(1);

      // 2. Manual close event cancels timer and never calls close() later
      const n2 = Object.assign(new EventTarget(), { close: vi.fn() });
      const onFinish2 = vi.fn();
      attachDesktopNotificationAutoClose(n2, { onFinish: onFinish2 });
      n2.dispatchEvent(new Event("close"));
      vi.advanceTimersByTime(DESKTOP_NOTIFICATION_AUTO_CLOSE_MS * 2);
      expect(n2.close).not.toHaveBeenCalled();
      expect(onFinish2).toHaveBeenCalledTimes(1);

      // 3. Explicit cancel() is idempotent and prevents timer-driven close()
      const n3 = Object.assign(new EventTarget(), { close: vi.fn() });
      const cancel3 = attachDesktopNotificationAutoClose(n3, { durationMs: 3_000 });
      cancel3();
      cancel3();
      vi.advanceTimersByTime(10_000);
      expect(n3.close).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
