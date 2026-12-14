import {
  isOrchestrationV2WorkActive,
  latestProviderTurnForAttempt,
  type OrchestrationV2Command,
  type OrchestrationV2ContextSourcePoint,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2ProviderSession,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2Run,
  type OrchestrationV2Subagent,
  type OrchestrationV2ThreadProjection,
} from "@prismux/core-contracts";
import { runRanAfter } from "@prismux/core-shared/orchestrationV2ThreadError";

import { contextBoundaryOrdinal, isScheduledFreshRun } from "./contextBoundary.ts";

// Pure projection queries extracted from Orchestrator.ts (no Effect context, no I/O).

export function latestStableRun(
  projection: Pick<OrchestrationV2ThreadProjection, "runs">,
): OrchestrationV2Run | null {
  return (
    projection.runs
      .filter((run) => run.status === "completed" && run.checkpointId !== null)
      .toSorted((left, right) => right.ordinal - left.ordinal)[0] ?? null
  );
}

export function runForSourcePoint(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "checkpoints">,
  sourcePoint: Extract<
    OrchestrationV2Command,
    { readonly type: "thread.fork" | "thread.merge_back" }
  >["sourcePoint"],
): OrchestrationV2Run | null {
  switch (sourcePoint.type) {
    case "latest_stable":
      return latestStableRun(projection);
    case "run":
      return projection.runs.find((run) => run.id === sourcePoint.runId) ?? null;
    case "checkpoint": {
      const checkpoint = projection.checkpoints.find(
        (candidate) => candidate.id === sourcePoint.checkpointId,
      );
      return checkpoint?.runId === null || checkpoint === undefined
        ? null
        : (projection.runs.find((run) => run.id === checkpoint.runId) ?? null);
    }
  }
}

export function ranSince(run: OrchestrationV2Run, floor: OrchestrationV2Run): boolean {
  return run.id === floor.id || runRanAfter(run, floor);
}

export function providerThreadForRun(
  projection: Pick<OrchestrationV2ThreadProjection, "providerThreads">,
  run: OrchestrationV2Run,
): OrchestrationV2ProviderThread | undefined {
  return run.providerThreadId === null
    ? undefined
    : projection.providerThreads.find((candidate) => candidate.id === run.providerThreadId);
}

export function providerTurnForRun(
  projection: Pick<OrchestrationV2ThreadProjection, "providerTurns" | "attempts">,
  run: OrchestrationV2Run,
): OrchestrationV2ProviderTurn | undefined {
  if (run.activeAttemptId === null) {
    return undefined;
  }

  return (
    latestProviderTurnForAttempt(projection.providerTurns, run.activeAttemptId) ??
    projection.providerTurns.find((turn) => {
      const attempt = projection.attempts.find((candidate) => candidate.id === run.activeAttemptId);
      return attempt?.providerTurnId === turn.id;
    })
  );
}

export function contextSourcePointForRun(
  projection: Pick<
    OrchestrationV2ThreadProjection,
    "thread" | "providerThreads" | "providerTurns" | "attempts"
  >,
  run: OrchestrationV2Run,
): OrchestrationV2ContextSourcePoint {
  const providerThread = providerThreadForRun(projection, run);
  const providerTurn = providerTurnForRun(projection, run);
  return {
    threadId: projection.thread.id,
    runId: run.id,
    ...(run.checkpointId === null ? {} : { checkpointId: run.checkpointId }),
    ...(providerThread?.nativeThreadRef === null || providerThread?.nativeThreadRef === undefined
      ? {}
      : { providerThreadRef: providerThread.nativeThreadRef }),
    ...(providerTurn?.nativeTurnRef === null || providerTurn?.nativeTurnRef === undefined
      ? {}
      : { providerTurnRef: providerTurn.nativeTurnRef }),
  };
}

export function conversationProviderThread(
  projection: Pick<
    OrchestrationV2ThreadProjection,
    "thread" | "providerThreads" | "runs" | "turnItems"
  >,
): OrchestrationV2ProviderThread | undefined {
  const startedByScheduledFreshRun = (providerThread: OrchestrationV2ProviderThread) =>
    projection.runs.some(
      (run) =>
        run.ordinal === providerThread.firstRunOrdinal &&
        isScheduledFreshRun(run, projection.turnItems),
    );
  const active = projection.providerThreads.find(
    (candidate) => candidate.id === projection.thread.activeProviderThreadId,
  );
  if (active === undefined) return active;
  const boundary = contextBoundaryOrdinal(projection);
  // A pre-clear session that is still alive (background work) can become active again on its updates.
  if (!startedByScheduledFreshRun(active) && !providerThreadPredatesBoundary(active, boundary)) {
    return active;
  }
  return (
    projection.providerThreads
      .filter(
        (candidate) =>
          candidate.appThreadId === projection.thread.id &&
          candidate.ownerNodeId === null &&
          candidate.lastRunOrdinal !== null &&
          !providerThreadPredatesBoundary(candidate, boundary) &&
          !startedByScheduledFreshRun(candidate),
      )
      .toSorted((left, right) => (right.lastRunOrdinal ?? 0) - (left.lastRunOrdinal ?? 0))[0] ??
    active
  );
}

export function dispatchProviderThread(
  projection: Pick<
    OrchestrationV2ThreadProjection,
    "thread" | "providerThreads" | "runs" | "turnItems"
  >,
  message: Pick<OrchestrationV2ConversationMessage, "notification" | "delegatedCompletion">,
  freshContext: boolean,
): OrchestrationV2ProviderThread | undefined {
  return freshContext ||
    message.notification !== undefined ||
    message.delegatedCompletion !== undefined
    ? projection.providerThreads.find(
        (candidate) => candidate.id === projection.thread.activeProviderThreadId,
      )
    : conversationProviderThread(projection);
}

export function providerThreadPredatesBoundary(
  providerThread: Pick<OrchestrationV2ProviderThread, "firstRunOrdinal">,
  boundary: number,
): boolean {
  return (
    boundary > 0 &&
    (providerThread.firstRunOrdinal === null || providerThread.firstRunOrdinal < boundary)
  );
}

export function uniqueSessions(
  sessions: ReadonlyArray<OrchestrationV2ProviderSession>,
): ReadonlyArray<OrchestrationV2ProviderSession> {
  return Array.from(new Map(sessions.map((session) => [session.id, session])).values());
}

export function isHandoffSourceRun(run: OrchestrationV2Run): boolean {
  return (
    run.status === "completed" ||
    run.status === "failed" ||
    run.status === "interrupted" ||
    // A queued request cancelled before it started never reached any provider.
    (run.status === "cancelled" && run.startedAt !== null)
  );
}

export const hasRunningDelegatedTasks = (subagents: ReadonlyArray<OrchestrationV2Subagent>) =>
  subagents.some(
    (task) =>
      task.origin === "app_owned" &&
      task.childThreadId !== null &&
      isOrchestrationV2WorkActive(task.status),
  );
