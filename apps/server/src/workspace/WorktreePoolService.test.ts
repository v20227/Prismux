// @effect-diagnostics-next-line nodeBuiltinImport:off -- Real git CLI fixture setup for worktree pool tests.
import * as NodeChildProcess from "node:child_process";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Real temporary directory fixture management for git worktrees.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Path manipulation for real git worktree fixtures.
import * as NodePath from "node:path";
import { ProjectId } from "@prismux/core-contracts";
import { afterEach, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { createWorktreePool } from "./WorktreePoolService.ts";

const tempDirs: string[] = [];

function createTempRepo(): { repoRoot: string; baseCommit: string } {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "prismux-wt-pool-"));
  tempDirs.push(dir);
  const repoRoot = NodePath.join(dir, "repo");
  NodeFS.mkdirSync(repoRoot, { recursive: true });
  NodeChildProcess.execFileSync("git", ["init", "-b", "main"], {
    cwd: repoRoot,
    windowsHide: true,
  });
  NodeChildProcess.execFileSync("git", ["config", "user.email", "test@prismux.dev"], {
    cwd: repoRoot,
    windowsHide: true,
  });
  NodeChildProcess.execFileSync("git", ["config", "user.name", "Prismux Test"], {
    cwd: repoRoot,
    windowsHide: true,
  });
  NodeFS.writeFileSync(NodePath.join(repoRoot, ".gitignore"), "node_modules/\n");
  NodeFS.writeFileSync(NodePath.join(repoRoot, "README.md"), "hello\n");
  NodeChildProcess.execFileSync("git", ["add", "."], { cwd: repoRoot, windowsHide: true });
  NodeChildProcess.execFileSync("git", ["commit", "-m", "initial"], {
    cwd: repoRoot,
    windowsHide: true,
  });
  const baseCommit = NodeChildProcess.execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: repoRoot,
    encoding: "utf8",
    windowsHide: true,
  }).trim();
  return { repoRoot, baseCommit };
}

function addWorktree(repoRoot: string, wtPath: string, branch: string): void {
  NodeChildProcess.execFileSync("git", ["worktree", "add", "-b", branch, wtPath, "HEAD"], {
    cwd: repoRoot,
    windowsHide: true,
  });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

describe("WorktreePoolService", () => {
  const projectId = ProjectId.make("project:pool-test");

  it.live(
    "parks clean worktrees into the warm pool, preserves node_modules across reuse, and enforces pool quota",
    () =>
      Effect.gen(function* () {
        const { repoRoot, baseCommit } = createTempRepo();
        const wt1 = NodePath.join(NodePath.dirname(repoRoot), "wt-1");
        const wt2 = NodePath.join(NodePath.dirname(repoRoot), "wt-2");
        addWorktree(repoRoot, wt1, "swarm/worker-1");
        addWorktree(repoRoot, wt2, "swarm/worker-2");

        // Seed gitignored node_modules cache in wt1.
        const cacheMarker = NodePath.join(wt1, "node_modules", ".cache-marker");
        NodeFS.mkdirSync(NodePath.dirname(cacheMarker), { recursive: true });
        NodeFS.writeFileSync(cacheMarker, "warm-deps");

        const pool = createWorktreePool({ maxPerRepo: 1 });

        const res1 = yield* pool.reclaim({
          projectId,
          baseRepoRoot: repoRoot,
          worktreePath: wt1,
          branch: "swarm/worker-1",
        });
        expect(res1.outcome).toBe("pooled");
        expect(res1.poolSize).toBe(1);
        expect(NodeFS.existsSync(cacheMarker)).toBe(true);

        const res2 = yield* pool.reclaim({
          projectId,
          baseRepoRoot: repoRoot,
          worktreePath: wt2,
          branch: "swarm/worker-2",
        });
        expect(res2.outcome).toBe("removed");
        expect(res2.poolSize).toBe(1);
        expect(NodeFS.existsSync(wt2)).toBe(false);

        const acquired = yield* pool.acquire({
          projectId,
          baseRepoRoot: repoRoot,
          startRef: baseCommit,
          newBranch: "swarm/worker-3",
        });
        expect(Option.isSome(acquired)).toBe(true);
        if (Option.isSome(acquired)) {
          expect(acquired.value.path).toBe(NodePath.resolve(wt1));
          expect(acquired.value.refName).toBe("swarm/worker-3");
          expect(acquired.value.reused).toBe(true);
        }
        expect(NodeFS.existsSync(cacheMarker)).toBe(true);
        const activeBranch = NodeChildProcess.execFileSync("git", ["branch", "--show-current"], {
          cwd: wt1,
          encoding: "utf8",
          windowsHide: true,
        }).trim();
        expect(activeBranch).toBe("swarm/worker-3");
      }),
  );

  it.live("refuses to reclaim dirty worktrees or the primary repository root", () =>
    Effect.gen(function* () {
      const { repoRoot } = createTempRepo();
      const wtDirty = NodePath.join(NodePath.dirname(repoRoot), "wt-dirty");
      addWorktree(repoRoot, wtDirty, "swarm/dirty");
      NodeFS.writeFileSync(NodePath.join(wtDirty, "README.md"), "uncommitted change\n");

      const pool = createWorktreePool({ maxPerRepo: 2 });
      const dirtyRes = yield* pool.reclaim({
        projectId,
        baseRepoRoot: repoRoot,
        worktreePath: wtDirty,
      });
      expect(dirtyRes.outcome).toBe("skipped_dirty");
      expect(NodeFS.existsSync(wtDirty)).toBe(true);

      const rootRes = yield* pool.reclaim({
        projectId,
        baseRepoRoot: repoRoot,
        worktreePath: repoRoot,
      });
      expect(rootRes.outcome).toBe("skipped_unsafe");
      expect(NodeFS.existsSync(repoRoot)).toBe(true);
    }),
  );

  it.live("evicts warm entries after idle TTL expiry", () =>
    Effect.gen(function* () {
      const { repoRoot } = createTempRepo();
      const wt = NodePath.join(NodePath.dirname(repoRoot), "wt-ttl");
      addWorktree(repoRoot, wt, "swarm/ttl");

      let clockMs = 1_000_000;
      const pool = createWorktreePool({ maxPerRepo: 2, idleTtlMs: 60_000, now: () => clockMs });
      const parked = yield* pool.reclaim({
        projectId,
        baseRepoRoot: repoRoot,
        worktreePath: wt,
      });
      expect(parked.outcome).toBe("pooled");

      clockMs += 30_000;
      expect(yield* pool.evictExpired()).toBe(0);
      expect(NodeFS.existsSync(wt)).toBe(true);

      clockMs += 35_000;
      expect(yield* pool.evictExpired()).toBe(1);
      expect(NodeFS.existsSync(wt)).toBe(false);
    }),
  );
});
