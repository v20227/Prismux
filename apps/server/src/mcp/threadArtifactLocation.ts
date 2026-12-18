// @effect-diagnostics nodeBuiltinImport:off
import type { ThreadId } from "@prismux/core-contracts";
import type { ArtifactLocationMode } from "@prismux/core-contracts/settings";
import * as HostProcess from "@prismux/core-shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as ServerConfig from "../config.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  ensureInsideArtifactsGitExcludeSync,
  resolveWorkspaceArtifactLocation,
  type ArtifactCreationLocation,
} from "../workspaceArtifactsDirectory.ts";

export interface ResolvedThreadArtifactLocationResult {
  readonly location: ArtifactCreationLocation;
  readonly projectRoot: string | null;
  readonly settingsAvailable: boolean;
}

/**
 * Resolves the active thread's `.prismux/artifacts` location using optional runtime services
 * (`ThreadManagementService`, `ProjectService`, `ServerSettingsService`, `ServerConfig`).
 * Automatically maintains `.git/info/exclude` when `project-inside` mode is active.
 */
export const resolveThreadManagedArtifactLocation = Effect.fn(
  "threadArtifactLocation.resolveThreadManagedArtifactLocation",
)(function* (threadId: ThreadId): Effect.fn.Return<ResolvedThreadArtifactLocationResult> {
  const configOpt = yield* Effect.serviceOption(ServerConfig.ServerConfig);
  const pathOpt = yield* Effect.serviceOption(Path.Path);
  const homeOpt = yield* Effect.serviceOption(HostProcess.HomeDirectory);
  const threadsOpt = yield* Effect.serviceOption(ThreadManagementService.ThreadManagementService);
  const projectsOpt = yield* Effect.serviceOption(ProjectService.ProjectService);
  const settingsOpt = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);

  const path = Option.isSome(pathOpt) ? pathOpt.value : (NodePath as unknown as Path.Path);
  const home = Option.isSome(homeOpt) ? homeOpt.value : NodeOS.homedir();
  const defaultDir = Option.isSome(configOpt)
    ? path.join(configOpt.value.baseDir, "artifacts")
    : path.join(home, ".prismux", "artifacts");

  let projectRoot: string | null = null;
  if (Option.isSome(threadsOpt) && typeof threadsOpt.value.getThreadShell === "function") {
    const shell = yield* threadsOpt.value
      .getThreadShell(threadId)
      .pipe(Effect.catchCause(() => Effect.succeed(null)));
    if (shell) {
      if (Option.isSome(projectsOpt) && typeof projectsOpt.value.getById === "function") {
        const project = yield* projectsOpt.value
          .getById(shell.projectId)
          .pipe(Effect.catchCause(() => Effect.succeedNone));
        if (Option.isSome(project) && project.value.workspaceRoot.trim().length > 0) {
          projectRoot = project.value.workspaceRoot;
        }
      }
      if (projectRoot === null && shell.worktreePath && shell.worktreePath.trim().length > 0) {
        projectRoot = shell.worktreePath;
      }
    }
  }

  let artifactLocationMode: ArtifactLocationMode | null | undefined = undefined;
  let artifactsDirectory = "";
  let settingsAvailable = false;
  if (Option.isSome(settingsOpt) && settingsOpt.value.getSettings !== undefined) {
    const serverSettings = yield* settingsOpt.value.getSettings.pipe(
      Effect.catchCause(() => Effect.succeed(null)),
    );
    if (serverSettings !== null) {
      settingsAvailable = true;
      artifactLocationMode = serverSettings.artifactLocationMode;
      artifactsDirectory = serverSettings.artifactsDirectory;
    }
  }

  const location = resolveWorkspaceArtifactLocation({
    artifactLocationMode,
    artifactsDirectory,
    defaultDir,
    projectRoot,
    threadId,
    path,
    home,
  });

  if (location.mode === "project-inside" && projectRoot !== null) {
    ensureInsideArtifactsGitExcludeSync(path.resolve(projectRoot));
  }

  return { location, projectRoot, settingsAvailable };
});
