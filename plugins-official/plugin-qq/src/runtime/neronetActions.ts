import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { writeFileAtomicSync } from "../version.js";
import { NERONET_VERSION, type QqRuntimeMode } from "./types.js";
import { buildWslWorkdirGuardLines, execWslBashScript } from "./wslExec.js";
import { resolveLinuxNativeWorkdirPath } from "./linuxHostExec.js";

export type NeroNetActionCategoryKey =
  | "group-notice"
  | "group-admin"
  | "message-extended"
  | "friend-ops"
  | "file-ops"
  | "web-credentials";

export type NeroNetClientProfileName =
  | "group-notice"
  | "group-admin"
  | "group-files"
  | "requests"
  | "web-credentials";

/**
 * Authoritative NeroNet 2.1.1 `CLIENT_PROFILES` table (verified against NeroNet `app/index.mjs`).
 * `loadActionPolicy(configDir)` strictly accepts only `{ profiles, extraActions }` at top level.
 */
export const NERONET_CLIENT_PROFILES: Readonly<
  Record<NeroNetClientProfileName, readonly string[]>
> = Object.freeze({
  "group-notice": Object.freeze(["_get_group_notice", "_send_group_notice", "_del_group_notice"]),
  "group-admin": Object.freeze([
    "set_group_kick",
    "set_group_ban",
    "set_group_whole_ban",
    "set_group_admin",
    "set_group_card",
    "set_group_name",
    "set_group_special_title",
    "set_group_leave",
  ]),
  "group-files": Object.freeze([
    "create_group_file_folder",
    "delete_group_file",
    "delete_group_file_folder",
    "delete_group_folder",
    "rename_group_file",
    "rename_group_file_folder",
    "move_group_file",
    "trans_group_file",
  ]),
  requests: Object.freeze([
    "set_friend_add_request",
    "set_group_add_request",
    "get_group_system_msg",
  ]),
  "web-credentials": Object.freeze(["get_cookies", "get_csrf_token", "get_credentials"]),
});

export const NERONET_SAFE_CLIENT_PROFILES: readonly Exclude<
  NeroNetClientProfileName,
  "web-credentials"
>[] = Object.freeze(["group-notice", "group-admin", "group-files", "requests"]);

export const NERONET_WEB_CREDENTIALS_ACTIONS: ReadonlySet<string> = new Set(
  NERONET_CLIENT_PROFILES["web-credentials"],
);

/** NeroNet 2.1.1 `ACTION_NAME` validation regex for `extraActions`. */
export const NERONET_ACTION_NAME_RE = /^[a-z][a-z0-9_]{1,63}$/;

export const NERONET_CATEGORY_PROFILE_MAP: Readonly<
  Partial<Record<NeroNetActionCategoryKey, NeroNetClientProfileName>>
> = Object.freeze({
  "group-notice": "group-notice",
  "group-admin": "group-admin",
  "file-ops": "group-files",
  "friend-ops": "requests",
  "web-credentials": "web-credentials",
});

export const NERONET_CATEGORY_EXTRA_ACTIONS: Readonly<
  Partial<Record<NeroNetActionCategoryKey, readonly string[]>>
> = Object.freeze({
  "file-ops": Object.freeze([
    "upload_private_file",
    "upload_group_file",
    "get_file",
    "download_file",
  ]),
  "message-extended": Object.freeze([
    "set_msg_emoji_like",
    "send_poke",
    "get_msg",
    "get_forward_msg",
    "send_group_forward_msg",
    "send_private_forward_msg",
    "send_forward_msg",
    "get_group_msg_history",
    "delete_msg",
    "set_essence_msg",
    "delete_essence_msg",
    "mark_msg_as_read",
    "set_group_reaction",
  ]),
});

export const SAFE_TOGGLEABLE_NERONET_CATEGORIES: readonly NeroNetActionCategoryKey[] = [
  "group-notice",
  "group-admin",
  "message-extended",
  "friend-ops",
  "file-ops",
] as const;

export const WSL_NERONET_ACTIONS_DISPLAY_PATH =
  "~/.prismux-qq-wsl/neronet/data/config/neronet-actions.json" as const;

export interface NeroNetNativeActionPolicy {
  profiles: string[];
  extraActions: string[];
}

export interface NeroNetLiveActionPolicyProbe {
  readonly reachable: boolean;
  readonly restricted: boolean;
  readonly file: string | null;
  readonly profiles: readonly string[];
  readonly enabled: readonly string[];
}

export interface NeroNetActionsConfigState {
  found: boolean;
  configPath: string | null;
  mode: QqRuntimeMode;
  categories: Record<NeroNetActionCategoryKey, boolean>;
  profiles: string[];
  extraActions: string[];
  legacyFormatDetected: boolean;
  webCredentialsRiskDetected: boolean;
  strictSegments: boolean | null;
  livePolicySynced: boolean | null;
  liveProfiles: string[];
  needsRestart: boolean;
  warning?: string;
}

const DEFAULT_CATEGORY_FLAGS: Record<NeroNetActionCategoryKey, boolean> = {
  "group-notice": false,
  "group-admin": false,
  "message-extended": false,
  "friend-ops": false,
  "file-ops": false,
  "web-credentials": false,
};

const ALL_MANAGED_EXTRA_ACTIONS: ReadonlySet<string> = new Set([
  ...(NERONET_CATEGORY_EXTRA_ACTIONS["file-ops"] ?? []),
  ...(NERONET_CATEGORY_EXTRA_ACTIONS["message-extended"] ?? []),
]);

export function resolveNeroNetConfigDir(options: {
  mode: QqRuntimeMode;
  pluginDataDir: string;
  runtimeDataDir?: string;
  neronetWinDir?: string;
  isolatedDataDir?: string;
}): string | null {
  if (options.mode === "linux-native") {
    return join(resolveLinuxNativeWorkdirPath(".prismux-qq-linux"), "neronet", "data", "config");
  }
  if (options.mode === "win-isolated") {
    if (options.isolatedDataDir?.trim()) {
      const base = resolve(options.isolatedDataDir.trim());
      if (existsSync(join(base, "data", "config"))) {
        return join(base, "data", "config");
      }
      return join(base, "config");
    }
    if (options.runtimeDataDir?.trim()) {
      const base = resolve(
        options.runtimeDataDir.trim(),
        "instances",
        "win-isolated",
        "neronet-data",
      );
      if (existsSync(join(base, "data", "config"))) {
        return join(base, "data", "config");
      }
      return join(base, "config");
    }
    const runtimeIsolated = resolve(
      options.pluginDataDir,
      "runtime-data",
      "instances",
      "win-isolated",
      "neronet-data",
    );
    if (existsSync(runtimeIsolated)) {
      return existsSync(join(runtimeIsolated, "data", "config"))
        ? join(runtimeIsolated, "data", "config")
        : join(runtimeIsolated, "config");
    }
    return resolve(
      options.pluginDataDir,
      "instances",
      "win-isolated",
      "neronet-data",
      "data",
      "config",
    );
  }
  if (options.mode === "win-local") {
    if (options.neronetWinDir?.trim()) {
      return resolve(options.neronetWinDir.trim(), "data", "config");
    }
    const versionedRuntime = resolve(
      options.runtimeDataDir?.trim() || resolve(options.pluginDataDir, "runtime-data"),
      "runtimes",
      "neronet",
      `win-x64-${NERONET_VERSION}`,
    );
    if (existsSync(versionedRuntime)) {
      return resolve(versionedRuntime, "data", "config");
    }
    return resolve(options.pluginDataDir, "neronet", "win-x64", "data", "config");
  }
  return null;
}

export interface ParsedNeroNetActionsPayload {
  categories: Record<NeroNetActionCategoryKey, boolean>;
  profiles: string[];
  extraActions: string[];
  legacyFormatDetected: boolean;
  webCredentialsRiskDetected: boolean;
}

export function parseNeroNetActionsPayload(raw: string): ParsedNeroNetActionsPayload {
  const categories: Record<NeroNetActionCategoryKey, boolean> = { ...DEFAULT_CATEGORY_FLAGS };
  let profiles: string[] = [];
  let extraActions: string[] = [];
  let legacyFormatDetected = false;

  try {
    const cleaned = raw.replace(/^\uFEFF/, "");
    const parsed = JSON.parse(cleaned) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return {
        categories,
        profiles,
        extraActions,
        legacyFormatDetected,
        webCredentialsRiskDetected: false,
      };
    }
    const obj = parsed as Record<string, unknown>;
    const hasNativeFields = Array.isArray(obj["profiles"]) || Array.isArray(obj["extraActions"]);
    const hasUnknownTopKeys = Object.keys(obj).some(
      (k) => k !== "profiles" && k !== "extraActions",
    );

    if (hasUnknownTopKeys) {
      legacyFormatDetected = true;
    }

    if (hasNativeFields) {
      const rawProfiles = Array.isArray(obj["profiles"]) ? obj["profiles"] : [];
      const validProfiles = new Set<string>();
      for (const item of rawProfiles) {
        if (typeof item === "string" && Object.hasOwn(NERONET_CLIENT_PROFILES, item)) {
          validProfiles.add(item);
        }
      }
      profiles = [...validProfiles].sort();

      const rawExtra = Array.isArray(obj["extraActions"]) ? obj["extraActions"] : [];
      const validExtra = new Set<string>();
      for (const item of rawExtra) {
        if (typeof item === "string" && NERONET_ACTION_NAME_RE.test(item)) {
          validExtra.add(item);
        }
      }
      extraActions = [...validExtra].sort();

      categories["group-notice"] = validProfiles.has("group-notice");
      categories["group-admin"] = validProfiles.has("group-admin");
      categories["friend-ops"] = validProfiles.has("requests");
      const fileExtras = NERONET_CATEGORY_EXTRA_ACTIONS["file-ops"] ?? [];
      categories["file-ops"] =
        validProfiles.has("group-files") || fileExtras.some((act) => validExtra.has(act));
      const msgExtras = NERONET_CATEGORY_EXTRA_ACTIONS["message-extended"] ?? [];
      categories["message-extended"] = msgExtras.some((act) => validExtra.has(act));
      categories["web-credentials"] =
        validProfiles.has("web-credentials") ||
        [...validExtra].some((act) => NERONET_WEB_CREDENTIALS_ACTIONS.has(act));
    }

    // Legacy fallback: read old Prismux `{ schema, categories }` format so we can migrate losslessly.
    if (!hasNativeFields || (typeof obj["categories"] === "object" && obj["categories"] !== null)) {
      const source =
        typeof obj["categories"] === "object" && obj["categories"] !== null
          ? (obj["categories"] as Record<string, unknown>)
          : typeof obj["actions"] === "object" && obj["actions"] !== null
            ? (obj["actions"] as Record<string, unknown>)
            : hasNativeFields
              ? null
              : obj;
      if (source) {
        for (const key of Object.keys(DEFAULT_CATEGORY_FLAGS) as NeroNetActionCategoryKey[]) {
          const val = source[key];
          if (typeof val === "boolean") {
            categories[key] = categories[key] || val;
          } else if (
            typeof val === "object" &&
            val !== null &&
            typeof (val as { enabled?: unknown }).enabled === "boolean"
          ) {
            categories[key] = categories[key] || (val as { enabled: boolean }).enabled;
          }
        }
        if (!hasNativeFields) {
          const synthesized = buildNativeNeroNetActionPolicy(categories);
          profiles = synthesized.profiles;
          extraActions = synthesized.extraActions;
        }
      }
    }
  } catch {
    // Return defaults on unparseable config.
  }

  return {
    categories,
    profiles,
    extraActions,
    legacyFormatDetected,
    webCredentialsRiskDetected: categories["web-credentials"] === true,
  };
}

/**
 * Builds the exact NeroNet 2.1.1 native `neronet-actions.json` object:
 * strictly `{ profiles: string[], extraActions: string[] }` with ZERO extra top-level keys,
 * and permanently stripping `web-credentials` and its cookie/CSRF actions.
 */
export function buildNativeNeroNetActionPolicy(
  categories: Record<NeroNetActionCategoryKey, boolean>,
  preserveCustomExtraActions: readonly string[] = [],
): NeroNetNativeActionPolicy {
  const profileSet = new Set<string>();
  const extraSet = new Set<string>();

  // Preserve user-specified valid custom extraActions that are neither managed nor credential-risky.
  for (const act of preserveCustomExtraActions) {
    if (
      typeof act === "string" &&
      NERONET_ACTION_NAME_RE.test(act) &&
      !NERONET_WEB_CREDENTIALS_ACTIONS.has(act) &&
      !ALL_MANAGED_EXTRA_ACTIONS.has(act)
    ) {
      extraSet.add(act);
    }
  }

  for (const key of SAFE_TOGGLEABLE_NERONET_CATEGORIES) {
    if (!categories[key]) continue;
    const mappedProfile = NERONET_CATEGORY_PROFILE_MAP[key];
    if (mappedProfile && mappedProfile !== "web-credentials") {
      profileSet.add(mappedProfile);
    }
    const mappedExtras = NERONET_CATEGORY_EXTRA_ACTIONS[key];
    if (mappedExtras) {
      for (const act of mappedExtras) {
        if (NERONET_ACTION_NAME_RE.test(act) && !NERONET_WEB_CREDENTIALS_ACTIONS.has(act)) {
          extraSet.add(act);
        }
      }
    }
  }

  return {
    profiles: [...profileSet].sort(),
    extraActions: [...extraSet].sort(),
  };
}

function isLoopbackHttpUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl || !rawUrl.trim()) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    const host = parsed.hostname.toLowerCase();
    if (host !== "127.0.0.1" && host !== "localhost" && host !== "::1" && host !== "[::1]") {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * Best-effort probe of running NeroNet's `/api/neronet/action-policy` endpoint
 * (loopback-only) to verify whether in-memory effective policy matches disk config.
 */
export async function probeLiveNeroNetActionPolicy(
  webUiBaseUrl: string | null | undefined,
  timeoutMs = 1_500,
): Promise<NeroNetLiveActionPolicyProbe> {
  const origin = isLoopbackHttpUrl(webUiBaseUrl);
  if (!origin) {
    return { reachable: false, restricted: false, file: null, profiles: [], enabled: [] };
  }
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  if (typeof timer.unref === "function") timer.unref();
  try {
    const res = await fetch(`${origin}/api/neronet/action-policy`, {
      method: "GET",
      headers: { accept: "application/json" },
      signal: ac.signal,
    });
    if (!res.ok) {
      return { reachable: false, restricted: false, file: null, profiles: [], enabled: [] };
    }
    const body = (await res.json()) as Record<string, unknown>;
    const profiles = Array.isArray(body["profiles"])
      ? body["profiles"].filter((v): v is string => typeof v === "string").sort()
      : [];
    const enabled = Array.isArray(body["enabled"])
      ? body["enabled"].filter((v): v is string => typeof v === "string").sort()
      : [];
    return {
      reachable: true,
      restricted: body["restricted"] === true,
      file: typeof body["file"] === "string" ? body["file"] : null,
      profiles,
      enabled,
    };
  } catch {
    return { reachable: false, restricted: false, file: null, profiles: [], enabled: [] };
  } finally {
    clearTimeout(timer);
  }
}

function areArraysEqualSorted(a: readonly string[], b: readonly string[]): boolean {
  const sa = [...new Set(a)].sort();
  const sb = [...new Set(b)].sort();
  if (sa.length !== sb.length) return false;
  for (let i = 0; i < sa.length; i += 1) {
    if (sa[i] !== sb[i]) return false;
  }
  return true;
}

function readStrictSegmentsFromConfigDir(configDir: string): boolean | null {
  if (!existsSync(configDir)) return null;
  try {
    const files = readdirSync(configDir);
    const obFile = files.find((f) => /^onebot_.*\.json$/i.test(f));
    if (!obFile) return null;
    const parsed = JSON.parse(readFileSync(join(configDir, obFile), "utf8")) as Record<
      string,
      unknown
    >;
    const messages = parsed["messages"];
    if (typeof messages === "object" && messages !== null) {
      const strict = (messages as Record<string, unknown>)["strictSegments"];
      if (typeof strict === "boolean") return strict;
    }
  } catch {
    // Ignore malformed file.
  }
  return null;
}

function computeNeedsRestart(options: {
  categories: Record<NeroNetActionCategoryKey, boolean>;
  profiles: readonly string[];
  extraActions: readonly string[];
  legacyFormatDetected: boolean;
  liveSupportedActions: readonly string[];
  liveProbe: NeroNetLiveActionPolicyProbe;
}): { needsRestart: boolean; livePolicySynced: boolean | null } {
  if (options.liveProbe.reachable) {
    const profilesMatch = areArraysEqualSorted(options.profiles, options.liveProbe.profiles);
    const enabledSet = new Set(options.liveProbe.enabled);
    const extrasMatch = options.extraActions.every((act) => enabledSet.has(act));
    const synced = !options.legacyFormatDetected && profilesMatch && extrasMatch;
    return { needsRestart: !synced, livePolicySynced: synced };
  }
  if (options.liveSupportedActions.length === 0) {
    return { needsRestart: options.legacyFormatDetected, livePolicySynced: null };
  }
  const set = new Set(options.liveSupportedActions);
  const liveGroupNotice = set.has("_send_group_notice") || set.has("_get_group_notice");
  const liveGroupAdmin = set.has("set_group_ban") || set.has("set_group_card");
  const liveGroupFiles = set.has("create_group_file_folder") || set.has("upload_private_file");
  const liveRequests = set.has("set_group_add_request") || set.has("set_friend_add_request");
  const mismatch =
    options.legacyFormatDetected ||
    options.categories["group-notice"] !== liveGroupNotice ||
    options.categories["group-admin"] !== liveGroupAdmin ||
    (options.categories["file-ops"] && !liveGroupFiles) ||
    (options.categories["friend-ops"] && !liveRequests);
  return { needsRestart: mismatch, livePolicySynced: !mismatch };
}

export async function readNeroNetActionsState(options: {
  mode: QqRuntimeMode;
  pluginDataDir: string;
  runtimeDataDir?: string;
  neronetWinDir?: string;
  isolatedDataDir?: string;
  wslDistro?: string;
  webUiBaseUrl?: string | null;
  liveSupportedActions?: readonly string[];
}): Promise<NeroNetActionsConfigState> {
  const liveActions = options.liveSupportedActions ?? [];
  const liveProbe = await probeLiveNeroNetActionPolicy(options.webUiBaseUrl);

  if (options.mode === "wsl-linux") {
    if (!options.wslDistro?.trim()) {
      return {
        found: false,
        configPath: null,
        mode: options.mode,
        categories: { ...DEFAULT_CATEGORY_FLAGS },
        profiles: [],
        extraActions: [],
        legacyFormatDetected: false,
        webCredentialsRiskDetected: false,
        strictSegments: null,
        livePolicySynced: liveProbe.reachable ? true : null,
        liveProfiles: [...liveProbe.profiles],
        needsRestart: false,
        warning: "未配置 WSL2 发行版名称，无法读取 WSL 内 NeroNet 动作开关。",
      };
    }
    try {
      const script = [
        ...buildWslWorkdirGuardLines(),
        'CFG="${WORKDIR:?}/neronet/data/config/neronet-actions.json"',
        'if [ -f "$CFG" ]; then cat "$CFG"; else echo "__MISSING__"; fi',
      ].join("\n");
      const out = await execWslBashScript({
        distro: options.wslDistro.trim(),
        script,
        timeoutMs: 6_000,
      });
      const trimmed = out.stdout.trim();
      if (!trimmed || trimmed === "__MISSING__") {
        return {
          found: false,
          configPath: WSL_NERONET_ACTIONS_DISPLAY_PATH,
          mode: options.mode,
          categories: { ...DEFAULT_CATEGORY_FLAGS },
          profiles: [],
          extraActions: [],
          legacyFormatDetected: false,
          webCredentialsRiskDetected: false,
          strictSegments: null,
          livePolicySynced: liveProbe.reachable ? liveProbe.profiles.length === 0 : null,
          liveProfiles: [...liveProbe.profiles],
          needsRestart: false,
        };
      }
      const parsed = parseNeroNetActionsPayload(trimmed);
      const syncCheck = computeNeedsRestart({
        categories: parsed.categories,
        profiles: parsed.profiles,
        extraActions: parsed.extraActions,
        legacyFormatDetected: parsed.legacyFormatDetected,
        liveSupportedActions: liveActions,
        liveProbe,
      });
      return {
        found: true,
        configPath: WSL_NERONET_ACTIONS_DISPLAY_PATH,
        mode: options.mode,
        categories: parsed.categories,
        profiles: parsed.profiles,
        extraActions: parsed.extraActions,
        legacyFormatDetected: parsed.legacyFormatDetected,
        webCredentialsRiskDetected: parsed.webCredentialsRiskDetected,
        strictSegments: null,
        livePolicySynced: syncCheck.livePolicySynced,
        liveProfiles: [...liveProbe.profiles],
        needsRestart: syncCheck.needsRestart,
        ...(parsed.legacyFormatDetected
          ? {
              warning:
                "检测到旧版格式 neronet-actions.json（含非法顶层字段），切换任意开关或点击同步将自动无损迁移为 NeroNet 2.1.1 原生 Schema。",
            }
          : {}),
      };
    } catch (err) {
      return {
        found: false,
        configPath: null,
        mode: options.mode,
        categories: { ...DEFAULT_CATEGORY_FLAGS },
        profiles: [],
        extraActions: [],
        legacyFormatDetected: false,
        webCredentialsRiskDetected: false,
        strictSegments: null,
        livePolicySynced: null,
        liveProfiles: [...liveProbe.profiles],
        needsRestart: false,
        warning: err instanceof Error ? err.message : String(err),
      };
    }
  }

  const configDir = resolveNeroNetConfigDir(options);
  if (!configDir) {
    return {
      found: false,
      configPath: null,
      mode: options.mode,
      categories: { ...DEFAULT_CATEGORY_FLAGS },
      profiles: [],
      extraActions: [],
      legacyFormatDetected: false,
      webCredentialsRiskDetected: false,
      strictSegments: null,
      livePolicySynced: null,
      liveProfiles: [...liveProbe.profiles],
      needsRestart: false,
    };
  }

  const actionsPath = join(configDir, "neronet-actions.json");
  const strictSegments = readStrictSegmentsFromConfigDir(configDir);
  if (!existsSync(actionsPath)) {
    return {
      found: false,
      configPath: actionsPath,
      mode: options.mode,
      categories: { ...DEFAULT_CATEGORY_FLAGS },
      profiles: [],
      extraActions: [],
      legacyFormatDetected: false,
      webCredentialsRiskDetected: false,
      strictSegments,
      livePolicySynced: liveProbe.reachable ? liveProbe.profiles.length === 0 : null,
      liveProfiles: [...liveProbe.profiles],
      needsRestart: false,
    };
  }

  const parsed = parseNeroNetActionsPayload(readFileSync(actionsPath, "utf8"));
  const syncCheck = computeNeedsRestart({
    categories: parsed.categories,
    profiles: parsed.profiles,
    extraActions: parsed.extraActions,
    legacyFormatDetected: parsed.legacyFormatDetected,
    liveSupportedActions: liveActions,
    liveProbe,
  });
  return {
    found: true,
    configPath: actionsPath,
    mode: options.mode,
    categories: parsed.categories,
    profiles: parsed.profiles,
    extraActions: parsed.extraActions,
    legacyFormatDetected: parsed.legacyFormatDetected,
    webCredentialsRiskDetected: parsed.webCredentialsRiskDetected,
    strictSegments,
    livePolicySynced: syncCheck.livePolicySynced,
    liveProfiles: [...liveProbe.profiles],
    needsRestart: syncCheck.needsRestart,
    ...(parsed.legacyFormatDetected
      ? {
          warning:
            "检测到旧版格式 neronet-actions.json（含非法顶层字段），切换任意开关或点击同步将自动无损迁移为 NeroNet 2.1.1 原生 Schema。",
        }
      : {}),
  };
}

/**
 * Safely toggles NeroNet action categories in `neronet-actions.json` using NeroNet 2.1.1's
 * strict native schema `{ "profiles": string[], "extraActions": string[] }`.
 * HARD SECURITY GUARD: Enabling `web-credentials` is strictly forbidden because it exposes
 * QQ Cookies / CSRF tokens (`get_cookies` / `get_credentials`).
 */
export async function updateNeroNetActionsConfig(options: {
  mode: QqRuntimeMode;
  pluginDataDir: string;
  runtimeDataDir?: string;
  neronetWinDir?: string;
  isolatedDataDir?: string;
  wslDistro?: string;
  webUiBaseUrl?: string | null;
  patch: Partial<Record<NeroNetActionCategoryKey, boolean>>;
  extraActionsOverride?: readonly string[];
  liveSupportedActions?: readonly string[];
}): Promise<NeroNetActionsConfigState> {
  if (options.patch["web-credentials"] === true) {
    throw new Error(
      "NERONET_WEB_CREDENTIALS_FORBIDDEN: 严禁开启 NeroNet 的 web-credentials 类别（该类别会暴露 QQ Cookie 与 CSRF 凭据，存在高危账号风险）。",
    );
  }
  if (options.extraActionsOverride?.some((act) => NERONET_WEB_CREDENTIALS_ACTIONS.has(act))) {
    throw new Error(
      "NERONET_WEB_CREDENTIALS_FORBIDDEN: 严禁通过 extraActions 启用 get_cookies / get_csrf_token / get_credentials。",
    );
  }

  const current = await readNeroNetActionsState(options);
  const nextCategories: Record<NeroNetActionCategoryKey, boolean> = {
    ...current.categories,
    "web-credentials": false,
  };
  for (const key of SAFE_TOGGLEABLE_NERONET_CATEGORIES) {
    if (typeof options.patch[key] === "boolean") {
      nextCategories[key] = options.patch[key]!;
    }
  }
  nextCategories["web-credentials"] = false;

  const nativePolicy = buildNativeNeroNetActionPolicy(
    nextCategories,
    options.extraActionsOverride ?? current.extraActions,
  );
  // Strictly emit ONLY `{ profiles, extraActions }` so NeroNet 2.1.1 loadActionPolicy reports 0 problems.
  const serialized = `${JSON.stringify(
    {
      profiles: nativePolicy.profiles,
      extraActions: nativePolicy.extraActions,
    },
    null,
    2,
  )}\n`;

  let resolvedPath = current.configPath;
  if (options.mode === "wsl-linux") {
    if (!options.wslDistro?.trim()) {
      throw new Error("未配置 WSL2 发行版名称，无法写入 WSL 内 NeroNet 动作开关。");
    }
    const b64 = Buffer.from(serialized, "utf8").toString("base64");
    const script = [
      ...buildWslWorkdirGuardLines(),
      'mkdir -p "${WORKDIR:?}/neronet/data/config"',
      `printf '%s' '${b64}' | base64 -d > "\${WORKDIR:?}/neronet/data/config/neronet-actions.json"`,
    ].join("\n");
    await execWslBashScript({
      distro: options.wslDistro.trim(),
      script,
      timeoutMs: 8_000,
    });
    resolvedPath = WSL_NERONET_ACTIONS_DISPLAY_PATH;
  } else {
    const configDir = resolveNeroNetConfigDir(options);
    if (!configDir) {
      throw new Error("无法解析当前运行模式对应的 NeroNet 配置目录。");
    }
    const actionsPath = join(configDir, "neronet-actions.json");
    mkdirSync(dirname(actionsPath), { recursive: true });
    writeFileAtomicSync(actionsPath, serialized);
    resolvedPath = actionsPath;
  }

  const liveProbe = await probeLiveNeroNetActionPolicy(options.webUiBaseUrl);
  const syncCheck = computeNeedsRestart({
    categories: nextCategories,
    profiles: nativePolicy.profiles,
    extraActions: nativePolicy.extraActions,
    legacyFormatDetected: false,
    liveSupportedActions: options.liveSupportedActions ?? [],
    liveProbe,
  });

  // NeroNet 2.1.1 loads action policy at gateway startup, so if WebUI is unreachable or differs,
  // mark needsRestart = true so UI clearly prompts a restart.
  const needsRestart = liveProbe.reachable ? syncCheck.needsRestart : true;

  return {
    ...current,
    found: true,
    configPath: resolvedPath,
    categories: nextCategories,
    profiles: nativePolicy.profiles,
    extraActions: nativePolicy.extraActions,
    legacyFormatDetected: false,
    webCredentialsRiskDetected: false,
    livePolicySynced: liveProbe.reachable ? syncCheck.livePolicySynced : false,
    liveProfiles: [...liveProbe.profiles],
    needsRestart,
    warning: undefined,
  };
}
