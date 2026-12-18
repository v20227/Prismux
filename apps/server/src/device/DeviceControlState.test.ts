import { DeviceId, LOCAL_DEVICE_HOST_ID, ThreadId } from "@prismux/core-contracts";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "@effect/vitest";

import { DeviceControlRegistry } from "./DeviceControlState.ts";

const hostId = LOCAL_DEVICE_HOST_ID;
const deviceId = DeviceId.make("emulator-5554");
const threadA = ThreadId.make("thread-a");
const threadB = ThreadId.make("thread-b");
const nowIso = "2026-12-18T00:00:00.000Z";

describe("DeviceControlRegistry", () => {
  it.effect(
    "enforces human takeover lock, cross-thread isolation, and fresh snapshot generation",
    () =>
      Effect.gen(function* () {
        const registry = new DeviceControlRegistry();

        const initial = registry.getState(hostId, deviceId, nowIso);
        expect(initial.owner).toBe("unclaimed");
        expect(initial.generation).toBe(0);

        // Thread A claims control
        const claimed = registry.claimForAgent({
          hostId,
          deviceId,
          threadId: threadA,
          agentName: "codex",
          lastAction: "打开应用",
          nowIso,
        });
        expect(claimed.owner).toBe("agent");
        expect(claimed.controllerThreadId).toBe(threadA);
        expect(claimed.generation).toBe(1);

        // Thread A records snapshot at generation 1 -> passes ref-based action check
        const snapGen = registry.recordSnapshot(hostId, deviceId, threadA, nowIso);
        expect(snapGen).toBe(1);
        const okGen = yield* registry.assertAgentCanControl({
          hostId,
          deviceId,
          threadId: threadA,
          requiresFreshSnapshot: true,
        });
        expect(okGen).toBe(1);

        // Thread B is blocked with agentMismatch while Thread A holds control
        const mismatch = yield* registry
          .assertAgentCanControl({ hostId, deviceId, threadId: threadB })
          .pipe(Effect.flip);
        expect(mismatch._tag).toBe("DeviceControlInterruptedError");
        expect(mismatch.reason).toBe("agentMismatch");

        // Human takes over -> generation increments to 2 and blocks Thread A
        const taken = registry.takeOverByHuman({ hostId, deviceId, nowIso });
        expect(taken.owner).toBe("human");
        expect(taken.generation).toBe(2);
        const humanBlocked = yield* registry
          .assertAgentCanControl({ hostId, deviceId, threadId: threadA })
          .pipe(Effect.flip);
        expect(humanBlocked.reason).toBe("humanControl");

        // Human returns control -> generation increments to 3; stale snapshot is rejected with interrupted
        const returned = registry.returnToAgent({ hostId, deviceId, threadId: threadA, nowIso });
        expect(returned.owner).toBe("agent");
        expect(returned.generation).toBe(3);

        const stale = yield* registry
          .assertAgentCanControl({
            hostId,
            deviceId,
            threadId: threadA,
            requiresFreshSnapshot: true,
          })
          .pipe(Effect.flip);
        expect(stale.reason).toBe("interrupted");

        // After taking a fresh snapshot at generation 3, Thread A can act again
        expect(registry.recordSnapshot(hostId, deviceId, threadA, nowIso)).toBe(3);
        expect(
          yield* registry.assertAgentCanControl({
            hostId,
            deviceId,
            threadId: threadA,
            requiresFreshSnapshot: true,
          }),
        ).toBe(3);

        // Releasing thread returns device to unclaimed
        registry.releaseThreadControl({ threadId: threadA, nowIso });
        expect(registry.getState(hostId, deviceId, nowIso).owner).toBe("unclaimed");
      }),
  );
});
