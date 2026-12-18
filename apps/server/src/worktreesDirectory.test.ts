import * as NodeOS from "node:os";

import { assert, describe, it } from "@effect/vitest";
import { NodeServices } from "@effect/platform-node";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import {
  ensureInsideWorktreeGitExclude,
  LEGACY_PROJECT_SIBLING_WORKTREES_DIRNAME,
  managedProjectWorktreesDirectories,
  PROJECT_SIBLING_WORKTREES_DIR,
  resolveWorktreeCreationLocation,
} from "./worktreesDirectory.ts";

describe("worktreesDirectory", () => {
  it.effect("defaults to project-sibling .prismux/worktrees folder beside the project root", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const defaultDir = path.resolve(NodeOS.homedir(), ".prismux", "worktrees");
      const projectRoot = path.resolve(NodeOS.tmpdir(), "fish-projects", "cyber-arena");

      const resolved = resolveWorktreeCreationLocation({
        worktreeLocationMode: null,
        worktreesDirectory: "",
        defaultDir,
        projectRoot,
        path,
        home: NodeOS.homedir(),
      });

      assert.deepStrictEqual(resolved, {
        parentDir: path.join(path.dirname(projectRoot), ...PROJECT_SIBLING_WORKTREES_DIR),
        includeRepoSubdir: true,
        mode: "project-sibling",
      });

      const managed = managedProjectWorktreesDirectories([projectRoot], path);
      assert.isTrue(
        managed.includes(path.join(path.dirname(projectRoot), ...PROJECT_SIBLING_WORKTREES_DIR)),
      );
      assert.isTrue(
        managed.includes(
          path.join(path.dirname(projectRoot), LEGACY_PROJECT_SIBLING_WORKTREES_DIRNAME),
        ),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("supports project-inside, prismux-home, and custom fixed folder modes", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const defaultDir = path.resolve(NodeOS.homedir(), ".prismux", "worktrees");
      const projectRoot = path.resolve(NodeOS.tmpdir(), "fish-projects", "cyber-arena");
      const customDir = path.resolve(NodeOS.tmpdir(), "fixed-worktrees");

      assert.deepStrictEqual(
        resolveWorktreeCreationLocation({
          worktreeLocationMode: "project-inside",
          worktreesDirectory: "",
          defaultDir,
          projectRoot,
          path,
          home: NodeOS.homedir(),
        }),
        {
          parentDir: path.join(projectRoot, ".prismux", "worktrees"),
          includeRepoSubdir: false,
          mode: "project-inside",
        },
      );

      assert.deepStrictEqual(
        resolveWorktreeCreationLocation({
          worktreeLocationMode: "prismux-home",
          worktreesDirectory: "",
          defaultDir,
          projectRoot,
          path,
          home: NodeOS.homedir(),
        }),
        {
          parentDir: defaultDir,
          includeRepoSubdir: true,
          mode: "prismux-home",
        },
      );

      // Legacy config with only worktreesDirectory set automatically resolves as custom fixed folder.
      assert.deepStrictEqual(
        resolveWorktreeCreationLocation({
          worktreeLocationMode: null,
          worktreesDirectory: customDir,
          defaultDir,
          projectRoot,
          path,
          home: NodeOS.homedir(),
        }),
        {
          parentDir: customDir,
          includeRepoSubdir: true,
          mode: "custom",
        },
      );

      assert.isNull(
        resolveWorktreeCreationLocation({
          worktreeLocationMode: "custom",
          worktreesDirectory: "relative/folder",
          defaultDir,
          projectRoot,
          path,
          home: NodeOS.homedir(),
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("idempotently adds /.prismux/worktrees/ to .git/info/exclude", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tmp = yield* fs.makeTempDirectoryScoped({ prefix: "pmx-wt-exclude-" });
      yield* ensureInsideWorktreeGitExclude(tmp, fs, path);
      yield* ensureInsideWorktreeGitExclude(tmp, fs, path);
      const content = yield* fs.readFileString(path.join(tmp, "info", "exclude"));
      const matches = content.match(/\/\.prismux\/worktrees\//g) ?? [];
      assert.strictEqual(matches.length, 1);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
