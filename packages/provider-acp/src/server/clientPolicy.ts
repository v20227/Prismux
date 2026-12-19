// @effect-diagnostics nodeBuiltinImport:off
import type { ProviderInteractionMode, RuntimeMode } from "@prismux/core-contracts";
import {
  assessExtremeHighRiskOperation,
  isChiefWorkspaceCwd,
} from "@prismux/core-shared/chiefExtremeRiskGuard";
import { classifyToolOperationCapability } from "@prismux/core-shared/permissionPolicy";
import type * as EffectAcpSchema from "@prismux/effect-acp/compat";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

export interface AcpRuntimePolicy {
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode?: ProviderInteractionMode | undefined;
  readonly cwd: string | null;
  readonly approvalPolicy?: unknown;
  readonly sandboxPolicy?: unknown;
  readonly workspace?: { readonly extraRoots: ReadonlyArray<string> } | undefined;
  /** Workspace-aligned `.prismux/artifacts/...` directories permitted for plan/walkthrough markdown writes in Plan Mode. */
  readonly managedArtifactRoots?: ReadonlyArray<string> | undefined;
}

export type AcpPermissionDisposition = "allow" | "ask" | "deny";

export function unknownRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function resolveAcpPermissionPath(path: string, cwd: string | null): string | undefined {
  const trimmed = path.trim();
  if (trimmed.length === 0) return undefined;
  if (NodePath.isAbsolute(trimmed)) return trimmed;
  if (cwd === null || cwd.trim().length === 0) return undefined;
  return `${cwd}${cwd.endsWith(NodePath.sep) ? "" : NodePath.sep}${trimmed}`;
}

function acpPathIsWithinRoot(path: string, root: string): boolean {
  const relative = NodePath.relative(root, path);
  return (
    relative === "" ||
    (relative !== ".." &&
      !relative.startsWith(`..${NodePath.sep}`) &&
      !NodePath.isAbsolute(relative))
  );
}

// Canonicalize existing ancestors for symlink-aware checks of new paths; fail closed on errors.
function acpCanonicalPathForContainment(path: string): string | undefined {
  // realpath must resolve symlinks before ..; lexical normalization can hide traversal.
  let candidate = path;
  const missingSuffix: Array<string> = [];

  while (true) {
    try {
      return NodePath.resolve(NodeFS.realpathSync.native(candidate), ...missingSuffix);
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException | undefined)?.code !== "ENOENT") {
        return undefined;
      }
    }

    try {
      NodeFS.lstatSync(candidate);
      return undefined;
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException | undefined)?.code !== "ENOENT") {
        return undefined;
      }
    }

    const parent = NodePath.dirname(candidate);
    if (parent === candidate) return undefined;
    missingSuffix.unshift(NodePath.basename(candidate));
    candidate = parent;
  }
}

interface AcpPolicyOperation {
  readonly kind: string | null | undefined;
  readonly locations: ReadonlyArray<{ readonly path: string }> | null | undefined;
  readonly title?: string | null | undefined;
  readonly rawInput?: unknown;
}

function acpPolicyRequiresApproval(runtimePolicy: AcpRuntimePolicy): boolean {
  return runtimePolicy.approvalPolicy === undefined
    ? runtimePolicy.runtimeMode === "approval-required"
    : runtimePolicy.approvalPolicy !== "never";
}

function isAcpReadKind(toolKind: string): boolean {
  return toolKind === "read" || toolKind === "search" || toolKind === "think";
}

/** Reads never ask; an absent sandbox implies read-only in approval-required mode. */
function acpReadDisposition(runtimePolicy: AcpRuntimePolicy): "allow" | "deny" {
  switch (unknownRecord(runtimePolicy.sandboxPolicy)?.type) {
    case undefined:
    case "readOnly":
    case "workspaceWrite":
    case "dangerFullAccess":
    case "externalSandbox":
      return "allow";
    default:
      return "deny";
  }
}

function acpWorkspaceWriteAllowsMutation(
  runtimePolicy: AcpRuntimePolicy,
  sandboxPolicy: Record<string, unknown>,
  locations: AcpPolicyOperation["locations"],
): boolean {
  const cwd =
    typeof runtimePolicy.cwd === "string" && runtimePolicy.cwd.trim().length > 0
      ? (resolveAcpPermissionPath(runtimePolicy.cwd, process.cwd()) ?? null)
      : null;
  const roots: Array<string> = [];
  if (cwd !== null) {
    const canonicalCwd = acpCanonicalPathForContainment(cwd);
    if (canonicalCwd !== undefined) roots.push(canonicalCwd);
  }
  const writableRoots = [
    ...(Array.isArray(sandboxPolicy.writableRoots) ? sandboxPolicy.writableRoots : []),
    ...(runtimePolicy.workspace?.extraRoots ?? []),
  ];
  for (const writableRoot of writableRoots) {
    if (typeof writableRoot !== "string") continue;
    const resolved = resolveAcpPermissionPath(writableRoot, cwd);
    if (resolved === undefined) continue;
    const canonicalRoot = acpCanonicalPathForContainment(resolved);
    if (canonicalRoot !== undefined) roots.push(canonicalRoot);
  }
  if (roots.length === 0) return false;

  if (locations === undefined || locations === null || locations.length === 0) {
    return false;
  }
  for (const location of locations) {
    const resolved = resolveAcpPermissionPath(location.path, cwd);
    const canonicalPath =
      resolved === undefined ? undefined : acpCanonicalPathForContainment(resolved);
    if (
      canonicalPath === undefined ||
      !roots.some((root) => acpPathIsWithinRoot(canonicalPath, root))
    ) {
      return false;
    }
  }
  return true;
}

const PLAN_READONLY_FIRST_COMMANDS = new Set([
  "get-childitem",
  "gci",
  "dir",
  "ls",
  "get-content",
  "gc",
  "cat",
  "type",
  "head",
  "tail",
  "select-string",
  "sls",
  "findstr",
  "rg",
  "grep",
  "fd",
  "find",
  "tree",
  "pwd",
  "get-location",
  "gl",
  "wc",
  "stat",
  "file",
  "which",
  "where",
  "where.exe",
  "get-command",
  "gcm",
  "git",
]);

const PLAN_READONLY_GIT_SUBCOMMANDS = new Set([
  "status",
  "diff",
  "log",
  "show",
  "branch",
  "tag",
  "rev-parse",
  "ls-files",
  "grep",
  "describe",
  "ls-tree",
  "cat-file",
  "worktree",
  "remote",
]);

const PLAN_READONLY_PIPE_FILTERS = new Set([
  "select-object",
  "select",
  "where-object",
  "where",
  "?",
  "sort-object",
  "sort",
  "format-table",
  "ft",
  "format-list",
  "fl",
  "measure-object",
  "measure",
  "select-string",
  "sls",
  "out-string",
  "grep",
  "rg",
  "findstr",
  "head",
  "tail",
  "wc",
  "uniq",
  "cut",
]);

const SHELL_MUTATION_OR_CHAIN_PATTERN =
  /(?:&&|\|\||;|`|\$\(|>>?|\d+>|&>|\b(?:rm|del|erase|rd|rmdir|mv|move|cp|copy|ren|rename|mkdir|md|ni|new-item|set-content|add-content|out-file|remove-item|move-item|copy-item|clear-content|chmod|chown|touch|tee|sed\s+-i)\b)/iu;

function extractOperationCommandLine(operation: AcpPolicyOperation): string | null {
  const raw = unknownRecord(operation.rawInput);
  if (raw) {
    for (const key of ["CommandLine", "commandLine", "command", "cmd", "script"]) {
      const value = raw[key];
      if (typeof value === "string" && value.trim().length > 0) {
        return value.trim();
      }
    }
  }
  const title = operation.title?.trim();
  if (title && title.length > 0) {
    const quoted = /^Run(?:ning)?\s+(?:command\s+)?"([^"]+)"\??$/iu.exec(title);
    if (quoted?.[1]) return quoted[1].trim();
  }
  return null;
}

/**
 * Strictly validates that an execute command in Plan Mode is purely read-only inspection
 * (e.g. `Get-ChildItem -Force | Select-Object Name, Mode, Length`, `git status`, `rg ...`)
 * with zero redirection, chaining, subshells, or mutating flags.
 */
export function isReadOnlyPlanInspectionCommand(commandLine: string): boolean {
  const trimmed = commandLine.trim();
  if (trimmed.length === 0 || trimmed.length > 2_000) return false;
  if (/[\r\n]/.test(trimmed)) return false;
  if (SHELL_MUTATION_OR_CHAIN_PATTERN.test(trimmed)) return false;

  const stages = trimmed.split("|").map((stage) => stage.trim());
  if (stages.length === 0 || stages.some((stage) => stage.length === 0)) return false;

  for (let i = 0; i < stages.length; i += 1) {
    const tokens = stages[i]!.match(/(?:"[^"]*"|'[^']*'|\S+)/g) ?? [];
    if (tokens.length === 0) return false;
    const rawHead = tokens[0]!.replace(/^["']|["']$/g, "");
    const head = rawHead.toLowerCase();

    if (i === 0) {
      if (!PLAN_READONLY_FIRST_COMMANDS.has(head)) return false;
      if (head === "git") {
        // Skip safe read-only global flags like `-C <dir>` or `--no-pager`
        let subIdx = 1;
        while (subIdx < tokens.length) {
          const tok = tokens[subIdx]!;
          if (tok === "-C" || tok === "--git-dir" || tok === "--work-tree") {
            subIdx += 2;
            continue;
          }
          if (tok === "--no-pager" || tok === "-P") {
            subIdx += 1;
            continue;
          }
          break;
        }
        const sub = tokens[subIdx]?.toLowerCase();
        if (!sub || !PLAN_READONLY_GIT_SUBCOMMANDS.has(sub)) return false;
        if (sub === "worktree" && tokens[subIdx + 1]?.toLowerCase() !== "list") return false;
        if (
          sub === "remote" &&
          tokens[subIdx + 1] &&
          !/^(?:-v|--verbose|show)$/i.test(tokens[subIdx + 1]!)
        ) {
          return false;
        }
        if (
          sub === "branch" &&
          tokens
            .slice(subIdx + 1)
            .some((arg) =>
              /^-(?:d|D|m|M|c|C|f|--delete|--move|--copy|--force|--set-upstream-to|--unset-upstream)$/i.test(
                arg,
              ),
            )
        ) {
          return false;
        }
        if (
          sub === "tag" &&
          tokens
            .slice(subIdx + 1)
            .some((arg) => /^-(?:a|d|f|s|m|--delete|--force|--annotate|--sign)$/i.test(arg))
        ) {
          return false;
        }
      }
      if (
        head === "find" &&
        tokens.some((arg) => /^-(?:delete|exec|execdir|ok|okdir|fprint|fls)$/i.test(arg))
      ) {
        return false;
      }
    } else {
      if (!PLAN_READONLY_PIPE_FILTERS.has(head)) return false;
    }
  }
  return true;
}

const PLAN_ARTIFACT_BRAIN_FILE_RE =
  /[\\/]\.gemini[\\/]antigravity[\\/]brain[\\/][^\\/]+[\\/](?:implementation_plan|walkthrough)\.md$/i;
const PLAN_ARTIFACT_MANAGED_FILE_RE = /\.md$/i;

// Hard-deny mutating operations that target credential material, whatever the
// runtime mode says. This mirrors the daemon PreToolUse credential guard for
// ACP-driven sessions, whose tool calls never pass through the daemon hook bus:
// a full-access approval must never be able to rewrite ~/.ssh, an .env file, or
// a private key that happens to sit inside the workspace.
const PROTECTED_CREDENTIAL_BASENAMES = new Set([
  ".git-credentials",
  ".npmrc",
  ".pypirc",
  "credentials-master.key",
  "id_dsa",
  "id_ecdsa",
  "id_ed25519",
  "id_rsa",
]);

const PROTECTED_CREDENTIAL_EXTENSIONS = [".pem", ".key", ".pfx", ".p12"];

const PROTECTED_PATH_KEYS = new Set([
  "path",
  "file_path",
  "filepath",
  "file",
  "filename",
  "target",
  "target_file",
  "targetfile",
  "dir",
  "directory",
  "cwd",
  "workdir",
]);

function isProtectedCredentialBasename(basename: string): boolean {
  const lower = basename.toLowerCase();
  if (lower === ".env") return true;
  if (
    lower.startsWith(".env.") &&
    lower !== ".env.example" &&
    lower !== ".env.sample" &&
    lower !== ".env.template"
  ) {
    return true;
  }
  if (PROTECTED_CREDENTIAL_BASENAMES.has(lower)) return true;
  return PROTECTED_CREDENTIAL_EXTENSIONS.some((extension) => lower.endsWith(extension));
}

function hasProtectedCredentialSegment(absolutePath: string): boolean {
  const segments = absolutePath.replaceAll("\\", "/").split("/").filter(Boolean);
  // .git internals are denied for the same reason credential paths are: agents
  // must never rewrite repository metadata directly instead of using git itself.
  if (
    segments.some((segment) => segment.toLowerCase() === ".ssh" || segment.toLowerCase() === ".git")
  ) {
    return true;
  }
  return isProtectedCredentialBasename(segments.at(-1) ?? "");
}

function expandHomePrefix(path: string): string {
  if (path !== "~" && !path.startsWith("~/") && !path.startsWith("~\\")) return path;
  const home = process.env.HOME ?? process.env.USERPROFILE;
  if (home === undefined || home.length === 0) return path;
  return path === "~" ? home : `${home}${path.slice(1)}`;
}

function isProtectedCredentialTarget(rawPath: string, cwd: string | null): boolean {
  const resolved = resolveAcpPermissionPath(expandHomePrefix(rawPath.trim()), cwd);
  if (resolved === undefined) return false;
  const candidates = [NodePath.resolve(resolved)];
  const canonical = acpCanonicalPathForContainment(resolved);
  if (canonical !== undefined) candidates.push(canonical);
  return candidates.some(hasProtectedCredentialSegment);
}

/** Bounded recursive collection of path-valued keys from a tool call's raw input. */
function collectProtectedCheckPaths(value: unknown, out: string[], depth: number): void {
  if (out.length >= 64 || depth > 4) return;
  if (Array.isArray(value)) {
    for (const item of value.slice(0, 32)) collectProtectedCheckPaths(item, out, depth + 1);
    return;
  }
  const record = unknownRecord(value);
  if (record === undefined) return;
  for (const [key, item] of Object.entries(record)) {
    if (
      PROTECTED_PATH_KEYS.has(key.toLowerCase()) &&
      typeof item === "string" &&
      item.trim().length > 0
    ) {
      const trimmed = item.trim();
      if (!out.includes(trimmed)) out.push(trimmed);
    } else if (item !== null && typeof item === "object") {
      collectProtectedCheckPaths(item, out, depth + 1);
    }
  }
}

function operationTargetsProtectedCredential(
  runtimePolicy: AcpRuntimePolicy,
  operation: AcpPolicyOperation,
): boolean {
  const toolKind = operation.kind ?? "other";
  const classified = classifyToolOperationCapability({
    kind: operation.kind,
    title: operation.title,
    rawInput: operation.rawInput,
  });
  const mutating =
    isAcpMutationKind(toolKind) ||
    (!isAcpReadKind(toolKind) && classified.capability !== "read_observe");
  if (!mutating) return false;

  const cwd =
    typeof runtimePolicy.cwd === "string" && runtimePolicy.cwd.trim().length > 0
      ? (resolveAcpPermissionPath(runtimePolicy.cwd, process.cwd()) ?? null)
      : null;
  const paths = extractOperationTargetPaths(operation);
  collectProtectedCheckPaths(operation.rawInput, paths, 0);
  if (toolKind === "execute") {
    const commandLine = extractOperationCommandLine(operation);
    if (commandLine !== null) {
      for (const token of commandLine.split(/[\s"'`;&|()<>]+/)) {
        const trimmed = token.trim();
        if (trimmed.length === 0) continue;
        const basename = trimmed.split(/[\\/]/).at(-1) ?? trimmed;
        if (
          trimmed.includes("/") ||
          trimmed.includes("\\") ||
          isProtectedCredentialBasename(basename) ||
          basename.toLowerCase().startsWith(".env")
        ) {
          if (!paths.includes(trimmed)) paths.push(trimmed);
        }
      }
    }
  }
  return paths.some((path) => isProtectedCredentialTarget(path, cwd));
}

function extractOperationTargetPaths(operation: AcpPolicyOperation): string[] {
  const paths: string[] = [];
  if (Array.isArray(operation.locations)) {
    for (const loc of operation.locations) {
      if (typeof loc?.path === "string" && loc.path.trim().length > 0) {
        paths.push(loc.path.trim());
      }
    }
  }
  const raw = unknownRecord(operation.rawInput);
  if (raw) {
    for (const key of ["Path", "path", "TargetFile", "target_file", "file_path", "filePath"]) {
      const value = raw[key];
      if (typeof value === "string" && value.trim().length > 0 && !paths.includes(value.trim())) {
        paths.push(value.trim());
      }
    }
  }
  return paths;
}

function isAllowedPlanArtifactWrite(
  runtimePolicy: AcpRuntimePolicy,
  operation: AcpPolicyOperation,
): boolean {
  const toolKind = operation.kind ?? "other";
  if (toolKind !== "edit" && toolKind !== "other") return false;
  const targets = extractOperationTargetPaths(operation);
  if (targets.length === 0) return false;

  const cwd =
    typeof runtimePolicy.cwd === "string" && runtimePolicy.cwd.trim().length > 0
      ? (resolveAcpPermissionPath(runtimePolicy.cwd, process.cwd()) ?? null)
      : null;

  const managedRoots: string[] = [];
  for (const root of runtimePolicy.managedArtifactRoots ?? []) {
    const resolved = resolveAcpPermissionPath(root, cwd);
    if (!resolved) continue;
    const canonical = acpCanonicalPathForContainment(resolved);
    if (canonical) managedRoots.push(canonical);
  }

  for (const rawTarget of targets) {
    const resolved = resolveAcpPermissionPath(rawTarget, cwd);
    if (!resolved || !PLAN_ARTIFACT_MANAGED_FILE_RE.test(resolved)) return false;
    const canonical = acpCanonicalPathForContainment(resolved);
    if (!canonical) return false;
    const inManagedRoot = managedRoots.some((root) => acpPathIsWithinRoot(canonical, root));
    const isBrainPlanArtifact = PLAN_ARTIFACT_BRAIN_FILE_RE.test(canonical);
    if (!inManagedRoot && !isBrainPlanArtifact) {
      return false;
    }
  }
  return true;
}

function acpOperationDisposition(
  runtimePolicy: AcpRuntimePolicy,
  operation: AcpPolicyOperation,
): AcpPermissionDisposition {
  const toolKind = operation.kind ?? "other";
  if (isAcpReadKind(toolKind)) {
    return acpReadDisposition(runtimePolicy);
  }
  const classified = classifyToolOperationCapability({
    kind: operation.kind,
    title: operation.title,
    rawInput: operation.rawInput,
  });
  if (classified.capability === "read_observe" && classified.isStructuredMcpTool) {
    return acpReadDisposition(runtimePolicy);
  }
  if (runtimePolicy.interactionMode === "plan") {
    if (toolKind === "execute") {
      const commandLine = extractOperationCommandLine(operation);
      if (commandLine !== null && isReadOnlyPlanInspectionCommand(commandLine)) {
        return acpReadDisposition(runtimePolicy);
      }
    }
    if (isAllowedPlanArtifactWrite(runtimePolicy, operation)) {
      return "allow";
    }
    return "deny";
  }
  if (acpPolicyRequiresApproval(runtimePolicy)) {
    return "ask";
  }

  const sandboxPolicy = unknownRecord(runtimePolicy.sandboxPolicy);
  switch (sandboxPolicy?.type) {
    case "readOnly":
      return "deny";
    case "workspaceWrite":
      if (isAcpMutationKind(toolKind)) {
        return acpWorkspaceWriteAllowsMutation(
          runtimePolicy,
          sandboxPolicy ?? {},
          operation.locations,
        )
          ? "allow"
          : "deny";
      }
      return "deny";
    case "dangerFullAccess":
    case "externalSandbox":
      return "allow";
    case undefined:
      if (runtimePolicy.runtimeMode === "approval-required") return "deny";
      if (
        runtimePolicy.runtimeMode === "auto-accept-edits" &&
        runtimePolicy.approvalPolicy === undefined &&
        !isAcpMutationKind(toolKind)
      ) {
        return "ask";
      }
      return "allow";
    default:
      return "deny";
  }
}

function isAcpMutationKind(toolKind: string): boolean {
  return toolKind === "edit" || toolKind === "delete" || toolKind === "move";
}

export function acpPermissionDisposition(
  runtimePolicy: AcpRuntimePolicy,
  request: EffectAcpSchema.RequestPermissionRequest,
): AcpPermissionDisposition {
  const operation: AcpPolicyOperation = {
    kind: request.toolCall.kind,
    locations: request.toolCall.locations,
    title: request.toolCall.title,
    rawInput: request.toolCall.rawInput,
  };
  const base = acpOperationDisposition(runtimePolicy, operation);
  // Credential targets are denied before any mode-based allowance (including
  // chief-workspace full-access) can turn the request into an approval prompt.
  if (base !== "deny" && operationTargetsProtectedCredential(runtimePolicy, operation)) {
    return "deny";
  }
  // Chief Secretary Dedicated Mode: Chief Workspace runs with full-access open for smooth
  // autonomy, EXCEPT genuinely catastrophic / extreme high-risk operations which pause for
  // desktop + QQ private chat approval.
  if (
    base === "allow" &&
    runtimePolicy.runtimeMode === "full-access" &&
    isChiefWorkspaceCwd(runtimePolicy.cwd)
  ) {
    const assessment = assessExtremeHighRiskOperation({
      title: request.toolCall.title,
      kind: request.toolCall.kind,
      rawInput: request.toolCall.rawInput,
    });
    if (assessment.isExtremeHighRisk) {
      return "ask";
    }
  }
  return base;
}

export function acpMcpToolApprovalElicitationDisposition(
  runtimePolicy: AcpRuntimePolicy,
  request: EffectAcpSchema.CreateElicitationRequest,
  nativeRequestId?: string,
): "ask" | "allow" | undefined {
  if (
    request.mode !== "form" ||
    (unknownRecord(request._meta)?.codex_approval_kind !== "mcp_tool_call" &&
      nativeRequestId?.startsWith("mcp_tool_call_approval_") !== true)
  ) {
    return undefined;
  }
  // T3's authenticated MCP endpoint enforces scope; only explicit approval mode needs a user prompt.
  return acpPolicyRequiresApproval(runtimePolicy) ? "ask" : "allow";
}

export function acpClientExecuteDisposition(
  runtimePolicy: AcpRuntimePolicy,
): AcpPermissionDisposition {
  return acpOperationDisposition(runtimePolicy, { kind: "execute", locations: undefined });
}

export interface AcpApprovalGrantInput {
  /** The approved request's ACP tool kind, after ID-only requests take their tracked call's kind. */
  readonly toolKind: string;
  readonly scope: "session" | "turn";
  readonly turnKey: string;
}

export interface AcpClientPolicyGrants {
  readonly recordApproval: (input: AcpApprovalGrantInput) => void;
  readonly allowsExecute: (turnKey: string | null) => boolean;
}

/** ACP cannot link commands to terminals; approved execute requests grant execution for the turn or accepted session. */
export function makeAcpClientPolicyGrants(): AcpClientPolicyGrants {
  let sessionExecute = false;
  let turnExecute: string | null = null;
  return {
    recordApproval: (input) => {
      // Other kinds also show as command cards, but approving them must not open terminals.
      if (input.toolKind !== "execute") return;
      if (input.scope === "session") {
        sessionExecute = true;
      } else {
        turnExecute = input.turnKey;
      }
    },
    allowsExecute: (turnKey) => sessionExecute || (turnKey !== null && turnExecute === turnKey),
  };
}
