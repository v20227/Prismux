import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";
import { OFFICIAL_PLUGIN_IDS, readRepoVersion, sha256File } from "./build-release-packages.ts";
import { formatPluginArchiveFilename } from "./pack-plugin.ts";
import {
  buildReleaseNotesTemplate,
  normalizeReleaseTag,
  type ReleaseNotesDesktopAsset,
  type ReleaseNotesPluginInfo,
  type ReleaseNotesSplitPart,
} from "./publish-gitee-release.ts";

export interface GitHubReleaseAssetSummary {
  readonly name: string;
  readonly size?: number;
  readonly digest?: string;
}

export interface RenderReleaseNotesOptions {
  readonly repoRoot?: string;
  readonly releaseDir: string;
  readonly versionOrTag?: string;
  readonly summaryLine?: string;
  readonly highlightsPath?: string;
  readonly highlightsMarkdown?: string;
  readonly githubAssets?: readonly GitHubReleaseAssetSummary[];
  readonly githubAssetsJsonPath?: string;
  readonly syncGithubAssets?: boolean;
  readonly outGithubPath?: string;
  readonly outGiteePath?: string;
}

export interface RenderReleaseNotesResult {
  readonly version: string;
  readonly tag: string;
  readonly githubNotesPath: string;
  readonly giteeNotesPath: string;
  readonly githubMarkdown: string;
  readonly giteeMarkdown: string;
}

interface OfficialCatalogPluginEntry {
  readonly id?: unknown;
  readonly platformSupport?: {
    readonly summaryZh?: unknown;
  };
}

function readOfficialCatalogPlatformMap(repoRoot: string): Map<string, string> {
  const map = new Map<string, string>();
  const catalogPath = NodePath.join(repoRoot, "plugins-official", "catalog", "official.json");
  if (!NodeFS.existsSync(catalogPath)) {
    return map;
  }
  try {
    const raw = JSON.parse(NodeFS.readFileSync(catalogPath, "utf8")) as {
      plugins?: OfficialCatalogPluginEntry[];
    };
    if (Array.isArray(raw.plugins)) {
      for (const entry of raw.plugins) {
        if (
          typeof entry.id === "string" &&
          typeof entry.platformSupport?.summaryZh === "string" &&
          entry.platformSupport.summaryZh.trim().length > 0
        ) {
          map.set(entry.id, entry.platformSupport.summaryZh.trim());
        }
      }
    }
  } catch {
    // Fall back to default built-in platform descriptions in template generator.
  }
  return map;
}

function parseSha256Digest(rawDigest: string | undefined): string | undefined {
  if (!rawDigest) return undefined;
  const match = /^(?:sha256:)?([0-9a-fA-F]{64})$/i.exec(rawDigest.trim());
  return match?.[1]?.toLowerCase();
}

export function extractCrossPlatformDesktopAssets(
  assets: readonly GitHubReleaseAssetSummary[],
  version: string,
): {
  macArm64?: ReleaseNotesDesktopAsset;
  macX64?: ReleaseNotesDesktopAsset;
  linuxAppImage?: ReleaseNotesDesktopAsset;
  linuxDeb?: ReleaseNotesDesktopAsset;
} {
  const toDesktopAsset = (asset: GitHubReleaseAssetSummary): ReleaseNotesDesktopAsset => {
    const sha256 = parseSha256Digest(asset.digest);
    return {
      filename: asset.name,
      ...(typeof asset.size === "number" && Number.isFinite(asset.size)
        ? { bytes: asset.size }
        : {}),
      ...(sha256 !== undefined ? { sha256 } : {}),
    };
  };

  const lowerVer = version.trim().toLowerCase();
  const findMatch = (
    predicate: (lowerName: string) => boolean,
  ): ReleaseNotesDesktopAsset | undefined => {
    const exact = assets.find((item) => {
      const lower = item.name.toLowerCase();
      return lower.includes(lowerVer) && predicate(lower);
    });
    const fallback = exact ?? assets.find((item) => predicate(item.name.toLowerCase()));
    return fallback ? toDesktopAsset(fallback) : undefined;
  };

  const macArm64 = findMatch(
    (name) => name.endsWith(".dmg") && (name.includes("arm64") || name.includes("aarch64")),
  );
  const macX64 = findMatch((name) => name.endsWith(".dmg") && name.includes("x64"));
  const linuxAppImage = findMatch((name) => name.endsWith(".appimage"));
  const linuxDeb = findMatch((name) => name.endsWith(".deb"));

  return {
    ...(macArm64 !== undefined ? { macArm64 } : {}),
    ...(macX64 !== undefined ? { macX64 } : {}),
    ...(linuxAppImage !== undefined ? { linuxAppImage } : {}),
    ...(linuxDeb !== undefined ? { linuxDeb } : {}),
  };
}

function loadGitHubAssetsFromCli(tag: string): GitHubReleaseAssetSummary[] {
  const stdout = NodeChildProcess.execFileSync(
    "gh",
    ["release", "view", tag, "-R", "Fish-under-sea/Prismux", "--json", "assets"],
    { encoding: "utf8" },
  );
  const parsed = JSON.parse(stdout) as { assets?: GitHubReleaseAssetSummary[] };
  return Array.isArray(parsed.assets) ? parsed.assets : [];
}

function loadGitHubAssetsFromJsonFile(filePath: string): GitHubReleaseAssetSummary[] {
  const parsed = JSON.parse(NodeFS.readFileSync(filePath, "utf8")) as
    | { assets?: GitHubReleaseAssetSummary[] }
    | GitHubReleaseAssetSummary[];
  if (Array.isArray(parsed)) {
    return parsed;
  }
  return Array.isArray(parsed.assets) ? parsed.assets : [];
}

export function renderReleaseNotes(options: RenderReleaseNotesOptions): RenderReleaseNotesResult {
  const here = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
  const repoRoot = NodePath.resolve(options.repoRoot ?? NodePath.resolve(here, ".."));
  const releaseDir = NodePath.resolve(options.releaseDir);
  if (!NodeFS.existsSync(releaseDir) || !NodeFS.statSync(releaseDir).isDirectory()) {
    throw new Error(`Release directory not found: ${releaseDir}`);
  }

  const { version, tag } = normalizeReleaseTag(options.versionOrTag ?? readRepoVersion(repoRoot));

  const exeFiles = NodeFS.readdirSync(releaseDir)
    .filter(
      (name) =>
        name.toLowerCase().endsWith(".exe") &&
        NodeFS.statSync(NodePath.join(releaseDir, name)).isFile(),
    )
    .sort((a, b) => a.localeCompare(b));
  const installerFilename =
    exeFiles.find((name) => /^prismux-.*-win-.*\.exe$/i.test(name)) ?? exeFiles[0];
  if (!installerFilename) {
    throw new Error(`No Windows installer .exe found in ${releaseDir}`);
  }

  const installerPath = NodePath.join(releaseDir, installerFilename);
  const installerBytes = NodeFS.statSync(installerPath).size;
  const installerSha256 = sha256File(installerPath);

  const splitDir = NodePath.join(releaseDir, ".gitee-split");
  const splitParts: ReleaseNotesSplitPart[] = [];
  if (NodeFS.existsSync(splitDir) && NodeFS.statSync(splitDir).isDirectory()) {
    const splitNames = NodeFS.readdirSync(splitDir)
      .filter(
        (name) =>
          /\.exe\.7z\.\d{3}$/i.test(name) &&
          NodeFS.statSync(NodePath.join(splitDir, name)).isFile(),
      )
      .sort((a, b) => a.localeCompare(b));
    for (const name of splitNames) {
      const full = NodePath.join(splitDir, name);
      splitParts.push({
        name,
        bytes: NodeFS.statSync(full).size,
        sha256: sha256File(full),
      });
    }
  }

  const platformSupportMap = readOfficialCatalogPlatformMap(repoRoot);
  const pluginsDir = NodePath.join(releaseDir, "plugins");
  const plugins: ReleaseNotesPluginInfo[] = [];
  for (const id of OFFICIAL_PLUGIN_IDS) {
    const archiveFilename = formatPluginArchiveFilename(id, version);
    const candidateInPlugins = NodePath.join(pluginsDir, archiveFilename);
    const candidateInRoot = NodePath.join(releaseDir, archiveFilename);
    const archivePath = NodeFS.existsSync(candidateInPlugins)
      ? candidateInPlugins
      : candidateInRoot;
    if (!NodeFS.existsSync(archivePath) || !NodeFS.statSync(archivePath).isFile()) {
      continue;
    }
    const platformSummary = platformSupportMap.get(id);
    plugins.push({
      id,
      archiveFilename,
      bytes: NodeFS.statSync(archivePath).size,
      sha256: sha256File(archivePath),
      ...(platformSummary !== undefined ? { platformSupportSummaryZh: platformSummary } : {}),
    });
  }

  let rawGitHubAssets: readonly GitHubReleaseAssetSummary[] = options.githubAssets ?? [];
  if (rawGitHubAssets.length === 0 && options.githubAssetsJsonPath) {
    rawGitHubAssets = loadGitHubAssetsFromJsonFile(NodePath.resolve(options.githubAssetsJsonPath));
  } else if (rawGitHubAssets.length === 0 && options.syncGithubAssets) {
    rawGitHubAssets = loadGitHubAssetsFromCli(tag);
  }
  const crossPlatformAssets =
    rawGitHubAssets.length > 0
      ? extractCrossPlatformDesktopAssets(rawGitHubAssets, version)
      : undefined;

  let highlightsMarkdown = options.highlightsMarkdown;
  if (highlightsMarkdown === undefined && options.highlightsPath) {
    highlightsMarkdown = NodeFS.readFileSync(NodePath.resolve(options.highlightsPath), "utf8");
  }

  const sharedInput = {
    version,
    installerFilename,
    installerBytes,
    installerSha256,
    plugins,
    ...(crossPlatformAssets !== undefined ? { crossPlatformAssets } : {}),
    ...(options.summaryLine !== undefined ? { summaryLine: options.summaryLine } : {}),
    ...(highlightsMarkdown !== undefined ? { highlightsMarkdown } : {}),
  };

  const githubMarkdown = buildReleaseNotesTemplate({
    ...sharedInput,
    platform: "github",
  });
  const giteeMarkdown = buildReleaseNotesTemplate({
    ...sharedInput,
    platform: "gitee",
    ...(splitParts.length > 0 ? { splitParts } : {}),
  });

  const githubNotesPath = NodePath.resolve(
    options.outGithubPath ?? NodePath.join(releaseDir, "release-notes-github.md"),
  );
  const giteeNotesPath = NodePath.resolve(
    options.outGiteePath ?? NodePath.join(releaseDir, "release-notes-gitee.md"),
  );

  NodeFS.writeFileSync(githubNotesPath, githubMarkdown, "utf8");
  NodeFS.writeFileSync(giteeNotesPath, giteeMarkdown, "utf8");

  return {
    version,
    tag,
    githubNotesPath,
    giteeNotesPath,
    githubMarkdown,
    giteeMarkdown,
  };
}

function main(): void {
  const { values } = NodeUtil.parseArgs({
    options: {
      dir: { type: "string" },
      version: { type: "string" },
      tag: { type: "string" },
      summary: { type: "string" },
      highlights: { type: "string" },
      "github-assets-json": { type: "string" },
      "sync-github": { type: "boolean", default: false },
      "out-github": { type: "string" },
      "out-gitee": { type: "string" },
      help: { type: "boolean", short: "h", default: false },
    },
    allowPositionals: false,
  });

  if (values.help || !values.dir) {
    console.log(
      "Usage: node scripts/render-release-notes.ts --dir <release-dir> [--version <ver>|--tag <vVer>] [--summary <text>] [--highlights <md-path>] [--sync-github | --github-assets-json <json>] [--out-github <path>] [--out-gitee <path>]",
    );
    if (!values.help) {
      process.exitCode = 1;
    }
    return;
  }

  const result = renderReleaseNotes({
    releaseDir: values.dir,
    ...(values.tag !== undefined
      ? { versionOrTag: values.tag }
      : values.version !== undefined
        ? { versionOrTag: values.version }
        : {}),
    ...(values.summary !== undefined ? { summaryLine: values.summary } : {}),
    ...(values.highlights !== undefined ? { highlightsPath: values.highlights } : {}),
    ...(values["github-assets-json"] !== undefined
      ? { githubAssetsJsonPath: values["github-assets-json"] }
      : {}),
    syncGithubAssets: values["sync-github"],
    ...(values["out-github"] !== undefined ? { outGithubPath: values["out-github"] } : {}),
    ...(values["out-gitee"] !== undefined ? { outGiteePath: values["out-gitee"] } : {}),
  });

  console.log(`[release:notes] Rendered canonical release notes for ${result.tag}:`);
  console.log(`  GitHub: ${result.githubNotesPath}`);
  console.log(`  Gitee:  ${result.giteeNotesPath}`);
}

const isMainModule =
  process.argv[1] !== undefined &&
  NodePath.resolve(process.argv[1]) === NodeURL.fileURLToPath(import.meta.url);

if (isMainModule) {
  main();
}
