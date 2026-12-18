// @effect-diagnostics nodeBuiltinImport:off globalDate:off
import {
  resolveEffectiveArtifactLocationMode,
  type ArtifactLocationMode,
} from "@prismux/core-contracts/settings";
import { expandHomePath } from "@prismux/provider-core/server/pathExpansion";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { isFilesystemRoot, PROJECT_SIBLING_PRISMUX_DIRNAME } from "./worktreesDirectory.ts";

export const PROJECT_SIBLING_ARTIFACTS_DIR = [
  PROJECT_SIBLING_PRISMUX_DIRNAME,
  "artifacts",
] as const;
export const PROJECT_INSIDE_ARTIFACTS_DIR = [".prismux", "artifacts"] as const;
export const SESSION_MEDIA_ARTIFACT_SUBDIRS = [
  "recordings",
  "screenshots",
  "device-files",
] as const;
const PROJECT_INSIDE_ARTIFACTS_GIT_EXCLUDE_RULE = "/.prismux/artifacts/";

export interface ArtifactCreationLocation {
  readonly rootDir: string;
  readonly threadDir: string;
  readonly plansDir: string;
  readonly walkthroughsDir: string;
  readonly recordingsDir: string;
  readonly screenshotsDir: string;
  readonly deviceFilesDir: string;
  readonly manifestPath: string;
  readonly mode: ArtifactLocationMode;
}

export interface PersistedArtifactManifestItem {
  readonly id: string;
  readonly kind: "plan" | "walkthrough";
  readonly title: string;
  readonly summary: string;
  readonly filePath: string;
  readonly updatedAt: string;
  readonly turnId?: string | null | undefined;
}

export interface PersistedThreadArtifactsManifest {
  readonly version: 1;
  readonly threadId: string;
  readonly projectRoot: string | null;
  readonly repoName: string;
  readonly updatedAt: string;
  readonly items: ReadonlyArray<PersistedArtifactManifestItem>;
}

function sanitizePathSegment(value: string, fallback: string): string {
  const cleaned = value
    .trim()
    .replaceAll(/[<>:"/\\|?*\u0000-\u001f]/g, "-")
    .replaceAll(/\.+$/g, "")
    .replaceAll(/\s+/g, "-")
    .slice(0, 80);
  if (!cleaned || cleaned === "." || cleaned === "..") {
    return fallback;
  }
  return cleaned;
}

export function resolveArtifactsDirectory(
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

export function resolveProjectSiblingArtifactsRoot(
  projectRoot: string,
  path: Path.Path,
): string | null {
  const resolved = path.resolve(projectRoot);
  const parent = path.dirname(resolved);
  if (parent === resolved) return null;
  return path.join(parent, ...PROJECT_SIBLING_ARTIFACTS_DIR);
}

export function resolveProjectInsideArtifactsRoot(
  projectRoot: string,
  path: Path.Path,
): string | null {
  const resolved = path.resolve(projectRoot);
  if (isFilesystemRoot(resolved, path)) return null;
  return path.join(resolved, ...PROJECT_INSIDE_ARTIFACTS_DIR);
}

/**
 * Resolves the workspace-aligned directory for Plan & Walkthrough documents.
 * Defaults to `<projectParent>/.prismux/artifacts/<repoName>/<threadId>/` so normal projects
 * keep plans & walkthroughs on the same drive as the repo without polluting Git or C:.
 */
export function resolveWorkspaceArtifactLocation(input: {
  readonly artifactLocationMode?: ArtifactLocationMode | null | undefined;
  readonly artifactsDirectory: string;
  readonly defaultDir: string;
  readonly projectRoot?: string | null | undefined;
  readonly threadId: string;
  readonly path: Path.Path;
  readonly home: string;
}): ArtifactCreationLocation {
  const mode = resolveEffectiveArtifactLocationMode({
    artifactLocationMode: input.artifactLocationMode,
    artifactsDirectory: input.artifactsDirectory,
  });
  const safeThread = sanitizePathSegment(input.threadId, "thread");
  const normalizedProjectRoot =
    input.projectRoot && input.projectRoot.trim().length > 0
      ? input.path.resolve(input.projectRoot.trim())
      : null;
  const repoName = normalizedProjectRoot
    ? sanitizePathSegment(input.path.basename(normalizedProjectRoot), "workspace")
    : "unassigned";

  const makeResult = (
    rootDir: string,
    includeRepoSubdir: boolean,
    resolvedMode: ArtifactLocationMode,
  ): ArtifactCreationLocation => {
    const threadDir = includeRepoSubdir
      ? input.path.join(rootDir, repoName, safeThread)
      : input.path.join(rootDir, safeThread);
    return {
      rootDir,
      threadDir,
      plansDir: input.path.join(threadDir, "plans"),
      walkthroughsDir: input.path.join(threadDir, "walkthroughs"),
      recordingsDir: input.path.join(threadDir, "recordings"),
      screenshotsDir: input.path.join(threadDir, "screenshots"),
      deviceFilesDir: input.path.join(threadDir, "device-files"),
      manifestPath: input.path.join(threadDir, "manifest.json"),
      mode: resolvedMode,
    };
  };

  if (mode === "custom") {
    const trimmed = input.artifactsDirectory.trim();
    if (trimmed !== "") {
      const customRoot = resolveArtifactsDirectory(
        trimmed,
        input.defaultDir,
        input.path,
        input.home,
      );
      if (customRoot !== null) {
        return makeResult(customRoot, true, "custom");
      }
    }
    const fallbackSibling = normalizedProjectRoot
      ? resolveProjectSiblingArtifactsRoot(normalizedProjectRoot, input.path)
      : null;
    return fallbackSibling !== null
      ? makeResult(fallbackSibling, true, "project-sibling")
      : makeResult(input.defaultDir, true, "prismux-home");
  }

  if (mode === "prismux-home") {
    return makeResult(input.defaultDir, true, "prismux-home");
  }

  if (mode === "project-inside") {
    const insideRoot = normalizedProjectRoot
      ? resolveProjectInsideArtifactsRoot(normalizedProjectRoot, input.path)
      : null;
    if (insideRoot !== null) {
      return makeResult(insideRoot, false, "project-inside");
    }
    return makeResult(input.defaultDir, true, "prismux-home");
  }

  const siblingRoot = normalizedProjectRoot
    ? resolveProjectSiblingArtifactsRoot(normalizedProjectRoot, input.path)
    : null;
  if (siblingRoot !== null) {
    return makeResult(siblingRoot, true, "project-sibling");
  }
  return makeResult(input.defaultDir, true, "prismux-home");
}

export const ensureInsideArtifactsGitExclude = Effect.fn(
  "workspaceArtifactsDirectory.ensureInsideArtifactsGitExclude",
)(function* (gitCommonDir: string, fileSystem: FileSystem.FileSystem, path: Path.Path) {
  const infoDir = path.join(gitCommonDir, "info");
  const excludePath = path.join(infoDir, "exclude");
  const existing = yield* fileSystem
    .readFileString(excludePath)
    .pipe(Effect.orElseSucceed(() => ""));
  const lines = existing.split(/\r?\n/).map((line) => line.trim());
  if (
    lines.includes(PROJECT_INSIDE_ARTIFACTS_GIT_EXCLUDE_RULE) ||
    lines.includes(".prismux/artifacts/") ||
    lines.includes(".prismux/artifacts")
  ) {
    return;
  }
  yield* fileSystem.makeDirectory(infoDir, { recursive: true }).pipe(Effect.ignore);
  const prefix = existing.length === 0 || existing.endsWith("\n") ? existing : `${existing}\n`;
  yield* fileSystem
    .writeFileString(
      excludePath,
      `${prefix}# Prismux managed plan & walkthrough artifacts\n${PROJECT_INSIDE_ARTIFACTS_GIT_EXCLUDE_RULE}\n`,
    )
    .pipe(Effect.ignore);
});

export function managedProjectArtifactsDirectories(
  projectRoots: ReadonlyArray<string>,
  path: Path.Path,
): ReadonlyArray<string> {
  const directories = new Set<string>();
  for (const projectRoot of projectRoots) {
    const sibling = resolveProjectSiblingArtifactsRoot(projectRoot, path);
    if (sibling !== null) directories.add(sibling);
    const inside = resolveProjectInsideArtifactsRoot(projectRoot, path);
    if (inside !== null) directories.add(inside);
  }
  return [...directories];
}

function resolveGitCommonDirSync(projectRoot: string): string | null {
  try {
    const dotGit = NodePath.join(projectRoot, ".git");
    const st = NodeFS.lstatSync(dotGit);
    if (st.isDirectory()) return dotGit;
    if (st.isFile()) {
      const content = NodeFS.readFileSync(dotGit, "utf8");
      const match = /^gitdir:\s*(.+)$/im.exec(content);
      if (match?.[1]) {
        const gitDir = NodePath.resolve(projectRoot, match[1].trim());
        const commonFile = NodePath.join(gitDir, "commondir");
        if (NodeFS.existsSync(commonFile)) {
          return NodePath.resolve(gitDir, NodeFS.readFileSync(commonFile, "utf8").trim());
        }
        return gitDir;
      }
    }
  } catch {
    // Non-git project
  }
  return null;
}

export function ensureInsideArtifactsGitExcludeSync(projectRoot: string): void {
  const gitCommonDir = resolveGitCommonDirSync(projectRoot);
  if (!gitCommonDir) return;
  try {
    const infoDir = NodePath.join(gitCommonDir, "info");
    const excludePath = NodePath.join(infoDir, "exclude");
    const existing = NodeFS.existsSync(excludePath) ? NodeFS.readFileSync(excludePath, "utf8") : "";
    const lines = existing.split(/\r?\n/).map((line) => line.trim());
    if (
      lines.includes(PROJECT_INSIDE_ARTIFACTS_GIT_EXCLUDE_RULE) ||
      lines.includes(".prismux/artifacts/") ||
      lines.includes(".prismux/artifacts")
    ) {
      return;
    }
    NodeFS.mkdirSync(infoDir, { recursive: true });
    const prefix = existing.length === 0 || existing.endsWith("\n") ? existing : `${existing}\n`;
    NodeFS.writeFileSync(
      excludePath,
      `${prefix}# Prismux managed plan & walkthrough artifacts\n${PROJECT_INSIDE_ARTIFACTS_GIT_EXCLUDE_RULE}\n`,
      "utf8",
    );
  } catch {
    // Best-effort git exclude
  }
}

export function extractMarkdownHeadingAndSummary(
  markdown: string,
  fallbackTitle: string,
): { readonly title: string; readonly summary: string } {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  let title = fallbackTitle;
  let foundHeading = false;
  let inCodeFence = false;
  const summaryLines: string[] = [];
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.startsWith("```")) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence || !line) continue;
    const h1 = /^#\s+(.+)$/.exec(line);
    if (h1?.[1] && !foundHeading) {
      title = h1[1].trim();
      foundHeading = true;
      continue;
    }
    if (/^#{2,6}\s+/.test(line) || /^[-*_]{3,}$/.test(line) || line.startsWith("|")) {
      continue;
    }
    const plain = line
      .replace(/^>\s*/, "")
      .replace(/^[-*+]\s+/, "")
      .replace(/^\d+\.\s+/, "")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/[*_`~]/g, "")
      .trim();
    if (plain.length > 0) {
      summaryLines.push(plain);
      if (summaryLines.join(" ").length >= 160 || summaryLines.length >= 2) break;
    }
  }
  const joined = summaryLines.join(" ").trim();
  return {
    title,
    summary: joined.length > 180 ? `${joined.slice(0, 177).trimEnd()}…` : joined || title,
  };
}

/**
 * Persists a generated Plan or Walkthrough markdown file to the configured workspace-aligned
 * artifact directory and updates the thread's `manifest.json`.
 */
export async function persistWorkspaceArtifactDocument(input: {
  readonly kind: "plan" | "walkthrough";
  readonly id: string;
  readonly markdown: string;
  readonly threadId: string;
  readonly projectRoot?: string | null | undefined;
  readonly turnId?: string | null | undefined;
  readonly artifactLocationMode?: ArtifactLocationMode | null | undefined;
  readonly artifactsDirectory: string;
  readonly defaultDir?: string | undefined;
  readonly home?: string | undefined;
}): Promise<{ readonly filePath: string; readonly location: ArtifactCreationLocation }> {
  const pathAdapter = NodePath as unknown as Path.Path;
  const home = input.home ?? NodeOS.homedir();
  const location = resolveWorkspaceArtifactLocation({
    artifactLocationMode: input.artifactLocationMode,
    artifactsDirectory: input.artifactsDirectory,
    defaultDir: input.defaultDir ?? NodePath.join(home, ".prismux", "artifacts"),
    projectRoot: input.projectRoot,
    threadId: input.threadId,
    path: pathAdapter,
    home,
  });
  if (location.mode === "project-inside" && input.projectRoot) {
    ensureInsideArtifactsGitExcludeSync(NodePath.resolve(input.projectRoot));
  }
  const targetDir = input.kind === "plan" ? location.plansDir : location.walkthroughsDir;
  await NodeFSP.mkdir(targetDir, { recursive: true });
  const safeId = sanitizePathSegment(input.id, input.kind);
  const fileName =
    input.kind === "plan" ? `${safeId}.implementation_plan.md` : `${safeId}.walkthrough.md`;
  const filePath = NodePath.join(targetDir, fileName);
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  await NodeFSP.writeFile(
    tmpPath,
    input.markdown.endsWith("\n") ? input.markdown : `${input.markdown}\n`,
    "utf8",
  );
  await NodeFSP.rename(tmpPath, filePath);

  const fallbackTitle = input.kind === "plan" ? "实施计划" : "变更回顾";
  const { title, summary } = extractMarkdownHeadingAndSummary(input.markdown, fallbackTitle);
  const nowIso = new Date().toISOString();

  let existingItems: ReadonlyArray<PersistedArtifactManifestItem> = [];
  try {
    const raw = await NodeFSP.readFile(location.manifestPath, "utf8");
    const parsed = JSON.parse(raw) as Partial<PersistedThreadArtifactsManifest>;
    if (Array.isArray(parsed.items)) {
      existingItems = parsed.items;
    }
  } catch {
    // Manifest doesn't exist yet
  }

  const nextItem: PersistedArtifactManifestItem = {
    id: input.id,
    kind: input.kind,
    title,
    summary,
    filePath,
    updatedAt: nowIso,
    ...(input.turnId !== undefined ? { turnId: input.turnId } : {}),
  };
  const nextManifest: PersistedThreadArtifactsManifest = {
    version: 1,
    threadId: input.threadId,
    projectRoot: input.projectRoot ? NodePath.resolve(input.projectRoot) : null,
    repoName: input.projectRoot
      ? NodePath.basename(NodePath.resolve(input.projectRoot))
      : "unassigned",
    updatedAt: nowIso,
    items: [
      ...existingItems.filter((item) => !(item.kind === input.kind && item.id === input.id)),
      nextItem,
    ],
  };
  const manifestTmp = `${location.manifestPath}.tmp-${process.pid}-${Date.now()}`;
  await NodeFSP.writeFile(manifestTmp, `${JSON.stringify(nextManifest, null, 2)}\n`, "utf8");
  await NodeFSP.rename(manifestTmp, location.manifestPath);

  return { filePath, location };
}

/**
 * Synchronous convenience resolver for callers (such as RunExecutionService) that need the
 * thread's managed `.prismux/artifacts/...` root without direct `node:os`/`node:path` imports.
 */
export function resolveManagedArtifactThreadDirSync(input: {
  readonly artifactLocationMode?: ArtifactLocationMode | null | undefined;
  readonly artifactsDirectory: string;
  readonly projectRoot?: string | null | undefined;
  readonly threadId: string;
  readonly defaultDir?: string | undefined;
}): string {
  const location = resolveWorkspaceArtifactLocation({
    artifactLocationMode: input.artifactLocationMode,
    artifactsDirectory: input.artifactsDirectory,
    defaultDir: input.defaultDir ?? NodePath.join(NodeOS.homedir(), ".prismux", "artifacts"),
    projectRoot: input.projectRoot,
    threadId: input.threadId,
    path: NodePath as unknown as Path.Path,
    home: NodeOS.homedir(),
  });
  return location.threadDir;
}

/**
 * Safely moves a file across drives/filesystems (falling back to atomic copy+rename+unlink on `EXDEV`).
 */
export async function moveFileAcrossDevices(srcPath: string, destPath: string): Promise<void> {
  await NodeFSP.mkdir(NodePath.dirname(destPath), { recursive: true });
  try {
    await NodeFSP.rename(srcPath, destPath);
    return;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code !== "EXDEV") {
      throw error;
    }
  }
  const tmpDest = `${destPath}.tmp-${process.pid}-${Date.now()}`;
  try {
    await NodeFSP.copyFile(srcPath, tmpDest);
    await NodeFSP.rename(tmpDest, destPath);
  } catch (error) {
    await NodeFSP.rm(tmpDest, { force: true }).catch(() => undefined);
    throw error;
  }
  await NodeFSP.rm(srcPath, { force: true }).catch(() => undefined);
}

export function sanitizeArtifactFileBasename(rawName: string, fallback: string): string {
  const base = NodePath.posix.basename(rawName.replaceAll("\\", "/")).trim();
  const cleaned = base
    .replaceAll(/[<>:"/\\|?*\u0000-\u001f]/g, "-")
    .replaceAll(/^\.+$/g, "")
    .slice(0, 120);
  if (!cleaned || cleaned === "." || cleaned === "..") {
    return fallback;
  }
  return cleaned;
}

/**
 * Ensures `<threadDir>/recordings` exists and returns a unique recording file path.
 */
export async function prepareThreadRecordingOutputPath(
  location: ArtifactCreationLocation,
  prefix: string,
  extension = "mp4",
): Promise<string> {
  await NodeFSP.mkdir(location.recordingsDir, { recursive: true });
  const safePrefix = sanitizePathSegment(prefix, "recording");
  const safeExt = extension.replace(/^\.+/, "").toLowerCase() || "mp4";
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  return NodePath.join(location.recordingsDir, `${safePrefix}-${stamp}.${safeExt}`);
}

/**
 * Ensures `<threadDir>/device-files` exists and returns a non-clobbering local destination path.
 */
export async function prepareThreadDevicePullPath(
  location: ArtifactCreationLocation,
  devicePath: string,
): Promise<string> {
  await NodeFSP.mkdir(location.deviceFilesDir, { recursive: true });
  const baseName = sanitizeArtifactFileBasename(devicePath, "pulled-file");
  const candidate = NodePath.join(location.deviceFilesDir, baseName);
  if (!NodeFS.existsSync(candidate)) {
    return candidate;
  }
  const ext = NodePath.extname(baseName);
  const stem = ext.length > 0 ? baseName.slice(0, -ext.length) : baseName;
  const stamp = Date.now().toString(36);
  return NodePath.join(location.deviceFilesDir, `${stem}-${stamp}${ext}`);
}
