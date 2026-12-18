import {
  resolveEffectiveWorktreeLocationMode,
  type WorktreeLocationMode,
} from "@prismux/core-contracts/settings";
import * as HostProcess from "@prismux/core-shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { expandHomePath } from "@prismux/provider-core/server/pathExpansion";

import * as ServerConfig from "./config.ts";
import * as ServerSettings from "./serverSettings.ts";

export const PROJECT_SIBLING_PRISMUX_DIRNAME = ".prismux";
export const PROJECT_SIBLING_WORKTREES_DIR = [
  PROJECT_SIBLING_PRISMUX_DIRNAME,
  "worktrees",
] as const;
/** Legacy sibling folder kept for backward-compatible discovery & cleanup of existing worktrees. */
export const LEGACY_PROJECT_SIBLING_WORKTREES_DIRNAME = ".prismux-worktrees";
export const PROJECT_SIBLING_WORKTREES_DIRNAME = LEGACY_PROJECT_SIBLING_WORKTREES_DIRNAME;
export const PROJECT_INSIDE_WORKTREES_DIR = [".prismux", "worktrees"] as const;
const PROJECT_INSIDE_GIT_EXCLUDE_RULE = "/.prismux/worktrees/";

/** Null for filesystem roots or settings not absolute on this host, including synced foreign-platform paths. */
export function resolveWorktreesDirectory(
  setting: string,
  defaultDir: string,
  path: Path.Path,
  home: string,
): string | null {
  if (setting === "") return defaultDir;
  const expanded = expandHomePath(setting, home);
  if (!path.isAbsolute(expanded)) return null;
  const resolved = path.resolve(expanded);
  return isFilesystemRoot(resolved, path) ? null : resolved;
}

/** Callers re-check after resolving symlinks: a link can point at a root. */
export function isFilesystemRoot(directory: string, path: Path.Path): boolean {
  return path.dirname(directory) === directory;
}

export function resolveProjectSiblingWorktreesRoot(
  projectRoot: string,
  path: Path.Path,
): string | null {
  const resolved = path.resolve(projectRoot);
  const parent = path.dirname(resolved);
  if (parent === resolved) return null;
  return path.join(parent, ...PROJECT_SIBLING_WORKTREES_DIR);
}

export function resolveLegacyProjectSiblingWorktreesRoot(
  projectRoot: string,
  path: Path.Path,
): string | null {
  const resolved = path.resolve(projectRoot);
  const parent = path.dirname(resolved);
  if (parent === resolved) return null;
  return path.join(parent, LEGACY_PROJECT_SIBLING_WORKTREES_DIRNAME);
}

export function resolveProjectInsideWorktreesRoot(
  projectRoot: string,
  path: Path.Path,
): string | null {
  const resolved = path.resolve(projectRoot);
  if (isFilesystemRoot(resolved, path)) return null;
  return path.join(resolved, ...PROJECT_INSIDE_WORKTREES_DIR);
}

export interface WorktreeCreationLocation {
  readonly parentDir: string;
  readonly includeRepoSubdir: boolean;
  readonly mode: WorktreeLocationMode;
}

export function resolveWorktreeCreationLocation(input: {
  readonly worktreeLocationMode?: WorktreeLocationMode | null | undefined;
  readonly worktreesDirectory: string;
  readonly defaultDir: string;
  readonly projectRoot?: string | null | undefined;
  readonly path: Path.Path;
  readonly home: string;
}): WorktreeCreationLocation | null {
  const mode = resolveEffectiveWorktreeLocationMode({
    worktreeLocationMode: input.worktreeLocationMode,
    worktreesDirectory: input.worktreesDirectory,
  });
  if (mode === "custom") {
    const trimmed = input.worktreesDirectory.trim();
    if (trimmed !== "") {
      const customRoot = resolveWorktreesDirectory(
        trimmed,
        input.defaultDir,
        input.path,
        input.home,
      );
      if (customRoot === null) return null;
      return { parentDir: customRoot, includeRepoSubdir: true, mode };
    }
    const fallbackSibling = input.projectRoot
      ? resolveProjectSiblingWorktreesRoot(input.projectRoot, input.path)
      : null;
    return {
      parentDir: fallbackSibling ?? input.defaultDir,
      includeRepoSubdir: true,
      mode: "project-sibling",
    };
  }
  if (mode === "prismux-home") {
    return { parentDir: input.defaultDir, includeRepoSubdir: true, mode };
  }
  if (mode === "project-inside") {
    const insideRoot = input.projectRoot
      ? resolveProjectInsideWorktreesRoot(input.projectRoot, input.path)
      : null;
    if (insideRoot !== null) {
      return { parentDir: insideRoot, includeRepoSubdir: false, mode };
    }
    return { parentDir: input.defaultDir, includeRepoSubdir: true, mode: "prismux-home" };
  }
  const siblingRoot = input.projectRoot
    ? resolveProjectSiblingWorktreesRoot(input.projectRoot, input.path)
    : null;
  return {
    parentDir: siblingRoot ?? input.defaultDir,
    includeRepoSubdir: true,
    mode: siblingRoot !== null ? "project-sibling" : "prismux-home",
  };
}

export const ensureInsideWorktreeGitExclude = Effect.fn(
  "worktreesDirectory.ensureInsideWorktreeGitExclude",
)(function* (gitCommonDir: string, fileSystem: FileSystem.FileSystem, path: Path.Path) {
  const infoDir = path.join(gitCommonDir, "info");
  const excludePath = path.join(infoDir, "exclude");
  const existing = yield* fileSystem
    .readFileString(excludePath)
    .pipe(Effect.orElseSucceed(() => ""));
  const lines = existing.split(/\r?\n/).map((line) => line.trim());
  if (
    lines.includes(PROJECT_INSIDE_GIT_EXCLUDE_RULE) ||
    lines.includes(".prismux/worktrees/") ||
    lines.includes(".prismux/worktrees")
  ) {
    return;
  }
  yield* fileSystem.makeDirectory(infoDir, { recursive: true }).pipe(Effect.ignore);
  const prefix = existing.length === 0 || existing.endsWith("\n") ? existing : `${existing}\n`;
  yield* fileSystem
    .writeFileString(
      excludePath,
      `${prefix}# Prismux managed worktrees\n${PROJECT_INSIDE_GIT_EXCLUDE_RULE}\n`,
    )
    .pipe(Effect.ignore);
});

export function managedProjectWorktreesDirectories(
  projectRoots: ReadonlyArray<string>,
  path: Path.Path,
): ReadonlyArray<string> {
  const directories = new Set<string>();
  for (const projectRoot of projectRoots) {
    const sibling = resolveProjectSiblingWorktreesRoot(projectRoot, path);
    if (sibling !== null) directories.add(sibling);
    const legacySibling = resolveLegacyProjectSiblingWorktreesRoot(projectRoot, path);
    if (legacySibling !== null) directories.add(legacySibling);
    const inside = resolveProjectInsideWorktreesRoot(projectRoot, path);
    if (inside !== null) directories.add(inside);
  }
  return [...directories];
}

export function managedWorktreesDirectories(
  settings: {
    readonly worktreesDirectory: string;
    readonly previousWorktreesDirectories: ReadonlyArray<string>;
  },
  defaultDir: string,
  path: Path.Path,
  home: string,
  projectRoots?: ReadonlyArray<string>,
): ReadonlyArray<string> {
  const directories = new Set([defaultDir]);
  for (const setting of [settings.worktreesDirectory, ...settings.previousWorktreesDirectories]) {
    const directory = resolveWorktreesDirectory(setting, defaultDir, path, home);
    if (directory !== null) directories.add(directory);
  }
  if (projectRoots !== undefined) {
    for (const directory of managedProjectWorktreesDirectories(projectRoots, path)) {
      directories.add(directory);
    }
  }
  return [...directories];
}

function isProjectScopedManagedWorktreePath(candidate: string, path: Path.Path): boolean {
  const worktreeName = path.basename(candidate);
  if (!worktreeName || worktreeName === "." || worktreeName === "..") return false;
  const parent = path.dirname(candidate);
  if (parent === candidate) return false;
  const grandParent = path.dirname(parent);
  if (grandParent === parent) return false;

  // Scheme A1 (default): <projectParent>/.prismux/worktrees/<repoName>/<worktreeName>
  const greatGrandParent = path.dirname(grandParent);
  if (
    greatGrandParent !== grandParent &&
    path.basename(grandParent) === PROJECT_SIBLING_WORKTREES_DIR[1] &&
    path.basename(greatGrandParent) === PROJECT_SIBLING_WORKTREES_DIR[0]
  ) {
    const projectParent = path.dirname(greatGrandParent);
    return projectParent !== greatGrandParent && !isFilesystemRoot(greatGrandParent, path);
  }
  // Scheme A2 (legacy): <projectParent>/.prismux-worktrees/<repoName>/<worktreeName>
  if (path.basename(grandParent) === LEGACY_PROJECT_SIBLING_WORKTREES_DIRNAME) {
    return !isFilesystemRoot(grandParent, path);
  }
  // Scheme B: <projectRoot>/.prismux/worktrees/<worktreeName>
  if (
    path.basename(parent) === PROJECT_INSIDE_WORKTREES_DIR[1] &&
    path.basename(grandParent) === PROJECT_INSIDE_WORKTREES_DIR[0]
  ) {
    const projectRoot = path.dirname(grandParent);
    return projectRoot !== grandParent && !isFilesystemRoot(projectRoot, path);
  }
  return false;
}

// Client paths/branches are untrusted; recreate only real paths matching managed-folder/repo/branch.
export const makeIsManagedWorktreePath = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const serverConfig = yield* ServerConfig.ServerConfig;
  const serverSettings = yield* ServerSettings.ServerSettingsService;

  // Match Git's symlink-following location: nearest real ancestor plus missing path components.
  const realLocation = (target: string): Effect.Effect<string> =>
    fileSystem.realPath(target).pipe(
      Effect.catch(() => {
        const parent = path.dirname(target);
        return parent === target
          ? Effect.succeed(target)
          : Effect.map(realLocation(parent), (real) => path.join(real, path.basename(target)));
      }),
    );

  return Effect.fn("worktreesDirectory.isManagedWorktreePath")(function* (worktreePath: string) {
    // git resolves a relative path against the project, not the server cwd.
    if (!path.isAbsolute(worktreePath)) return false;
    // Require normalized paths; Git and realPath disagree on .. after symlink traversal.
    if (path.resolve(worktreePath) !== worktreePath) return false;
    const candidate = yield* realLocation(worktreePath);
    if (isProjectScopedManagedWorktreePath(candidate, path)) return true;
    const settings = yield* serverSettings.getSettings.pipe(
      Effect.orElseSucceed(() => ({
        worktreesDirectory: "",
        previousWorktreesDirectories: [],
      })),
    );
    const roots = yield* Effect.forEach(
      managedWorktreesDirectories(
        settings,
        serverConfig.worktreesDir,
        path,
        yield* HostProcess.HomeDirectory,
      ),
      realLocation,
    );
    return roots.some((root) => {
      if (isFilesystemRoot(root, path)) return false;
      const relative = path.relative(root, candidate);
      const segments = relative.split(path.sep);
      return (
        !path.isAbsolute(relative) &&
        segments.length === 2 &&
        segments.every((segment) => segment !== "" && segment !== "..")
      );
    });
  });
});
