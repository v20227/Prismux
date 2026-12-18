import * as NodeOS from "node:os";

import { assert, describe, it } from "@effect/vitest";
import { NodeServices } from "@effect/platform-node";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import {
  ensureInsideArtifactsGitExclude,
  moveFileAcrossDevices,
  persistWorkspaceArtifactDocument,
  prepareThreadDevicePullPath,
  prepareThreadRecordingOutputPath,
  PROJECT_SIBLING_ARTIFACTS_DIR,
  resolveWorkspaceArtifactLocation,
} from "./workspaceArtifactsDirectory.ts";

describe("workspaceArtifactsDirectory", () => {
  it.effect("defaults to <projectParent>/.prismux/artifacts/<repo>/<threadId>", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const defaultDir = path.resolve(NodeOS.homedir(), ".prismux", "artifacts");
      const projectRoot = path.resolve(NodeOS.tmpdir(), "fish-projects", "prismux-demo");

      const loc = resolveWorkspaceArtifactLocation({
        artifactLocationMode: null,
        artifactsDirectory: "",
        defaultDir,
        projectRoot,
        threadId: "thread-01",
        path,
        home: NodeOS.homedir(),
      });

      assert.strictEqual(loc.mode, "project-sibling");
      assert.strictEqual(
        loc.rootDir,
        path.join(path.dirname(projectRoot), ...PROJECT_SIBLING_ARTIFACTS_DIR),
      );
      assert.strictEqual(
        loc.plansDir,
        path.join(
          path.dirname(projectRoot),
          ...PROJECT_SIBLING_ARTIFACTS_DIR,
          "prismux-demo",
          "thread-01",
          "plans",
        ),
      );
      assert.strictEqual(loc.recordingsDir, path.join(loc.threadDir, "recordings"));
      assert.strictEqual(loc.screenshotsDir, path.join(loc.threadDir, "screenshots"));
      assert.strictEqual(loc.deviceFilesDir, path.join(loc.threadDir, "device-files"));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("prepares managed recording/device-file paths and moves files safely", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tmp = yield* fs.makeTempDirectoryScoped({ prefix: "pmx-media-artifacts-" });
      const projectRoot = path.join(tmp, "apps", "sample-app");
      yield* fs.makeDirectory(projectRoot, { recursive: true });

      const loc = resolveWorkspaceArtifactLocation({
        artifactLocationMode: "project-sibling",
        artifactsDirectory: "",
        defaultDir: path.join(tmp, "home-artifacts"),
        projectRoot,
        threadId: "thread-media",
        path,
        home: tmp,
      });

      const recPath = yield* Effect.promise(() =>
        prepareThreadRecordingOutputPath(loc, "device-emulator-5554", "mp4"),
      );
      assert.strictEqual(path.dirname(recPath), loc.recordingsDir);
      assert.isTrue(recPath.endsWith(".mp4"));
      assert.isTrue(yield* fs.exists(loc.recordingsDir));

      const pullPath1 = yield* Effect.promise(() =>
        prepareThreadDevicePullPath(loc, "/data/data/com.demo/files/trace.json"),
      );
      assert.strictEqual(pullPath1, path.join(loc.deviceFilesDir, "trace.json"));
      yield* fs.writeFileString(pullPath1, "{}");
      const pullPath2 = yield* Effect.promise(() =>
        prepareThreadDevicePullPath(loc, "/data/data/com.demo/files/trace.json"),
      );
      assert.notStrictEqual(pullPath2, pullPath1);
      assert.isTrue(pullPath2.endsWith(".json"));

      const src = path.join(tmp, "staged.mp4");
      const dst = path.join(loc.recordingsDir, "moved.mp4");
      yield* fs.writeFileString(src, "mp4-bytes");
      yield* Effect.promise(() => moveFileAcrossDevices(src, dst));
      assert.strictEqual(yield* fs.readFileString(dst), "mp4-bytes");
      assert.isFalse(yield* fs.exists(src));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("persists plan and walkthrough files with manifest and git exclude", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tmp = yield* fs.makeTempDirectoryScoped({ prefix: "pmx-artifacts-" });
      const repoDir = path.join(tmp, "demo-repo");
      yield* fs.makeDirectory(path.join(repoDir, ".git"), { recursive: true });

      const planResult = yield* Effect.promise(() =>
        persistWorkspaceArtifactDocument({
          kind: "plan",
          id: "plan-1",
          markdown:
            "# 实施计划：修复测试\n\n这里是计划的简短摘要，确保能准确提取。\n\n## 步骤\n1. 第一步",
          threadId: "thread-abc",
          projectRoot: repoDir,
          artifactLocationMode: "project-inside",
          artifactsDirectory: "",
          defaultDir: path.join(tmp, "home-artifacts"),
        }),
      );

      assert.strictEqual(planResult.location.mode, "project-inside");
      const saved = yield* fs.readFileString(planResult.filePath);
      assert.include(saved, "实施计划：修复测试");

      const manifestRaw = yield* fs.readFileString(planResult.location.manifestPath);
      assert.include(manifestRaw, "plan-1");
      assert.include(manifestRaw, "这里是计划的简短摘要");

      const exclude = yield* fs.readFileString(path.join(repoDir, ".git", "info", "exclude"));
      assert.include(exclude, "/.prismux/artifacts/");

      yield* ensureInsideArtifactsGitExclude(path.join(repoDir, ".git"), fs, path);
      const exclude2 = yield* fs.readFileString(path.join(repoDir, ".git", "info", "exclude"));
      assert.strictEqual((exclude2.match(/\/\.prismux\/artifacts\//g) ?? []).length, 1);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
