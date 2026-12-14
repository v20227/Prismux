import type { PrismuxProviderProbeSnapshot, ProviderAuthMode } from "./providerProbe.js";

export const DISPATCH_CALLER_KINDS = [
  "human_desktop",
  "antigravity_commander",
  "secretary_qq",
  "secretary_gmail",
  "overnight_factory",
  "cron",
  "agent_subtask",
  "swarm",
  "internal_script",
  "post_stop_loop",
] as const;

export type DispatchCallerKind = (typeof DISPATCH_CALLER_KINDS)[number];

export const DISPATCH_TASK_CATEGORIES = [
  "backend_standard",
  "backend_hard",
  "frontend",
  "planning",
  "general",
] as const;

export type DispatchTaskCategory = (typeof DISPATCH_TASK_CATEGORIES)[number];

export const DISPATCH_REASONING_EFFORTS = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
  "persistent",
  "default",
] as const;

export type DispatchReasoningEffort = (typeof DISPATCH_REASONING_EFFORTS)[number] | (string & {});

export const DISPATCH_MODES = ["send", "draft_only"] as const;

export type DispatchMode = (typeof DISPATCH_MODES)[number];

export const DISPATCH_TASK_STATUSES = [
  "queued",
  "dispatched",
  "running",
  "awaiting_human_confirmation",
  "confirmed_sent",
  "completed",
  "cancelled",
  "failed",
  "denied",
] as const;

export type DispatchTaskStatus = (typeof DISPATCH_TASK_STATUSES)[number];

export const ANTIGRAVITY_DISCLAIMER_VERSION = "v3-2026" as const;
export const SUBSCRIPTION_WAIVER_VERSION = "v3-unified-2026" as const;
export const SUBSCRIPTION_ORCHESTRATION_BLOCKED_CODE =
  "ERR_SUBSCRIPTION_ORCHESTRATION_BLOCKED" as const;
export const SUBSCRIPTION_WAIVER_SETTINGS_ROUTE =
  "/settings/providers#subscription-risk-waiver" as const;

export type SubscriptionOrchestrationBlockedReasonCode =
  | "AGY_UNATTENDED_FORBIDDEN"
  | "AGY_MULTI_USER_FORBIDDEN"
  | "AGY_THIRD_PARTY_MODEL_LOCKED"
  | "AGY_CONTROLLED_AGENT_LOCKED"
  | "AGY_HUMAN_CONFIRMATION_REQUIRED"
  | "EXTERNAL_SUBSCRIPTION_SWARM_LOCKED";

export type AntigravityGuardErrorCode =
  | "AGY_DISCLAIMER_REQUIRED"
  | "AGY_UNATTENDED_FORBIDDEN"
  | "AGY_MULTI_USER_FORBIDDEN"
  | "AGY_THIRD_PARTY_MODEL_LOCKED"
  | "AGY_CONTROLLED_AGENT_LOCKED"
  | "AGY_HUMAN_CONFIRMATION_REQUIRED"
  | "EXTERNAL_SUBSCRIPTION_SWARM_LOCKED"
  | "OVERNIGHT_CIRCUIT_BREAKER_TRIPPED"
  | typeof SUBSCRIPTION_ORCHESTRATION_BLOCKED_CODE;

export type AntigravityGuardDecisionKind =
  | "allow"
  /** @deprecated Legacy frontend draft-staging mode removed in Chief v5; kept only for archive read compatibility. */
  | "stage_draft_only"
  | "deny";

export interface SubscriptionWaiverRecord {
  signed: boolean;
  waiverVersion: string | null;
  signedAt: string | null;
  /**
   * Unlocks Antigravity high-risk extensions that remain outside 2026-12-01 Section 6
   * single-user first-party exemptions:
   * 1. Non-Gemini third-party models bundled in Antigravity (e.g. Claude, restricted to partner IDEs).
   * 2. Auxiliary pure-text JSON generation (commit/PR writing, reasoning translation, voice cleanup).
   */
  allowAntigravityAsControlledAgent: boolean;
  allowExternalSubscriptionAgentsInSwarm: boolean;
  /**
   * @deprecated Legacy desktop draft-confirmation toggle removed in Chief v5 (replaced by
   * native official `agy acp` orchestration + strict single-owner whitelists + 4-layer circuit breaker).
   * Kept optional only for backward-compatible parsing of older `subscription-waiver.json` files.
   */
  requireDesktopConfirmationForRemoteAgy?: boolean;
}

export interface SubscriptionWaiverResponse extends SubscriptionWaiverRecord {
  defaultLocked: true;
  /** @deprecated Always `false` in Chief v5+. */
  requireDesktopConfirmationForRemoteAgy?: boolean;
}

export interface SubscriptionWaiverUpdateRequest {
  signed?: boolean;
  waiverVersion?: string;
  allowAntigravityAsControlledAgent?: boolean;
  allowExternalSubscriptionAgentsInSwarm?: boolean;
  /** @deprecated Ignored in Chief v5+. */
  requireDesktopConfirmationForRemoteAgy?: boolean;
}

export interface SubscriptionOrchestrationBlockedPayload {
  ok: false;
  code: typeof SUBSCRIPTION_ORCHESTRATION_BLOCKED_CODE;
  reasonCode: SubscriptionOrchestrationBlockedReasonCode;
  providerId: string;
  authMode: "subscription_oauth";
  authLabel: string;
  settingsRoute: typeof SUBSCRIPTION_WAIVER_SETTINGS_ROUTE;
  message: string;
}

export interface AntigravityPolicyRecord {
  allowAntigravityAsControlledAgent: boolean;
  disclaimerAcceptedAt: string | null;
  disclaimerVersion: string | null;
}

export interface AntigravityPolicyResponse extends AntigravityPolicyRecord {
  defaultLocked: true;
}

export interface AntigravityPolicyUpdateRequest {
  allowAntigravityAsControlledAgent: boolean;
  disclaimerAccepted?: boolean;
  disclaimerVersion?: string;
}

export interface AntigravityGuardDecision {
  allowed: boolean;
  decision: AntigravityGuardDecisionKind;
  mode: DispatchMode;
  status: "dispatched" | "awaiting_human_confirmation" | "denied";
  requiresHumanConfirmation: boolean;
  httpStatus: 200 | 202 | 403;
  code?: AntigravityGuardErrorCode;
  reasonCode?: SubscriptionOrchestrationBlockedReasonCode;
  providerId?: string;
  authMode?: ProviderAuthMode;
  authLabel?: string;
  settingsRoute?: typeof SUBSCRIPTION_WAIVER_SETTINGS_ROUTE;
  reason: string;
  targetIsAntigravity: boolean;
}

export interface DispatchReplyChannel {
  kind: "desktop" | "qq" | "gmail" | "overnight_factory" | "webhook";
  targetId?: string;
  recipient?: string;
  inReplyTo?: string;
  threadId?: string;
  label?: string;
}

export interface DispatchArtifactDiffStats {
  filesChanged: number;
  insertions: number;
  deletions: number;
}

export interface DispatchTaskArtifact {
  taskId: string;
  threadId: string;
  workspacePath: string;
  finalAssistantText: string;
  modifiedFiles: string[];
  diffStats: DispatchArtifactDiffStats;
  plainLanguageSummary: string;
  extractedAt: string;
  provider?: string;
  modelId?: string;
  branchName?: string;
  commitSha?: string;
  testPassed?: boolean;
}

export interface PrismuxDispatchEnvelope {
  taskId: string;
  status: DispatchTaskStatus;
  mode: DispatchMode;
  workspacePath: string;
  worktreePath?: string;
  branchName?: string;
  prompt: string;
  provider: string;
  modelId: string;
  reasoningEffort: DispatchReasoningEffort;
  callerKind: DispatchCallerKind;
  taskCategory?: DispatchTaskCategory;
  createdAt: string;
  updatedAt?: string;
  requiresHumanConfirmation: boolean;
  confirmationReason?: string;
  memoryContextSummary?: string;
  replyChannel?: DispatchReplyChannel;
  threadId?: string;
  confirmedBy?: string;
  confirmedAt?: string;
  cancelledAt?: string;
  completedAt?: string;
  artifact?: DispatchTaskArtifact;
}

export interface DispatchThreadRequest {
  taskId?: string;
  prompt: string;
  workspacePath: string;
  worktreePath?: string;
  branchName?: string;
  callerKind: DispatchCallerKind;
  taskCategory?: DispatchTaskCategory;
  provider?: string;
  modelId?: string;
  reasoningEffort?: DispatchReasoningEffort;
  explicitAntigravityRequested?: boolean;
  memoryContextSummary?: string;
  replyChannel?: DispatchReplyChannel;
  threadId?: string;
  callerScope?: string;
  ownerVerified?: boolean;
  probeSnapshot?: Partial<
    Pick<
      PrismuxProviderProbeSnapshot,
      "providerId" | "authMode" | "authSource" | "authLabel" | "endpoint"
    >
  >;
  metadata?: Record<string, unknown>;
}

export interface DispatchThreadResponse {
  ok: true;
  decision: AntigravityGuardDecision;
  envelope: PrismuxDispatchEnvelope;
  deliveredToListeners: number;
  queuedForRenderer: boolean;
}

export interface DispatchConfirmRequest {
  confirmedBy: string;
}

export interface DispatchConfirmResponse {
  ok: true;
  taskId: string;
  envelope: PrismuxDispatchEnvelope;
}

export interface DispatchCancelRequest {
  reason?: string;
}

export interface DispatchCancelResponse {
  ok: true;
  taskId: string;
  envelope: PrismuxDispatchEnvelope;
}

export interface DispatchCompleteRequest {
  threadId?: string;
  workspacePath?: string;
  finalAssistantText?: string;
  modifiedFiles?: string[];
  diffStats?: DispatchArtifactDiffStats;
  branchName?: string;
  commitSha?: string;
  testPassed?: boolean;
  baseRef?: string;
  skipGitInspection?: boolean;
  callbackTargetProvider?: string;
  humanConfirmed?: boolean;
}

export interface DispatchCompleteResponse {
  ok: true;
  taskId: string;
  envelope: PrismuxDispatchEnvelope;
  artifact: DispatchTaskArtifact;
  directReplyText: string;
}

export interface DispatchTaskListResponse {
  ok: true;
  tasks: PrismuxDispatchEnvelope[];
  total: number;
  awaitingConfirmationCount: number;
}

export type DispatchSseEventName =
  | "connected"
  | "dispatch_thread"
  | "dispatch_confirmed"
  | "dispatch_cancelled"
  | "dispatch_completed";

export function isDispatchCallerKind(value: unknown): value is DispatchCallerKind {
  return typeof value === "string" && (DISPATCH_CALLER_KINDS as readonly string[]).includes(value);
}

export function isDispatchTaskCategory(value: unknown): value is DispatchTaskCategory {
  return (
    typeof value === "string" && (DISPATCH_TASK_CATEGORIES as readonly string[]).includes(value)
  );
}

export function isDispatchReasoningEffort(value: unknown): value is DispatchReasoningEffort {
  return (
    typeof value === "string" && (DISPATCH_REASONING_EFFORTS as readonly string[]).includes(value)
  );
}

const ANTIGRAVITY_PROVIDER_RE =
  /^(?:antigravity(?:[-_:\s].*)?|agy(?:[-_:\s].*)?|google[-_\s]?antigravity|personal[-_\s]?(?:antigravity|agy))$/i;

/**
 * Identifies whether a provider string refers to personal Antigravity (AGY).
 * Note: standalone Gemini API (`gemini`, `gemini-api`) is explicitly NOT personal Antigravity.
 */
export function isAntigravityProvider(provider: unknown): boolean {
  if (typeof provider !== "string") {
    return false;
  }
  const normalized = provider.trim().toLowerCase();
  if (normalized.length === 0) {
    return false;
  }
  return ANTIGRAVITY_PROVIDER_RE.test(normalized);
}

const ANTIGRAVITY_FIRST_PARTY_MODEL_RE =
  /^(?:(?:google|models|antigravity)[/:])?(?:gemini|gemma)(?:$|[-_./:\s])|^orchestrator(?:$|[-_./:\s(])|^antigravity(?:$|[-_./:\s])/i;

/**
 * Returns `true` when `modelId` identifies a third-party non-Gemini model bundled inside
 * Google Antigravity (e.g. `claude-opus-5-5-high`, `claude-sonnet-5-5-medium`, `gpt-oss-*`).
 *
 * Under the 2026-12-01 Antigravity Section 6 terms, Google first-party Gemini models are
 * permitted across any third-party ACP client, whereas bundled third-party models (such as
 * Claude) are restricted to designated partner editors (JetBrains, Zed, Xcode, etc.).
 * Empty / placeholder defaults (`""`, `"default"`, `"auto"`, `"antigravity-default"`) resolve
 * to Antigravity's native Gemini default and return `false`.
 */
export function isAntigravityThirdPartyModel(modelId: unknown): boolean {
  if (typeof modelId !== "string") {
    return false;
  }
  const normalized = modelId.trim().toLowerCase();
  if (
    normalized.length === 0 ||
    normalized === "default" ||
    normalized === "auto" ||
    normalized === "antigravity-default" ||
    normalized === "antigravity-commander"
  ) {
    return false;
  }
  return !ANTIGRAVITY_FIRST_PARTY_MODEL_RE.test(normalized);
}
