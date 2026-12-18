// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

// oxlint-disable-next-line prismux/no-global-process-runtime -- synchronous host utility used outside Effect HostProcess runtime
const DEFAULT_HOST_PLATFORM: NodeJS.Platform = NodeOS.platform();

function fileExistsSync(filePath: string): boolean {
  try {
    return NodeFS.existsSync(filePath);
  } catch {
    return false;
  }
}

function expandWindowsEnvVars(raw: string, env: NodeJS.ProcessEnv): string {
  return raw.replace(/%([^%]+)%/g, (match, key: string) => {
    const direct = env[key];
    if (direct !== undefined) return direct;
    const found = Object.entries(env).find(([k]) => k.toLowerCase() === key.toLowerCase())?.[1];
    return found ?? match;
  });
}

function queryWindowsRegistryValueSync(keyPath: string, valueName: string): string | null {
  try {
    const res = NodeChildProcess.spawnSync("reg", ["query", keyPath, "/v", valueName], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 3_000,
    });
    if (res.status !== 0 || !res.stdout) return null;
    const match = new RegExp(`^\\s*${valueName}\\s+REG_(?:EXPAND_)?SZ\\s+(.+)$`, "im").exec(
      res.stdout,
    );
    return match?.[1]?.trim() || null;
  } catch {
    return null;
  }
}

/**
 * Reads the latest Windows Registry user & system PATH entries so tools newly installed by
 * `winget` in the same process lifetime (such as `Gyan.FFmpeg` or Temurin JDK) are immediately
 * discovered without requiring an app restart.
 */
export function readFreshWindowsRegistryPaths(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = DEFAULT_HOST_PLATFORM,
): ReadonlyArray<string> {
  if (platform !== "win32") return [];
  const rawValues = [
    queryWindowsRegistryValueSync("HKCU\\Environment", "Path"),
    queryWindowsRegistryValueSync(
      "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment",
      "Path",
    ),
  ].filter((v): v is string => Boolean(v));

  const seen = new Set<string>();
  const dirs: string[] = [];
  for (const raw of rawValues) {
    for (const part of raw.split(";")) {
      const expanded = expandWindowsEnvVars(part.trim(), env);
      if (!expanded) continue;
      const key = expanded.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      dirs.push(expanded);
    }
  }
  return dirs;
}

/**
 * Builds an environment copy with freshly queried Windows Registry PATH entries appended so
 * child probes (`ffmpeg`, `java`) see newly winget-installed binaries immediately.
 */
export function buildEnvWithFreshWindowsPath(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = DEFAULT_HOST_PLATFORM,
): NodeJS.ProcessEnv {
  if (platform !== "win32") return env;
  const fresh = readFreshWindowsRegistryPaths(env, platform);
  if (fresh.length === 0) return env;
  const current = env.PATH ?? env.Path ?? "";
  const existingParts = current.split(";").filter(Boolean);
  const existingSet = new Set(existingParts.map((entry) => entry.toLowerCase()));
  const additions = fresh.filter((entry) => !existingSet.has(entry.toLowerCase()));
  if (additions.length === 0) return env;
  const merged = [...existingParts, ...additions].join(";");
  return { ...env, PATH: merged, Path: merged };
}

function scanWingetPackageBinaries(
  localAppData: string,
  packagePrefixPattern: RegExp,
  targetBinaryName: string,
): string[] {
  const packagesRoot = NodePath.join(localAppData, "Microsoft", "WinGet", "Packages");
  let pkgDirs: string[];
  try {
    pkgDirs = NodeFS.readdirSync(packagesRoot);
  } catch {
    return [];
  }
  const found: string[] = [];
  for (const pkgName of pkgDirs) {
    if (!packagePrefixPattern.test(pkgName)) continue;
    const pkgPath = NodePath.join(packagesRoot, pkgName);
    const directBin = NodePath.join(pkgPath, "bin", targetBinaryName);
    if (fileExistsSync(directBin)) {
      found.push(directBin);
    }
    let subEntries: string[];
    try {
      subEntries = NodeFS.readdirSync(pkgPath);
    } catch {
      continue;
    }
    for (const sub of subEntries) {
      const subBin = NodePath.join(pkgPath, sub, "bin", targetBinaryName);
      if (fileExistsSync(subBin)) {
        found.push(subBin);
      }
      const subDirect = NodePath.join(pkgPath, sub, targetBinaryName);
      if (fileExistsSync(subDirect)) {
        found.push(subDirect);
      }
    }
  }
  return found;
}

/**
 * Discovers candidate `ffmpeg` binaries across env overrides, persisted bootstrap config,
 * live PATH, refreshed Windows Registry PATH, WinGet Links & Packages (`Gyan.FFmpeg*`),
 * Scoop, Chocolatey, and Homebrew.
 */
export function discoverFfmpegBinaryCandidates(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = DEFAULT_HOST_PLATFORM,
  persistedFfmpegBin?: string | null,
): ReadonlyArray<string> {
  const seen = new Set<string>();
  const candidates: string[] = [];
  const push = (value: string | null | undefined) => {
    const trimmed = value?.trim();
    if (!trimmed) return;
    const key = platform === "win32" ? trimmed.toLowerCase() : trimmed;
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push(trimmed);
  };

  if (persistedFfmpegBin && fileExistsSync(persistedFfmpegBin)) {
    push(persistedFfmpegBin);
  }
  push(env.SERVE_EMU_FFMPEG);

  if (platform === "win32") {
    const home = env.USERPROFILE?.trim() || env.HOME?.trim() || NodeOS.homedir();
    const localAppData = env.LOCALAPPDATA?.trim() || NodePath.join(home, "AppData", "Local");
    // Check WinGet Links + WinGet Packages (where Gyan.FFmpeg installs `ffmpeg-*-full_build\bin\ffmpeg.exe`)
    const wingetLink = NodePath.join(localAppData, "Microsoft", "WinGet", "Links", "ffmpeg.exe");
    if (fileExistsSync(wingetLink)) push(wingetLink);
    for (const pkgBin of scanWingetPackageBinaries(localAppData, /ffmpeg/i, "ffmpeg.exe")) {
      push(pkgBin);
    }
    // Check refreshed registry PATH directories directly for ffmpeg.exe
    for (const dir of readFreshWindowsRegistryPaths(env, platform)) {
      const candidate = NodePath.join(dir, "ffmpeg.exe");
      if (fileExistsSync(candidate)) push(candidate);
    }
    for (const common of [
      NodePath.join(home, "scoop", "shims", "ffmpeg.exe"),
      "C:\\ProgramData\\chocolatey\\bin\\ffmpeg.exe",
      "C:\\ffmpeg\\bin\\ffmpeg.exe",
    ]) {
      if (fileExistsSync(common)) push(common);
    }
  } else if (platform === "darwin") {
    for (const common of ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"]) {
      if (fileExistsSync(common)) push(common);
    }
  }

  push("ffmpeg");
  return candidates;
}

/**
 * Discovers candidate `JAVA_HOME` directories on Windows/macOS including fresh Registry `JAVA_HOME`
 * and WinGet `EclipseAdoptium.Temurin*` package installations.
 */
export function discoverJavaHomeCandidates(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = DEFAULT_HOST_PLATFORM,
  persistedJavaHome?: string | null,
): ReadonlyArray<string> {
  const javaBin = platform === "win32" ? "java.exe" : "java";
  const seen = new Set<string>();
  const homes: string[] = [];
  const pushHome = (candidate: string | null | undefined) => {
    const trimmed = candidate?.trim();
    if (!trimmed) return;
    if (!fileExistsSync(NodePath.join(trimmed, "bin", javaBin))) return;
    const key = platform === "win32" ? trimmed.toLowerCase() : trimmed;
    if (seen.has(key)) return;
    seen.add(key);
    homes.push(trimmed);
  };

  pushHome(persistedJavaHome);
  pushHome(env.JAVA_HOME);

  if (platform === "win32") {
    const regUserJava = queryWindowsRegistryValueSync("HKCU\\Environment", "JAVA_HOME");
    const regSysJava = queryWindowsRegistryValueSync(
      "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment",
      "JAVA_HOME",
    );
    if (regUserJava) pushHome(expandWindowsEnvVars(regUserJava, env));
    if (regSysJava) pushHome(expandWindowsEnvVars(regSysJava, env));

    const programFiles = env.ProgramFiles || "C:\\Program Files";
    pushHome(NodePath.join(programFiles, "Android", "Android Studio", "jbr"));
    pushHome(NodePath.join(programFiles, "Android", "Android Studio", "jre"));
    for (const vendor of ["Eclipse Adoptium", "Microsoft", "Java", "Temurin", "Zulu"]) {
      const vendorDir = NodePath.join(programFiles, vendor);
      try {
        for (const entry of NodeFS.readdirSync(vendorDir)) {
          pushHome(NodePath.join(vendorDir, entry));
        }
      } catch {
        // Directory absent
      }
    }
    const home = env.USERPROFILE?.trim() || env.HOME?.trim() || NodeOS.homedir();
    const localAppData = env.LOCALAPPDATA?.trim() || NodePath.join(home, "AppData", "Local");
    for (const javaExe of scanWingetPackageBinaries(
      localAppData,
      /temurin|jdk|java/i,
      "java.exe",
    )) {
      pushHome(NodePath.dirname(NodePath.dirname(javaExe)));
    }
  } else if (platform === "darwin") {
    pushHome("/Applications/Android Studio.app/Contents/jbr/Contents/Home");
    pushHome("/Library/Java/JavaVirtualMachines/temurin-17.jdk/Contents/Home");
  }
  return homes;
}
