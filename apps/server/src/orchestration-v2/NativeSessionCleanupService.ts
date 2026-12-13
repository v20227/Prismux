// @effect-diagnostics nodeBuiltinImport:off processEnvInEffect:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import type { ProviderInstanceId, ThreadId } from "@prismux/core-contracts";
import {
  readDshSingleSessionUsageRecordsAsync,
  resolveDshHomeDir,
} from "@prismux/provider-acp-registry/server/dshSessionUsage";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ServerConfig from "../config.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { readAntigravitySingleSessionUsageRecordsAsync } from "../provider/Drivers/antigravityUsageReader.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import { loadCatalogDisplayNamesFromDir } from "../usage/usageCatalogDisplayNames.ts";
import {
  CURRENT_USAGE_LEDGER_RECORD_VERSION,
  UsageLedgerStore,
  type UsageLedgerWriteRecord,
} from "../usage/UsageLedgerStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

export interface DeleteNativeSessionInput {
  readonly threadId: ThreadId;
  readonly providerInstanceId: ProviderInstanceId;
  readonly nativeSessionId: string;
  readonly cwd?: string;
}

export class NativeSessionCleanupService extends Context.Reference<{
  readonly deleteNativeSession: (input: DeleteNativeSessionInput) => Effect.Effect<void>;
}>("prismux/orchestration-v2/NativeSessionCleanupService", {
  defaultValue: () => ({
    deleteNativeSession: () => Effect.void,
  }),
}) {}

export const layer = Layer.effect(
  NativeSessionCleanupService,
  Effect.gen(function* () {
    const providerInstances = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
    const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
    const projectService = yield* ProjectService.ProjectService;
    const usageLedgerOption = yield* Effect.serviceOption(UsageLedgerStore);
    const serverConfigOption = yield* Effect.serviceOption(ServerConfig.ServerConfig);

    const resolveExistingDirectory = (candidate: string): string => {
      let current = NodePath.resolve(candidate);
      for (let depth = 0; depth < 12; depth += 1) {
        try {
          if (NodeFS.statSync(current).isDirectory()) return current;
        } catch {
          // Directory removed — walk up to nearest surviving ancestor.
        }
        const parent = NodePath.dirname(current);
        if (parent === current) break;
        current = parent;
      }
      return process.cwd();
    };

    const resolveCwd = Effect.fn("NativeSessionCleanupService.resolveCwd")(function* (
      input: DeleteNativeSessionInput,
    ) {
      const explicitCwd = input.cwd?.trim();
      if (explicitCwd && explicitCwd.length > 0) return resolveExistingDirectory(explicitCwd);
      const projection = yield* projectionStore
        .getThreadRecords(input.threadId, [])
        .pipe(Effect.option);
      if (Option.isSome(projection)) {
        const worktree = projection.value.thread.worktreePath?.trim();
        if (worktree && worktree.length > 0) return resolveExistingDirectory(worktree);
        const project = yield* projectService
          .getById(projection.value.thread.projectId, { includeDeleted: true })
          .pipe(Effect.option);
        if (Option.isSome(project) && Option.isSome(project.value)) {
          const root = project.value.value.workspaceRoot.trim();
          if (root.length > 0) return resolveExistingDirectory(root);
        }
      }
      return process.cwd();
    });

    return {
      deleteNativeSession: Effect.fn("NativeSessionCleanupService.deleteNativeSession")(function* (
        input: DeleteNativeSessionInput,
      ) {
        const nativeSessionId = input.nativeSessionId.trim();
        if (nativeSessionId.length === 0) return;

        const instance = yield* providerInstances
          .getInstance(input.providerInstanceId)
          .pipe(Effect.orElseSucceed(() => undefined));
        if (instance === undefined) return;
        const cwd = yield* resolveCwd(input);

        // Flush session usage into the persistent SQLite ledger BEFORE removing upstream session
        // files so deleted threads/sessions never erase historical token & cost records.
        if (Option.isSome(usageLedgerOption)) {
          const ledger = usageLedgerOption.value;
          yield* Effect.gen(function* () {
            const catalogLookup = Option.isSome(serverConfigOption)
              ? yield* Effect.promise(() =>
                  loadCatalogDisplayNamesFromDir(serverConfigOption.value.providerStatusCacheDir),
                )
              : undefined;

            if (instance.driverKind === "acpRegistry") {
              const dshHome = resolveDshHomeDir();
              const singleSession = yield* Effect.promise(() =>
                readDshSingleSessionUsageRecordsAsync(dshHome, nativeSessionId, cwd),
              );
              if (singleSession !== undefined && singleSession.records.length > 0) {
                const writeBatch: Array<UsageLedgerWriteRecord> = singleSession.records.map(
                  (record, idx) => ({
                    provider: record.provider,
                    recordKey:
                      record.dedupeKey ??
                      `${record.provider}\0${record.sessionId}\0${record.timestampMs}\0${record.model}\0${record.totals.uncachedInputTokens}:${record.totals.cachedInputTokens}:${record.totals.cacheCreationTokens}:${record.totals.outputTokens}:${record.totals.reasoningTokens}#${idx + 1}`,
                    sourceOrigin: "scan",
                    sessionId: record.sessionId,
                    threadId: input.threadId,
                    providerInstanceId: input.providerInstanceId,
                    sourceDir: dshHome,
                    timestampMs: record.timestampMs,
                    model: record.model,
                    rateModel: record.rateModel ?? null,
                    catalogDisplayName: catalogLookup?.get(record.provider, record.model) ?? null,
                    uncachedInputTokens: record.totals.uncachedInputTokens,
                    cachedInputTokens: record.totals.cachedInputTokens,
                    cacheCreationTokens: record.totals.cacheCreationTokens,
                    cacheCreation1hTokens: record.cacheCreation1hTokens ?? 0,
                    outputTokens: record.totals.outputTokens,
                    reasoningTokens: record.totals.reasoningTokens,
                    reportedCostUsd: record.reportedCostUsd,
                    speed: record.speed,
                    ttftMs: record.ttftMs ?? null,
                    durationMs: record.durationMs ?? null,
                    decodeMs: record.decodeMs ?? null,
                    recordVersion: CURRENT_USAGE_LEDGER_RECORD_VERSION,
                  }),
                );
                yield* ledger.upsertRecords(writeBatch);
              }
            } else if (instance.driverKind === "antigravity") {
              const geminiHome =
                process.env["GEMINI_HOME"]?.trim() || NodePath.join(NodeOS.homedir(), ".gemini");
              const agSession = yield* Effect.promise(() =>
                readAntigravitySingleSessionUsageRecordsAsync(geminiHome, nativeSessionId),
              );
              if (agSession !== undefined && agSession.records.length > 0) {
                const writeBatch: Array<UsageLedgerWriteRecord> = agSession.records.map(
                  (record, idx) => ({
                    provider: record.provider,
                    recordKey:
                      record.dedupeKey ??
                      `${record.provider}\0${record.sessionId}\0${record.timestampMs}\0${record.model}\0${record.totals.uncachedInputTokens}:${record.totals.cachedInputTokens}:${record.totals.cacheCreationTokens}:${record.totals.outputTokens}:${record.totals.reasoningTokens}#${idx + 1}`,
                    sourceOrigin: "scan",
                    sessionId: record.sessionId,
                    threadId: input.threadId,
                    providerInstanceId: input.providerInstanceId,
                    sourceDir: agSession.sourceDir,
                    timestampMs: record.timestampMs,
                    model: record.model,
                    rateModel: record.rateModel ?? null,
                    catalogDisplayName: catalogLookup?.get(record.provider, record.model) ?? null,
                    uncachedInputTokens: record.totals.uncachedInputTokens,
                    cachedInputTokens: record.totals.cachedInputTokens,
                    cacheCreationTokens: record.totals.cacheCreationTokens,
                    cacheCreation1hTokens: record.cacheCreation1hTokens ?? 0,
                    outputTokens: record.totals.outputTokens,
                    reasoningTokens: record.totals.reasoningTokens,
                    reportedCostUsd: record.reportedCostUsd,
                    speed: record.speed,
                    ttftMs: record.ttftMs ?? null,
                    durationMs: record.durationMs ?? null,
                    decodeMs: record.decodeMs ?? null,
                    recordVersion: CURRENT_USAGE_LEDGER_RECORD_VERSION,
                  }),
                );
                yield* ledger.upsertRecords(writeBatch);
              }
            }

            yield* ledger.flushThreadProviderTurns(input.threadId, catalogLookup);
          }).pipe(Effect.timeout("2 seconds"), Effect.ignoreCause);
        }

        const onCleanupFailure = (cause: unknown) =>
          Effect.logWarning("orchestration-v2.native-session-delete-failed", {
            threadId: input.threadId,
            providerInstanceId: input.providerInstanceId,
            driver: instance.driverKind,
            nativeSessionId,
            cause,
          });

        const isRetryableFsLockError = (cause: unknown): boolean => {
          const text = String(cause);
          return /\b(?:EBUSY|EPERM|EACCES|ENOTEMPTY)\b/i.test(text);
        };

        const runWithLockBackoff = <E extends { readonly _tag: string }>(
          operation: Effect.Effect<void, E>,
        ): Effect.Effect<void, E | Cause.TimeoutError> =>
          Effect.gen(function* () {
            const backoffMs = [200, 500, 1_200] as const;
            for (let attempt = 0; attempt <= backoffMs.length; attempt += 1) {
              const exit = yield* Effect.exit(operation.pipe(Effect.timeout("15 seconds")));
              if (exit._tag === "Success") {
                yield* Effect.logDebug("orchestration-v2.native-session-deleted", {
                  threadId: input.threadId,
                  providerInstanceId: input.providerInstanceId,
                  driver: instance.driverKind,
                  nativeSessionId,
                  attempt,
                });
                return;
              }
              const delayMs = backoffMs[attempt];
              if (delayMs !== undefined && isRetryableFsLockError(exit.cause)) {
                yield* Effect.sleep(`${delayMs} millis`);
                continue;
              }
              return yield* Effect.failCause(exit.cause);
            }
          });

        // Best-effort: never block or fail Prismux thread deletion if an upstream session is
        // already missing, offline, or does not support deletion.
        if (instance.deleteNativeSession !== undefined) {
          yield* runWithLockBackoff(
            instance.deleteNativeSession({ cwd, sessionId: nativeSessionId }),
          ).pipe(Effect.catchCause(onCleanupFailure));
        } else if (instance.acpSessionManagement !== undefined) {
          yield* runWithLockBackoff(
            instance.acpSessionManagement.deleteSession({ cwd, sessionId: nativeSessionId }),
          ).pipe(Effect.catchCause(onCleanupFailure));
        }
      }),
    };
  }),
);
