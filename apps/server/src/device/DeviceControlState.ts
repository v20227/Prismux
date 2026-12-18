import {
  DeviceControlInterruptedError,
  type DeviceControlOwner,
  type DeviceControlState,
  type DeviceHostId,
  type DeviceId,
  type DeviceSessionTouchIndicator,
  type ThreadId,
} from "@prismux/core-contracts";
import * as Effect from "effect/Effect";

interface MutableControlRecord {
  hostId: DeviceHostId;
  deviceId: DeviceId;
  owner: DeviceControlOwner;
  controllerThreadId: ThreadId | undefined;
  controllerAgentName: string | undefined;
  generation: number;
  lastAction: string | undefined;
  lastTouch: DeviceSessionTouchIndicator | undefined;
  updatedAt: string;
  /** Tracks the last snapshot generation observed per thread so stale @eN refs fail after takeover. */
  snapshotGenerationByThread: Map<ThreadId, number>;
}

const keyFor = (hostId: DeviceHostId, deviceId: DeviceId) => `${hostId}\u0000${deviceId}`;

/**
 * Shared device-level control ownership state machine aligned with PreviewAutomationTabOwner
 * ("agent" | "human" | "unclaimed") and monotonic generation tracking.
 */
export class DeviceControlRegistry {
  private readonly records = new Map<string, MutableControlRecord>();

  private getOrCreate(
    hostId: DeviceHostId,
    deviceId: DeviceId,
    nowIso: string,
  ): MutableControlRecord {
    const key = keyFor(hostId, deviceId);
    const existing = this.records.get(key);
    if (existing) return existing;
    const created: MutableControlRecord = {
      hostId,
      deviceId,
      owner: "unclaimed",
      controllerThreadId: undefined,
      controllerAgentName: undefined,
      generation: 0,
      lastAction: undefined,
      lastTouch: undefined,
      updatedAt: nowIso,
      snapshotGenerationByThread: new Map(),
    };
    this.records.set(key, created);
    return created;
  }

  private toSnapshot(record: MutableControlRecord): DeviceControlState {
    return {
      hostId: record.hostId,
      deviceId: record.deviceId,
      owner: record.owner,
      ...(record.controllerThreadId !== undefined
        ? { controllerThreadId: record.controllerThreadId }
        : {}),
      ...(record.controllerAgentName !== undefined
        ? { controllerAgentName: record.controllerAgentName }
        : {}),
      generation: record.generation,
      ...(record.lastAction !== undefined ? { lastAction: record.lastAction } : {}),
      ...(record.lastTouch !== undefined ? { lastTouch: record.lastTouch } : {}),
      updatedAt: record.updatedAt,
    };
  }

  listStates(): ReadonlyArray<DeviceControlState> {
    return [...this.records.values()].map((record) => this.toSnapshot(record));
  }

  getState(hostId: DeviceHostId, deviceId: DeviceId, nowIso: string): DeviceControlState {
    const existing = this.records.get(keyFor(hostId, deviceId));
    if (!existing) {
      return {
        hostId,
        deviceId,
        owner: "unclaimed",
        generation: 0,
        updatedAt: nowIso,
      };
    }
    return this.toSnapshot(existing);
  }

  recordSnapshot(
    hostId: DeviceHostId,
    deviceId: DeviceId,
    threadId: ThreadId,
    nowIso: string,
  ): number {
    const record = this.getOrCreate(hostId, deviceId, nowIso);
    record.snapshotGenerationByThread.set(threadId, record.generation);
    return record.generation;
  }

  assertAgentCanControl(input: {
    readonly hostId: DeviceHostId;
    readonly deviceId: DeviceId;
    readonly threadId: ThreadId;
    readonly requiresFreshSnapshot?: boolean | undefined;
  }): Effect.Effect<number, DeviceControlInterruptedError> {
    const record = this.records.get(keyFor(input.hostId, input.deviceId));
    if (!record) return Effect.succeed(0);
    if (record.owner === "human") {
      return Effect.fail(
        new DeviceControlInterruptedError({
          hostId: input.hostId,
          deviceId: input.deviceId,
          reason: "humanControl",
          generation: record.generation,
        }),
      );
    }
    if (
      record.owner === "agent" &&
      record.controllerThreadId !== undefined &&
      record.controllerThreadId !== input.threadId
    ) {
      return Effect.fail(
        new DeviceControlInterruptedError({
          hostId: input.hostId,
          deviceId: input.deviceId,
          reason: "agentMismatch",
          generation: record.generation,
        }),
      );
    }
    if (input.requiresFreshSnapshot) {
      const observedGen = record.snapshotGenerationByThread.get(input.threadId);
      if (observedGen !== undefined && observedGen < record.generation) {
        return Effect.fail(
          new DeviceControlInterruptedError({
            hostId: input.hostId,
            deviceId: input.deviceId,
            reason: "interrupted",
            generation: record.generation,
          }),
        );
      }
    }
    return Effect.succeed(record.generation);
  }

  claimForAgent(input: {
    readonly hostId: DeviceHostId;
    readonly deviceId: DeviceId;
    readonly threadId: ThreadId;
    readonly agentName?: string | undefined;
    readonly lastAction?: string | undefined;
    readonly lastTouch?: DeviceSessionTouchIndicator | undefined;
    readonly nowIso: string;
  }): DeviceControlState {
    const record = this.getOrCreate(input.hostId, input.deviceId, input.nowIso);
    if (record.owner !== "human") {
      const ownerChanged = record.owner !== "agent" || record.controllerThreadId !== input.threadId;
      record.owner = "agent";
      record.controllerThreadId = input.threadId;
      if (input.agentName !== undefined) record.controllerAgentName = input.agentName;
      if (ownerChanged) {
        record.generation += 1;
      }
    }
    if (input.lastAction !== undefined) record.lastAction = input.lastAction;
    if (input.lastTouch !== undefined) record.lastTouch = input.lastTouch;
    record.updatedAt = input.nowIso;
    return this.toSnapshot(record);
  }

  takeOverByHuman(input: {
    readonly hostId: DeviceHostId;
    readonly deviceId: DeviceId;
    readonly nowIso: string;
  }): DeviceControlState {
    const record = this.getOrCreate(input.hostId, input.deviceId, input.nowIso);
    if (record.owner !== "human") {
      record.owner = "human";
      record.generation += 1;
    }
    record.updatedAt = input.nowIso;
    return this.toSnapshot(record);
  }

  returnToAgent(input: {
    readonly hostId: DeviceHostId;
    readonly deviceId: DeviceId;
    readonly threadId?: ThreadId | undefined;
    readonly nowIso: string;
  }): DeviceControlState {
    const record = this.getOrCreate(input.hostId, input.deviceId, input.nowIso);
    const targetThread = record.controllerThreadId ?? input.threadId;
    const nextOwner: DeviceControlOwner = targetThread ? "agent" : "unclaimed";
    if (record.owner !== nextOwner || record.owner === "human") {
      record.owner = nextOwner;
      record.controllerThreadId = targetThread;
      record.generation += 1;
    }
    record.updatedAt = input.nowIso;
    return this.toSnapshot(record);
  }

  releaseThreadControl(input: {
    readonly threadId: ThreadId;
    readonly hostId?: DeviceHostId | undefined;
    readonly deviceId?: DeviceId | undefined;
    readonly nowIso: string;
  }): boolean {
    let changed = false;
    for (const record of this.records.values()) {
      if (input.hostId !== undefined && record.hostId !== input.hostId) continue;
      if (input.deviceId !== undefined && record.deviceId !== input.deviceId) continue;
      record.snapshotGenerationByThread.delete(input.threadId);
      if (record.controllerThreadId === input.threadId) {
        record.owner = "unclaimed";
        record.controllerThreadId = undefined;
        record.controllerAgentName = undefined;
        record.lastAction = undefined;
        record.generation += 1;
        record.updatedAt = input.nowIso;
        changed = true;
      }
    }
    return changed;
  }

  releaseDevice(hostId: DeviceHostId, deviceId: DeviceId): boolean {
    return this.records.delete(keyFor(hostId, deviceId));
  }
}
