import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Context from "effect/Context";
import type * as Digest from "effect/crypto/Digest";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import type * as Path from "effect/Path";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { SCAN_CACHE_FILE_NAME } from "./usage/usageScanCache.ts";
import { TestClock } from "effect/testing";
import * as SqlClient from "effect/sql/SqlClient";
import * as Sqlite from "./persistence/Sqlite.ts";
import { checkpointRefForScopeOrdinal } from "./orchestration-v2/CheckpointService.ts";
import {
  DEFAULT_SERVER_SETTINGS,
  type WorktreeKeepWhen,
  type StorageCleanupSettings,
  type TerminalMetadataStreamEvent,
  type TerminalSummary,
} from "@prismux/core-contracts";
import * as HostProcess from "@prismux/core-shared/HostProcess";
import * as ServerConfig from "./config.ts";
import * as StorageCleanup from "./storageCleanup.ts";
import * as GitVcsDriver from "./vcs/GitVcsDriver.ts";
import * as TaskFolders from "./workspace/TaskFolders.ts";
import { layerTaskFoldersWithGit } from "./workspace/TaskFolders.testkit.ts";
import * as GitManager from "./git/GitManager.ts";
import * as GitWorkflowService from "./git/GitWorkflowService.ts";
import * as Settings from "./serverSettings.ts";
import * as ProjectionStore from "./orchestration-v2/ProjectionStore.ts";
import * as ProviderSessionManager from "./orchestration-v2/ProviderSessionManager.ts";
import * as ProjectStore from "./orchestration-v2/ProjectStore.ts";
import * as Orchestrator from "./orchestration-v2/Orchestrator.ts";
import * as ThreadManagement from "./orchestration-v2/ThreadManagementService.ts";
import * as TerminalManager from "./terminal/Manager.ts";
import { CodexProviderCapabilitiesV2 } from "./orchestration-v2/Adapters/CodexAdapterV2.ts";
import { ServerActivation } from "./serverActivation.ts";
import { withWorkspaceLease } from "./workspace/workspaceLease.ts";
import { describe, expect, it } from "@effect/vitest";
import {
  CheckpointScopeId,
  EventId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2ThreadShell,
} from "@prismux/core-contracts";
import * as DateTime from "effect/DateTime";
import {
  storageCleanupActivityAt,
  storageCleanupPullRequestMerged,
  storageCleanupThreadIdle,
} from "./storageCleanup.ts";

// Isolated baseline for worktree policy tests that predate safe default retention timers.

import {
  DAY_MS,
  NOW_MS,
  TEST_STORAGE_CLEANUP_DEFAULTS,
  at,
  cleanupFixture,
  cleanupTestLayer,
  pausedMeasurementFixture,
  runCleanupTest,
  shell,
} from "./storageCleanup.testkit.ts";

describe("settled worktree rechecks", () => {
  it.effect.each(["autoResumeLimitedThreads", "snoozeLimitedThreads"] as const)(
    "keeps a usage-limited checkout when %s is enabled during measurement",
    (preference) =>
      runCleanupTest(
        Effect.gen(function* () {
          yield* TestClock.setTime(NOW_MS);
          const fixture = yield* pausedMeasurementFixture();
          fixture.setSettings({ autoResumeLimitedThreads: false, snoozeLimitedThreads: false });
          fixture.setThreads([
            shell({
              branch: "feature",
              worktreePath: fixture.worktree,
              status: "failed",
              latestRunId: RunId.make("limited-run"),
              lastErrorClass: "usage_limit",
              usageLimitResetAt: DateTime.formatIso(at(DAY_MS)),
            }),
          ]);
          const run = yield* fixture.service.runNow.pipe(Effect.forkChild);
          yield* Deferred.await(fixture.measuring);
          fixture.setSettings({ [preference]: true });
          yield* Deferred.succeed(fixture.resume, undefined);
          const report = yield* Fiber.join(run);
          expect(report.entries[0]).toMatchObject({
            outcome: "kept",
            reason: "Settings changed since check",
          });
          expect(yield* fixture.fs.exists(fixture.worktree)).toBe(true);
        }),
      ),
  );
  it.effect("keeps a task folder when settings change after its checks began", () =>
    runCleanupTest(
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW_MS);
        const fixture = yield* cleanupFixture();
        fixture.setSettings({
          autoResumeLimitedThreads: false,
          storageCleanup: {
            ...TEST_STORAGE_CLEANUP_DEFAULTS,
            worktreeSettledAfterDays: 0,
          },
        });
        fixture.setThreads([
          shell({ branch: "feature", worktreePath: fixture.worktree, settledAt: at(0) }),
        ]);
        let removals = 0;
        fixture.setTaskFolders({
          find: () =>
            Effect.sync(() => {
              fixture.setSettings({ autoResumeLimitedThreads: true });
              return {
                root: fixture.worktree,
                projectId: ProjectId.make("project-1"),
                projectRoot: fixture.repo,
                anchor: fixture.repo,
                projectPath: fixture.worktree,
                projectIsWorktree: true,
                repositories: [],
              };
            }),
          remove: () =>
            Effect.sync(() => {
              removals += 1;
              return { removed: [], kept: [] };
            }),
        });
        const report = yield* fixture.service.runNow;
        expect(report.entries[0]).toMatchObject({
          outcome: "kept",
          reason: "Settings changed since check",
        });
        expect(removals).toBe(0);
      }),
    ),
  );
  it.effect("keeps a task folder's checkout when settings change while it is measured", () =>
    runCleanupTest(
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW_MS);
        const fixture = yield* pausedMeasurementFixture();
        fixture.setSettings({
          autoResumeLimitedThreads: false,
          storageCleanup: {
            ...TEST_STORAGE_CLEANUP_DEFAULTS,
            worktreeSettledAfterDays: 0,
          },
        });
        fixture.setThreads([
          shell({ branch: "feature", worktreePath: fixture.worktree, settledAt: at(0) }),
        ]);
        fixture.setTaskFolders({
          find: () =>
            Effect.succeed({
              root: fixture.worktree,
              projectId: ProjectId.make("project-1"),
              projectRoot: fixture.repo,
              anchor: fixture.repo,
              projectPath: fixture.worktree,
              projectIsWorktree: true,
              repositories: [],
            }),
          remove: (input) =>
            Effect.gen(function* () {
              const verdict = yield* input.inspect!({
                worktreePath: fixture.worktree,
                repositoryPath: fixture.repo,
              });
              return {
                removed: [],
                kept:
                  verdict.keep === null ? [] : [{ path: fixture.worktree, reason: verdict.keep }],
              };
            }),
        });
        const run = yield* fixture.service.runNow.pipe(Effect.forkChild);
        yield* Deferred.await(fixture.measuring);
        fixture.setSettings({ autoResumeLimitedThreads: true });
        yield* Deferred.succeed(fixture.resume, undefined);
        const report = yield* Fiber.join(run);
        expect(report.entries[0]).toMatchObject({
          outcome: "kept",
          reason: "Settings changed since check",
        });
      }),
    ),
  );
  it.effect.each([{ settledAt: null }, { settledAt: at(DAY_MS) }])(
    "keeps a checkout changed during measurement (%j)",
    (change) =>
      runCleanupTest(
        Effect.gen(function* () {
          yield* TestClock.setTime(NOW_MS);
          const fixture = yield* pausedMeasurementFixture();
          const thread = shell({
            branch: "feature",
            worktreePath: fixture.worktree,
            settledAt: at(0),
          });
          fixture.setSettings({
            storageCleanup: {
              ...TEST_STORAGE_CLEANUP_DEFAULTS,
              worktreeSettledAfterDays: 0,
            },
          });
          fixture.setThreads([thread]);
          const run = yield* fixture.service.runNow.pipe(Effect.forkChild);
          yield* Deferred.await(fixture.measuring);
          fixture.setThreads([{ ...thread, ...change }]);
          yield* Deferred.succeed(fixture.resume, undefined);
          const report = yield* Fiber.join(run);
          expect(report.entries[0]?.reason).toBe(
            "Thread activity or shared worktree changed since check",
          );
          expect(yield* fixture.fs.exists(fixture.worktree)).toBe(true);
        }),
      ),
  );
});

it.effect("keeps saved usage data when removing a settled checkout", () =>
  runCleanupTest(
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MS);
      const fixture = yield* cleanupFixture();
      fixture.setSettings({
        storageCleanup: { ...TEST_STORAGE_CLEANUP_DEFAULTS, worktreeSettledAfterDays: 0 },
      });
      fixture.setThreads([
        shell({ branch: "feature", worktreePath: fixture.worktree, settledAt: at(0) }),
      ]);
      yield* fixture.fs.makeDirectory(fixture.config.stateDir, { recursive: true });
      const cachePath = `${fixture.config.stateDir}/${SCAN_CACHE_FILE_NAME}`;
      const savedUsage = JSON.stringify({ tokens: 12345, cost: 1.25 });
      yield* fixture.fs.writeFileString(cachePath, savedUsage);
      expect((yield* fixture.service.runNow).counts.removed).toBe(1);
      expect(yield* fixture.fs.readFileString(cachePath)).toBe(savedUsage);
    }),
  ),
);

it.live(
  "enforces browser-artifacts LRU cap, terminal log TTL/LRU cap, heapsnapshot pruning, orphan attachments, and triage cleanup",
  () =>
    runCleanupTest(
      Effect.gen(function* () {
        expect(DEFAULT_SERVER_SETTINGS.storageCleanup).toMatchObject({
          worktreeSettledAfterDays: 7,
          worktreeOnMerge: true,
          browserArtifactsAfterDays: 14,
          logsAfterDays: 14,
        });
        const { service, fs, config, worktree, disable, setSettings, setThreads } =
          yield* cleanupFixture().pipe(
            Effect.provideService(StorageCleanup.StorageCleanupCaps, {
              ...StorageCleanup.DEFAULT_STORAGE_CLEANUP_CAPS,
              browserArtifactsMaxBytes: 12,
              terminalLogsMaxBytes: 12,
            }),
          );
        disable();
        setThreads([
          shell({ branch: "feature", worktreePath: worktree }),
          shell({ id: ThreadId.make("archived-thread"), archivedAt: at(-3 * DAY_MS) }),
        ]);
        setSettings({
          storageCleanup: {
            ...TEST_STORAGE_CLEANUP_DEFAULTS,
            worktreeAfterDays: null,
            worktreeSettledAfterDays: null,
            worktreeOnMerge: false,
            worktreeOnDelete: false,
            worktreeUnchanged: false,
            browserArtifactsAfterDays: 14,
            logsAfterDays: 14,
          },
        });

        const nowSec = Math.floor((yield* Clock.currentTimeMillis) / 1000);
        const daySec = 24 * 60 * 60;

        // 1. Browser artifacts: 3 fresh 8-byte files exceed 12-byte LRU cap -> oldest 2 evicted, newest kept.
        yield* fs.makeDirectory(config.browserArtifactsDir, { recursive: true });
        for (const [index, name] of ["a.png", "b.png", "c.png"].entries()) {
          const file = `${config.browserArtifactsDir}/${name}`;
          yield* fs.writeFileString(file, "12345678");
          yield* fs.utimes(file, nowSec - (3 - index) * 60, nowSec - (3 - index) * 60);
        }

        // 2. Terminal logs: 1 expired (>14d), plus 2 fresh 8-byte logs exceeding 12-byte cap -> expired + oldest fresh removed, newest kept; active server.log kept.
        yield* fs.makeDirectory(config.terminalLogsDir, { recursive: true });
        const activeServerLog = `${config.logsDir}/server.log`;
        yield* fs.writeFileString(activeServerLog, "active-server-log");
        yield* fs.utimes(activeServerLog, nowSec - 30 * daySec, nowSec - 30 * daySec);

        const expiredTerm = `${config.terminalLogsDir}/term-old.log`;
        const midTerm = `${config.terminalLogsDir}/term-mid.log`;
        const freshTerm = `${config.terminalLogsDir}/term-fresh.log`;
        yield* fs.writeFileString(expiredTerm, "old-log!");
        yield* fs.utimes(expiredTerm, nowSec - 20 * daySec, nowSec - 20 * daySec);
        yield* fs.writeFileString(midTerm, "12345678");
        yield* fs.utimes(midTerm, nowSec - 120, nowSec - 120);
        yield* fs.writeFileString(freshTerm, "87654321");
        yield* fs.utimes(freshTerm, nowSec - 60, nowSec - 60);

        // 3. Heapsnapshots: 1 expired (>7d) + 3 fresh -> expired + oldest fresh removed, 2 newest kept.
        const oldHeap = `${config.logsDir}/server-1.heapsnapshot`;
        const freshHeaps = [
          `${config.logsDir}/server-2.heapsnapshot`,
          `${config.logsDir}/server-3.heapsnapshot`,
          `${config.logsDir}/server-4.heapsnapshot`,
        ] as const;
        yield* fs.writeFileString(oldHeap, "heap");
        yield* fs.utimes(oldHeap, nowSec - 10 * daySec, nowSec - 10 * daySec);
        for (const [index, file] of freshHeaps.entries()) {
          yield* fs.writeFileString(file, "heap");
          yield* fs.utimes(file, nowSec - (3 - index) * 60, nowSec - (3 - index) * 60);
        }

        // 4. Attachments: live thread-1 and archived-thread kept, recent orphan (<1h) kept, pending kept, old orphan (>1h) removed.
        yield* fs.makeDirectory(config.attachmentsDir, { recursive: true });
        const liveAttachment = `${config.attachmentsDir}/thread-1-11111111-1111-4111-8111-111111111111-png.png`;
        const archivedAttachment = `${config.attachmentsDir}/archived-thread-55555555-5555-4555-8555-555555555555-png.png`;
        const recentOrphan = `${config.attachmentsDir}/deleted-thread-22222222-2222-4222-8222-222222222222-png.png`;
        const staleOrphan = `${config.attachmentsDir}/deleted-thread-33333333-3333-4333-8333-333333333333-png.png`;
        const pendingAttachment = `${config.attachmentsDir}/pending-44444444-4444-4444-8444-444444444444-png.png`;
        for (const file of [
          liveAttachment,
          archivedAttachment,
          recentOrphan,
          staleOrphan,
          pendingAttachment,
        ]) {
          yield* fs.writeFileString(file, "img");
        }
        yield* fs.utimes(liveAttachment, nowSec - 3 * daySec, nowSec - 3 * daySec);
        yield* fs.utimes(archivedAttachment, nowSec - 3 * daySec, nowSec - 3 * daySec);
        yield* fs.utimes(staleOrphan, nowSec - 3 * 60 * 60, nowSec - 3 * 60 * 60);
        yield* fs.utimes(pendingAttachment, nowSec - 3 * 60 * 60, nowSec - 3 * 60 * 60);

        // 5. Triage sessions: >14d directory removed, fresh directory kept.
        const oldTriageDir = `${config.stateDir}/triage/2026-01-01`;
        const freshTriageDir = `${config.stateDir}/triage/2026-11-25`;
        yield* fs.makeDirectory(oldTriageDir, { recursive: true });
        yield* fs.makeDirectory(freshTriageDir, { recursive: true });
        yield* fs.writeFileString(`${oldTriageDir}/context.md`, "old triage");
        yield* fs.utimes(`${oldTriageDir}/context.md`, nowSec - 20 * daySec, nowSec - 20 * daySec);
        yield* fs.utimes(oldTriageDir, nowSec - 20 * daySec, nowSec - 20 * daySec);
        yield* fs.writeFileString(`${freshTriageDir}/context.md`, "fresh triage");

        const report = yield* service.runNow;
        const browserEntry = report.entries.find((e) => e.kind === "browser-artifacts");
        expect(browserEntry).toMatchObject({ outcome: "removed", files: 2, bytes: 16 });
        expect(yield* fs.readDirectory(config.browserArtifactsDir)).toEqual(["c.png"]);

        const logsEntry = report.entries.find((e) => e.kind === "logs");
        // 2 terminal logs (expired + mid) + 2 heapsnapshots (expired + oldest fresh) = 4 files
        expect(logsEntry).toMatchObject({ outcome: "removed", files: 4 });
        expect(yield* fs.exists(activeServerLog)).toBe(true);
        expect(yield* fs.exists(expiredTerm)).toBe(false);
        expect(yield* fs.exists(midTerm)).toBe(false);
        expect(yield* fs.exists(freshTerm)).toBe(true);
        expect(yield* fs.exists(oldHeap)).toBe(false);
        expect(yield* fs.exists(freshHeaps[0])).toBe(false);
        expect(yield* fs.exists(freshHeaps[1])).toBe(true);
        expect(yield* fs.exists(freshHeaps[2])).toBe(true);

        expect(yield* fs.exists(liveAttachment)).toBe(true);
        expect(yield* fs.exists(archivedAttachment)).toBe(true);
        expect(yield* fs.exists(recentOrphan)).toBe(true);
        expect(yield* fs.exists(pendingAttachment)).toBe(true);
        expect(yield* fs.exists(staleOrphan)).toBe(false);

        expect(yield* fs.exists(oldTriageDir)).toBe(false);
        expect(yield* fs.exists(freshTriageDir)).toBe(true);
      }),
    ),
);

describe("ephemeral subagent workspace row filtering", () => {
  it.live(
    "removes a deleted subagent worktree even when a legacy subagent-only projection_workspaces row exists, while protecting user workspaces",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const fixture = yield* cleanupFixture(
          {
            ...TEST_STORAGE_CLEANUP_DEFAULTS,
            worktreeAfterDays: null,
            worktreeOnDelete: true,
          },
          sql,
        );
        const timestamp = DateTime.formatIso(at(0));
        const subagentId = ThreadId.make("subagent-leaked-ws");
        yield* sql`INSERT INTO projection_projects ${sql.insert({
          project_id: "project-1",
          title: "Subagent workspace test",
          workspace_root: fixture.repo,
          scripts_json: "[]",
          created_at: timestamp,
          updated_at: timestamp,
          deleted_at: null,
        })}`;
        yield* sql`INSERT INTO projection_workspaces ${sql.insert({
          workspace_id: "ws-leaked-subagent",
          project_id: "project-1",
          title: "feature",
          has_custom_title: 0,
          kind: "worktree",
          branch: "feature",
          worktree_path: fixture.worktree,
          created_at: timestamp,
          updated_at: timestamp,
          archived_at: null,
          deleted_at: null,
        })}`;
        yield* sql`INSERT INTO orchestration_v2_projection_threads ${sql.insert({
          thread_id: subagentId,
          project_id: "project-1",
          title: "Subagent",
          default_provider: "codex",
          runtime_mode: "full-access",
          interaction_mode: "default",
          created_at: timestamp,
          updated_at: timestamp,
          archived_at: null,
          deleted_at: timestamp,
          payload_json: JSON.stringify({
            id: subagentId,
            projectId: "project-1",
            title: "Subagent",
            providerInstanceId: "codex",
            modelSelection: { instanceId: "codex", model: "gpt-5" },
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: "feature",
            worktreePath: fixture.worktree,
            activeProviderThreadId: null,
            lineage: {
              rootThreadId: "parent-thread",
              parentThreadId: "parent-thread",
              relationshipToParent: "subagent",
              depth: 1,
            },
            forkedFrom: null,
            createdBy: "agent",
            creationSource: "mcp",
            createdAt: timestamp,
            updatedAt: timestamp,
            archivedAt: null,
            settledOverride: null,
            settledAt: null,
            lastVisitedAt: null,
            deletedAt: timestamp,
          }),
        })}`;
        const deletedSubagent = shell({
          id: subagentId,
          branch: "feature",
          worktreePath: fixture.worktree,
          deletedAt: at(-1),
          lineage: {
            rootThreadId: ThreadId.make("parent-thread"),
            parentThreadId: ThreadId.make("parent-thread"),
            relationshipToParent: "subagent",
          },
        });
        fixture.setThreads([]);
        fixture.setDeletedThreads([deletedSubagent]);
        const report = yield* fixture.service.runNow;
        expect(report.entries.some((entry) => entry.outcome === "removed")).toBe(true);
        expect(yield* fixture.fs.exists(fixture.worktree)).toBe(false);
      }).pipe(Effect.provide(Layer.mergeAll(cleanupTestLayer, Sqlite.layerMemory))),
  );

  it.live("still protects a deleted thread's worktree when a user workspace owns it", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const fixture = yield* cleanupFixture(
        {
          ...TEST_STORAGE_CLEANUP_DEFAULTS,
          worktreeAfterDays: null,
          worktreeOnDelete: true,
        },
        sql,
      );
      const timestamp = DateTime.formatIso(at(0));
      const userThreadId = ThreadId.make("user-ws-thread");
      yield* sql`INSERT INTO projection_projects ${sql.insert({
        project_id: "project-1",
        title: "User workspace test",
        workspace_root: fixture.repo,
        scripts_json: "[]",
        created_at: timestamp,
        updated_at: timestamp,
        deleted_at: null,
      })}`;
      yield* sql`INSERT INTO projection_workspaces ${sql.insert({
        workspace_id: "ws-user-real",
        project_id: "project-1",
        title: "My Feature",
        has_custom_title: 1,
        kind: "worktree",
        branch: "feature",
        worktree_path: fixture.worktree,
        created_at: timestamp,
        updated_at: timestamp,
        archived_at: null,
        deleted_at: null,
      })}`;
      yield* sql`INSERT INTO orchestration_v2_projection_threads ${sql.insert({
        thread_id: userThreadId,
        project_id: "project-1",
        title: "User thread",
        default_provider: "codex",
        runtime_mode: "full-access",
        interaction_mode: "default",
        created_at: timestamp,
        updated_at: timestamp,
        archived_at: null,
        deleted_at: timestamp,
        payload_json: JSON.stringify({
          id: userThreadId,
          projectId: "project-1",
          title: "User thread",
          providerInstanceId: "codex",
          modelSelection: { instanceId: "codex", model: "gpt-5" },
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: "feature",
          worktreePath: fixture.worktree,
          activeProviderThreadId: null,
          lineage: {
            rootThreadId: userThreadId,
            parentThreadId: null,
            relationshipToParent: null,
            depth: 0,
          },
          forkedFrom: null,
          createdBy: "user",
          creationSource: "web",
          createdAt: timestamp,
          updatedAt: timestamp,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
          deletedAt: timestamp,
        }),
      })}`;
      fixture.setThreads([]);
      fixture.setDeletedThreads([
        shell({
          id: userThreadId,
          branch: "feature",
          worktreePath: fixture.worktree,
          deletedAt: at(-1),
        }),
      ]);
      const report = yield* fixture.service.runNow;
      expect(report.entries[0]).toMatchObject({
        outcome: "kept",
        reason: "Workspace is still active",
      });
      expect(yield* fixture.fs.exists(fixture.worktree)).toBe(true);
    }).pipe(Effect.provide(Layer.mergeAll(cleanupTestLayer, Sqlite.layerMemory))),
  );
});
