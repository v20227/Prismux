import type { RuntimeMode } from "@prismux/core-contracts";

/**
 * Orthogonal operation capability classes aligned with mainstream agent runtimes
 * (Claude Code `default`/`acceptEdits`/`auto`/`bypassPermissions` and Codex
 * `untrusted+readOnly`/`on-request+workspaceWrite`/`auto_review`/`dangerFullAccess`).
 */
export type PermissionCapabilityClass =
  | "read_observe"
  | "workspace_edit"
  | "shell_execute"
  | "external_mutation";

export type CapabilityBoundaryDisposition = "allow" | "ask" | "review";

export interface RuntimeModeBoundarySpec {
  readonly mode: RuntimeMode;
  readonly rank: number;
  readonly readObserve: CapabilityBoundaryDisposition;
  readonly workspaceEdit: CapabilityBoundaryDisposition;
  readonly shellExecute: CapabilityBoundaryDisposition;
  readonly externalMutation: CapabilityBoundaryDisposition;
  readonly claudeEquivalent: "default" | "acceptEdits" | "auto" | "bypassPermissions";
  readonly codexEquivalent: string;
}

/**
 * Single declarative source of truth for runtime mode permission boundaries.
 * Never hardcode ad-hoc per-tool exceptions; classify operations into one of the
 * four capability classes and resolve against this matrix.
 */
export const RUNTIME_MODE_BOUNDARIES: Readonly<Record<RuntimeMode, RuntimeModeBoundarySpec>> =
  Object.freeze({
    "approval-required": {
      mode: "approval-required",
      rank: 0,
      readObserve: "allow",
      workspaceEdit: "ask",
      shellExecute: "ask",
      externalMutation: "ask",
      claudeEquivalent: "default",
      codexEquivalent: "untrusted + readOnly",
    },
    "auto-accept-edits": {
      mode: "auto-accept-edits",
      rank: 1,
      readObserve: "allow",
      workspaceEdit: "allow",
      shellExecute: "ask",
      externalMutation: "ask",
      claudeEquivalent: "acceptEdits",
      codexEquivalent: "on-request + workspaceWrite",
    },
    auto: {
      mode: "auto",
      rank: 2,
      readObserve: "allow",
      workspaceEdit: "allow",
      shellExecute: "review",
      externalMutation: "review",
      claudeEquivalent: "auto",
      codexEquivalent: "on-request(auto_review) + workspaceWrite",
    },
    "full-access": {
      mode: "full-access",
      rank: 3,
      readObserve: "allow",
      workspaceEdit: "allow",
      shellExecute: "allow",
      externalMutation: "allow",
      claudeEquivalent: "bypassPermissions",
      codexEquivalent: "granular(auto) + dangerFullAccess",
    },
  });

export function permissionModeRank(mode: RuntimeMode): number {
  return RUNTIME_MODE_BOUNDARIES[mode].rank;
}

export function isRuntimeModeWithinCeiling(mode: RuntimeMode, ceiling: RuntimeMode): boolean {
  return permissionModeRank(mode) <= permissionModeRank(ceiling);
}

/**
 * Resolves the effective permission mode for child scopes (Subagents and BTW side chats):
 * 1. Inherits the parent thread's `runtimeMode` when `requestedRuntimeMode` is omitted or `"inherit"`.
 * 2. Strictly enforces the non-escalation ceiling (`rank(child) <= rank(parent)` and `<= orgCeiling`).
 * 3. Steps down to the broadest mode supported by the target provider when the resolved mode is unavailable.
 */
export function resolveChildPermissionMode(input: {
  readonly parentRuntimeMode?: RuntimeMode | undefined;
  readonly requestedRuntimeMode?: RuntimeMode | "inherit" | undefined;
  readonly supportedRuntimeModes?: ReadonlyArray<RuntimeMode> | undefined;
  readonly orgCeiling?: RuntimeMode | undefined;
}): RuntimeMode {
  const parentMode: RuntimeMode = input.parentRuntimeMode ?? "approval-required";
  let ceiling: RuntimeMode = parentMode;
  if (input.orgCeiling && permissionModeRank(input.orgCeiling) < permissionModeRank(ceiling)) {
    ceiling = input.orgCeiling;
  }

  let candidate: RuntimeMode =
    input.requestedRuntimeMode === undefined || input.requestedRuntimeMode === "inherit"
      ? parentMode
      : input.requestedRuntimeMode;

  if (permissionModeRank(candidate) > permissionModeRank(ceiling)) {
    candidate = ceiling;
  }

  const supported = input.supportedRuntimeModes;
  if (supported && supported.length > 0 && !supported.includes(candidate)) {
    const stepDown = supported
      .filter((mode) => permissionModeRank(mode) <= permissionModeRank(candidate))
      .toSorted((left, right) => permissionModeRank(right) - permissionModeRank(left))[0];
    return stepDown ?? "approval-required";
  }

  return candidate;
}

export interface ParsedStructuredToolPayload {
  readonly toolName: string;
  readonly argumentsObject: Readonly<Record<string, unknown>> | null;
  readonly action: string | null;
}

function asPlainRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * Extracts structured MCP / tool invocation metadata from either a rawInput object or a JSON
 * detail string (e.g. `{ "tool": "...", "arguments": { ... } }`).
 */
export function parseStructuredToolApprovalPayload(
  rawInputOrDetail: unknown,
): ParsedStructuredToolPayload | null {
  let record: Record<string, unknown> | undefined;
  if (typeof rawInputOrDetail === "string") {
    const trimmed = rawInputOrDetail.trim();
    if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) {
      return null;
    }
    try {
      record = asPlainRecord(JSON.parse(trimmed));
    } catch {
      return null;
    }
  } else {
    record = asPlainRecord(rawInputOrDetail);
  }
  if (!record) return null;

  const rawToolName =
    typeof record["tool"] === "string"
      ? record["tool"].trim()
      : typeof record["toolName"] === "string"
        ? record["toolName"].trim()
        : typeof record["name"] === "string" &&
            (record["arguments"] !== undefined || record["input"] !== undefined)
          ? record["name"].trim()
          : "";
  if (!rawToolName) return null;

  const argsRecord = asPlainRecord(record["arguments"] ?? record["input"]) ?? null;
  const rawAction =
    typeof argsRecord?.["action"] === "string"
      ? argsRecord["action"].trim().toLowerCase()
      : typeof record["action"] === "string"
        ? record["action"].trim().toLowerCase()
        : null;

  return {
    toolName: rawToolName,
    argumentsObject: argsRecord,
    action: rawAction && rawAction.length > 0 ? rawAction : null,
  };
}

const READ_ONLY_ACTION_TOKENS = new Set([
  "read",
  "list",
  "get",
  "search",
  "find",
  "query",
  "inspect",
  "describe",
  "status",
  "info",
  "view",
  "show",
  "check",
  "capabilities",
  "wait",
  "snapshot",
  "summary",
  "tail",
  "count",
  "exists",
  "stat",
  "diff",
  "log",
]);

const MUTATING_ACTION_TOKENS = new Set([
  "write",
  "edit",
  "create",
  "save",
  "update",
  "delete",
  "remove",
  "rm",
  "del",
  "send",
  "launch",
  "start",
  "stop",
  "cancel",
  "kill",
  "interrupt",
  "exec",
  "execute",
  "run",
  "apply",
  "set",
  "put",
  "post",
  "patch",
  "approve",
  "decline",
  "delegate",
  "schedule",
  "install",
  "uninstall",
  "push",
  "commit",
  "merge",
  "reset",
  "revert",
  "archive",
  "restore",
  "upload",
  "move",
  "rename",
  "fork",
]);

function splitIdentifierTokens(identifier: string): string[] {
  return identifier
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/**
 * Protocol- and semantics-driven read-only check for structured MCP / agent tool calls.
 * Relies on explicit annotations (`readOnlyHint`), structured `action` parameters, and
 * standard verb suffix conventions instead of maintaining brittle hardcoded tool-name lists.
 */
export function isStructuredToolReadOnly(input: {
  readonly toolName?: string | null | undefined;
  readonly action?: string | null | undefined;
  readonly readOnlyHint?: boolean | undefined;
}): boolean {
  if (input.readOnlyHint === true) return true;
  if (input.readOnlyHint === false) return false;

  const action = input.action?.trim().toLowerCase() ?? "";
  if (action.length > 0) {
    if (MUTATING_ACTION_TOKENS.has(action)) return false;
    if (READ_ONLY_ACTION_TOKENS.has(action)) return true;
  }

  const rawName = input.toolName?.trim() ?? "";
  if (!rawName) return false;

  const tokens = splitIdentifierTokens(rawName);
  if (tokens.length === 0) return false;

  if (tokens.some((token) => MUTATING_ACTION_TOKENS.has(token))) {
    return false;
  }

  const lastToken = tokens.at(-1) ?? "";
  if (READ_ONLY_ACTION_TOKENS.has(lastToken)) {
    return true;
  }

  // Handle common `<prefix>_<readVerb>_<noun>` forms (e.g. `get_thread`, `list_projects`).
  return tokens.some((token) => READ_ONLY_ACTION_TOKENS.has(token));
}

export interface ClassifyToolOperationInput {
  readonly kind?: string | null | undefined;
  readonly title?: string | null | undefined;
  readonly toolName?: string | null | undefined;
  readonly rawInput?: unknown;
  readonly detail?: string | null | undefined;
  readonly readOnlyHint?: boolean | undefined;
}

export interface ClassifiedToolOperation {
  readonly capability: PermissionCapabilityClass;
  readonly isStructuredMcpTool: boolean;
  readonly parsedTool: ParsedStructuredToolPayload | null;
}

/**
 * Classifies an agent tool/permission request into one of the four orthogonal capability classes
 * using protocol metadata (`kind`, `readOnlyHint`, structured tool payloads).
 */
export function classifyToolOperationCapability(
  input: ClassifyToolOperationInput,
): ClassifiedToolOperation {
  const normalizedKind = (input.kind ?? "").trim().toLowerCase();
  const parsedTool =
    parseStructuredToolApprovalPayload(input.rawInput) ??
    parseStructuredToolApprovalPayload(input.detail) ??
    (input.toolName?.trim()
      ? { toolName: input.toolName.trim(), argumentsObject: null, action: null }
      : null);

  const rawInputRecord = asPlainRecord(input.rawInput);
  const effectiveReadOnlyHint =
    input.readOnlyHint ??
    (typeof rawInputRecord?.["readOnlyHint"] === "boolean"
      ? rawInputRecord["readOnlyHint"]
      : undefined);

  if (effectiveReadOnlyHint === true) {
    return {
      capability: "read_observe",
      isStructuredMcpTool: parsedTool !== null,
      parsedTool,
    };
  }

  if (
    normalizedKind === "read" ||
    normalizedKind === "search" ||
    normalizedKind === "think" ||
    normalizedKind === "fetch"
  ) {
    return {
      capability: "read_observe",
      isStructuredMcpTool: parsedTool !== null,
      parsedTool,
    };
  }

  if (normalizedKind === "edit" || normalizedKind === "delete" || normalizedKind === "move") {
    return {
      capability: "workspace_edit",
      isStructuredMcpTool: false,
      parsedTool,
    };
  }

  if (parsedTool !== null) {
    const readOnly = isStructuredToolReadOnly({
      toolName: parsedTool.toolName,
      action: parsedTool.action,
      readOnlyHint: effectiveReadOnlyHint,
    });
    return {
      capability: readOnly ? "read_observe" : "external_mutation",
      isStructuredMcpTool: true,
      parsedTool,
    };
  }

  if (normalizedKind === "execute" || normalizedKind === "command") {
    return {
      capability: "shell_execute",
      isStructuredMcpTool: false,
      parsedTool: null,
    };
  }

  const titleCandidate = input.title?.trim() ?? "";
  if (titleCandidate && /(?:^mcp[_:-]|_[a-z]+$)/i.test(titleCandidate)) {
    const readOnly = isStructuredToolReadOnly({
      toolName: titleCandidate,
      readOnlyHint: effectiveReadOnlyHint,
    });
    if (readOnly) {
      return {
        capability: "read_observe",
        isStructuredMcpTool: true,
        parsedTool: { toolName: titleCandidate, argumentsObject: null, action: null },
      };
    }
  }

  return {
    capability: "external_mutation",
    isStructuredMcpTool: normalizedKind === "mcp" || normalizedKind === "mcp-elicitation",
    parsedTool: null,
  };
}

export function boundaryDispositionForCapability(
  mode: RuntimeMode,
  capability: PermissionCapabilityClass,
): CapabilityBoundaryDisposition {
  const boundary = RUNTIME_MODE_BOUNDARIES[mode];
  switch (capability) {
    case "read_observe":
      return boundary.readObserve;
    case "workspace_edit":
      return boundary.workspaceEdit;
    case "shell_execute":
      return boundary.shellExecute;
    case "external_mutation":
      return boundary.externalMutation;
  }
}
