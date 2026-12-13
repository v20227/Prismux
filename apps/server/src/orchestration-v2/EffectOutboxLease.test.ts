import { CheckpointScopeId, CommandId, RunId, ThreadId } from "@prismux/core-contracts";
import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EffectWorker from "./EffectWorker.ts";

const makeLayers = () => {
  const layerDatabase = SqlitePersistence.layerMemory;
  const layerOutbox = EffectOutbox.layer.pipe(Layer.provide(layerDatabase));
  return Layer.mergeAll(layerOutbox, layerDatabase);
};

const captureEffect = (
  id: string,
  threadId: ThreadId,
): EffectOutbox.PendingOrchestrationEffectV2 => ({
  id,
  commandId: CommandId.make(`command:${id}`),
  threadId,
  request: {
    type: "checkpoint.capture",
    runId: RunId.make(`run:${id}`),
    scopeId: CheckpointScopeId.make(`scope:${id}`),
  },
});

it.effect(
  "outbox lease: claim stamps expiry, expired running rows are reclaimed or cancelled",
  () =>
    Effect.gen(function* () {
      const outbox = yield* EffectOutbox.EffectOutboxV2;
      const threadA = ThreadId.make("thread:lease-a");
      const threadB = ThreadId.make("thread:lease-b");
      const threadC = ThreadId.make("thread:lease-c");
      yield* outbox.enqueue([
        captureEffect("effect:lease:a1", threadA),
        captureEffect("effect:lease:a2", threadA),
        {
          id: "effect:lease:b1",
          commandId: CommandId.make("command:effect:lease:b1"),
          threadId: threadB,
          request: { type: "provider-turn.start", runId: RunId.make("run:lease:b1") },
        },
        captureEffect("effect:lease:c1", threadC),
      ]);

      // Claim stamps a lease expiry in the future.
      const claimedA = Option.getOrThrow(yield* outbox.claimNext({ workerId: "worker-a" }));
      assert.equal(claimedA.request.type, "checkpoint.capture");
      assert.isNotNull(claimedA.leaseExpiresAt ?? null);
      const leaseExpiry = DateTime.makeUnsafe(claimedA.leaseExpiresAt!);
      const claimedAt = DateTime.makeUnsafe(claimedA.createdAt);
      assert.isTrue(
        DateTime.toEpochMillis(leaseExpiry) - DateTime.toEpochMillis(claimedAt) >= 59_000,
      );

      // An unexpired running row still blocks the next effect on the same thread.
      const blocked = yield* outbox.claimNext({ workerId: "worker-b" });
      // thread-b / thread-c rows are claimable; thread-a's second effect is not.
      assert.isTrue(Option.exists(blocked, (effect) => effect.id === "effect:lease:a2") === false);

      // Renewal: only the owning worker may renew, and it extends the lease.
      assert.isFalse(yield* outbox.renewLease({ effectId: claimedA.id, workerId: "worker-b" }));
      assert.isTrue(yield* outbox.renewLease({ effectId: claimedA.id, workerId: "worker-a" }));

      // Expire every lease by advancing the clock past the lease duration.
      yield* TestClock.adjust(Duration.seconds(61));
      const reclaimed = yield* outbox.reclaimExpiredLeases;
      assert.isAtLeast(reclaimed.requeued + reclaimed.cancelled, 1);

      const afterA = Option.getOrThrow(yield* outbox.get(claimedA.id));
      if (afterA.status === "pending") {
        assert.equal(afterA.leaseOwner, null);
        assert.equal(afterA.leaseExpiresAt ?? null, null);
      }

      // The reclaimed replay-safe effect is claimable again by another worker.
      const reclaimedClaim = yield* outbox.claimNext({ workerId: "worker-b" });
      assert.isTrue(Option.isSome(reclaimedClaim));
    }).pipe(Effect.provide(Layer.fresh(makeLayers()))),
);

it.effect("outbox lease: process-bound expired effects are cancelled, not requeued", () =>
  Effect.gen(function* () {
    const outbox = yield* EffectOutbox.EffectOutboxV2;
    yield* outbox.enqueue([
      {
        id: "effect:lease:c1",
        commandId: CommandId.make("command:effect:lease:c1"),
        threadId: ThreadId.make("thread:lease-c1"),
        request: {
          type: "provider-turn.start",
          runId: RunId.make("run:lease:c1"),
        },
      },
    ]);
    const claimed = Option.getOrThrow(yield* outbox.claimNext({ workerId: "worker-a" }));
    assert.equal(claimed.request.type, "provider-turn.start");

    yield* TestClock.adjust(Duration.seconds(61));
    const reclaimed = yield* outbox.reclaimExpiredLeases;
    assert.equal(reclaimed.cancelled, 1);
    assert.equal(reclaimed.requeued, 0);

    const settled = Option.getOrThrow(yield* outbox.get(claimed.id));
    assert.equal(settled.status, "cancelled");
    assert.isNotNull(settled.completedAt);
    assert.isNull(settled.leaseExpiresAt ?? null);
  }).pipe(Effect.provide(Layer.fresh(makeLayers()))),
);

it.effect("effect worker reclaims an expired claim from a dead worker before executing", () =>
  Effect.gen(function* () {
    const executed = yield* Ref.make<ReadonlyArray<string>>([]);
    const layerExecutor = Layer.succeed(
      EffectWorker.OrchestrationEffectExecutorV2,
      EffectWorker.OrchestrationEffectExecutorV2.of({
        execute: (effect) => Ref.update(executed, (ids) => [...ids, effect.id]).pipe(Effect.asVoid),
      }),
    );
    const layerOutbox = EffectOutbox.layer.pipe(Layer.provide(SqlitePersistence.layerMemory));
    const worker = EffectWorker.layerWithOptions({ workerId: "worker-b" }).pipe(
      Layer.provideMerge(Layer.mergeAll(layerExecutor, layerOutbox)),
    );

    return yield* Effect.gen(function* () {
      const outbox = yield* EffectOutbox.EffectOutboxV2;
      const service = yield* EffectWorker.OrchestrationEffectWorkerV2;
      yield* outbox.enqueue([captureEffect("effect:lease:w1", ThreadId.make("thread:lease-w"))]);
      const deadClaim = Option.getOrThrow(yield* outbox.claimNext({ workerId: "worker-dead" }));
      assert.equal(deadClaim.request.type, "checkpoint.capture");

      yield* TestClock.adjust(Duration.seconds(61));

      assert.isTrue(yield* service.runOnce());
      assert.deepEqual(yield* Ref.get(executed), [deadClaim.id]);
      const settled = Option.getOrThrow(yield* outbox.get(deadClaim.id));
      assert.equal(settled.status, "succeeded");
    }).pipe(Effect.provide(Layer.fresh(worker)));
  }),
);
