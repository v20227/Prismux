import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { lstat as lstatAsync, readdir as readdirAsync, rm as rmAsync } from "node:fs/promises";
import net from "node:net";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import process from "node:process";
import { StringDecoder } from "node:string_decoder";
import tls from "node:tls";
import { promisify } from "node:util";
import {
  DocumentCollector,
  ForwardIdentityGuard,
  type CollectorChunk,
  type MemoryStore,
} from "@prismux/memory-core";
import {
  BRAND,
  CANONICAL_PROVIDER_DISPLAY_NAMES,
  isAntigravityProvider,
  type DispatchCallerKind,
  type DispatchReasoningEffort,
  type DispatchTaskArtifact,
  type InboundMediaAttachment,
  type IslandHookEvent,
  type MemoryNamespace,
  type MemoryQueryHit,
  type PrismuxDispatchEnvelope,
} from "@prismux/protocol";
import { ArtifactResultBackdoor } from "../dispatch/ArtifactResultBackdoor.js";
import type { DesktopIpcDispatchHub } from "../dispatch/DesktopIpcDispatchHub.js";
import {
  TaskDispatchRouter,
  detectExplicitAntigravityPrompt,
} from "../dispatch/TaskDispatchRouter.js";
import {
  AntigravityGuardDeniedError,
  AntigravityPolicyGuard,
} from "../security/AntigravityPolicyGuard.js";
import {
  HandoffEngine,
  isToolAllowedInDialMode,
  type HandoffExecutionResult,
  type HandoffTranscriptMessage,
} from "../handoff/HandoffEngine.js";
import {
  LifecycleHookBus,
  registerCredentialAccessGuard,
  splitCommandLine,
  type HookDispatchResult,
} from "../hooks/LifecycleHookBus.js";
import {
  WorktreeSandbox,
  type SandboxEgressProxy,
  type SandboxIsolationSpec,
  type WorktreeSandboxPolicy,
} from "../sandbox/WorktreeSandbox.js";
import { sanitizeChildEnv } from "../core/CoreServerSupervisor.js";
import {
  findPackagedAntigravityCli,
  getDefaultCliExtraDirs,
} from "../system/CliBinaryDiscovery.js";
import {
  buildSafeCliSpawnSpec,
  decodeWindowsProcessOutput,
  findExecutableOnPath,
} from "../system/WindowsEnvRefresh.js";

const execFileAsync = promisify(execFile);

export const OVERNIGHT_FACTORY_MILESTONE = "M5" as const;
export const DEFAULT_STALE_FACTORY_WORKTREE_AGE_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_FACTORY_WORKTREE_SWEEP_INTERVAL_MS = 6 * 60 * 60 * 1000;

export interface StaleFactoryWorktreesSweepResult {
  scannedDir: string;
  scannedDirs?: string[];
  removedPaths: string[];
  freedBytes: number;
  errors: string[];
}

async function computeEntryBytesSafe(targetPath: string, depth = 0): Promise<number> {
  if (depth > 12) return 0;
  try {
    const st = await lstatAsync(targetPath);
    if (st.isSymbolicLink()) return 0;
    if (st.isFile()) return st.size;
    if (!st.isDirectory()) return 0;
    const entries = await readdirAsync(targetPath);
    let total = 0;
    for (const entry of entries) {
      total += await computeEntryBytesSafe(join(targetPath, entry), depth + 1);
    }
    return total;
  } catch {
    return 0;
  }
}

type FactoryWorktreeLocationMode = "project-sibling" | "project-inside" | "prismux-home" | "custom";

function readPrismuxWorktreeSettings(): {
  readonly mode: FactoryWorktreeLocationMode;
  readonly customDir: string;
} {
  const home = homedir();
  const prismuxHome = process.env["PRISMUX_HOME"]?.trim() || join(home, `.${BRAND.appSlug}`);
  for (const candidate of [
    join(prismuxHome, "userdata", "settings.json"),
    join(prismuxHome, "dev", "settings.json"),
  ]) {
    if (!existsSync(candidate)) continue;
    try {
      const parsed = JSON.parse(readFileSync(candidate, "utf8")) as Record<string, unknown>;
      const rawDir =
        typeof parsed["worktreesDirectory"] === "string" ? parsed["worktreesDirectory"].trim() : "";
      const rawMode = parsed["worktreeLocationMode"];
      const validMode =
        rawMode === "project-sibling" ||
        rawMode === "project-inside" ||
        rawMode === "prismux-home" ||
        rawMode === "custom"
          ? rawMode
          : null;
      return {
        mode: validMode ?? (rawDir !== "" ? "custom" : "project-sibling"),
        customDir: rawDir,
      };
    } catch {
      // Ignore unreadable settings and try fallback.
    }
  }
  return { mode: "project-sibling", customDir: "" };
}

function ensureInsideFactoryGitExclude(repoPath: string): void {
  const gitEntry = join(repoPath, ".git");
  const excludePath = join(gitEntry, "info", "exclude");
  try {
    if (!existsSync(gitEntry)) return;
    const existing = existsSync(excludePath) ? readFileSync(excludePath, "utf8") : "";
    const lines = existing.split(/\r?\n/).map((line) => line.trim());
    if (
      lines.includes("/.prismux/worktrees/") ||
      lines.includes(".prismux/worktrees/") ||
      lines.includes(".prismux/worktrees")
    ) {
      return;
    }
    mkdirSync(dirname(excludePath), { recursive: true });
    const prefix = existing.length === 0 || existing.endsWith("\n") ? existing : `${existing}\n`;
    writeFileSync(
      excludePath,
      `${prefix}# Prismux managed worktrees\n/.prismux/worktrees/\n`,
      "utf8",
    );
  } catch {
    // Best-effort local exclude write.
  }
}

/** Resolves the factory worktree parent folder aligned with ServerSettings worktreeLocationMode. */
export function resolveFactoryWorktreeRootForRepo(repoPath: string): string {
  const resolvedRepo = resolve(repoPath);
  const repoName = basename(resolvedRepo) || "workspace";
  const repoParent = dirname(resolvedRepo);
  const home = homedir();
  const prismuxHome = process.env["PRISMUX_HOME"]?.trim() || join(home, `.${BRAND.appSlug}`);
  const defaultHomeWorktrees = join(prismuxHome, "worktrees");
  const { mode, customDir } = readPrismuxWorktreeSettings();

  if (mode === "custom" && customDir !== "") {
    const expanded =
      customDir.startsWith("~/") || customDir.startsWith("~\\")
        ? join(home, customDir.slice(2))
        : customDir === "~"
          ? home
          : customDir;
    if (isAbsolute(expanded)) {
      const resolvedCustom = resolve(expanded);
      if (dirname(resolvedCustom) !== resolvedCustom) {
        return join(resolvedCustom, repoName, "factory-jobs");
      }
    }
  }
  if (mode === "prismux-home") {
    return join(defaultHomeWorktrees, repoName, "factory-jobs");
  }
  if (mode === "project-inside" && repoParent !== resolvedRepo) {
    ensureInsideFactoryGitExclude(resolvedRepo);
    return join(resolvedRepo, ".prismux", "worktrees", "factory-jobs");
  }
  if (repoParent && repoParent !== resolvedRepo) {
    return join(repoParent, ".prismux-worktrees", repoName, "factory-jobs");
  }
  return join(defaultHomeWorktrees, repoName, "factory-jobs");
}

/**
 * Sweeps crashed factory worktree directories older than `maxAgeMs` (default 24h)
 * across the base temp dir and any resolved `factory-jobs` roots without following symlinks.
 */
export async function sweepStaleFactoryWorktrees(
  options: {
    baseDir?: string;
    extraDirs?: readonly string[];
    maxAgeMs?: number;
    nowMs?: number;
  } = {},
): Promise<StaleFactoryWorktreesSweepResult> {
  const baseDir = resolve(options.baseDir ?? join(tmpdir(), `${BRAND.appSlug}-factory-worktrees`));
  const maxAgeMs = Math.max(0, options.maxAgeMs ?? DEFAULT_STALE_FACTORY_WORKTREE_AGE_MS);
  const nowMs = options.nowMs ?? Date.now();
  const removedPaths: string[] = [];
  const errors: string[] = [];
  let freedBytes = 0;

  const seenDirs = new Set<string>();
  const dirsToScan: string[] = [];
  for (const rawDir of [baseDir, ...(options.extraDirs ?? [])]) {
    const resolvedDir = resolve(rawDir);
    const key = process.platform === "win32" ? resolvedDir.toLowerCase() : resolvedDir;
    if (seenDirs.has(key)) continue;
    seenDirs.add(key);
    dirsToScan.push(resolvedDir);
  }

  for (const scanDir of dirsToScan) {
    let entries: string[];
    try {
      entries = await readdirAsync(scanDir);
    } catch {
      continue;
    }

    for (const name of entries) {
      const fullPath = join(scanDir, name);
      try {
        const st = await lstatAsync(fullPath);
        if (st.isSymbolicLink()) {
          continue;
        }
        if (nowMs - st.mtimeMs < maxAgeMs) {
          continue;
        }
        const bytes = st.isDirectory() ? await computeEntryBytesSafe(fullPath) : st.size;
        await rmAsync(fullPath, { recursive: true, force: true });
        removedPaths.push(fullPath);
        freedBytes += bytes;
      } catch (err) {
        errors.push(`${fullPath}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  return { scannedDir: baseDir, scannedDirs: dirsToScan, removedPaths, freedBytes, errors };
}

/** Discovers existing `factory-jobs` directories under Prismux's configured worktree roots. */
async function discoverConfiguredFactoryJobDirs(repoPaths: Iterable<string>): Promise<string[]> {
  const dirs = new Set<string>();
  for (const repoPath of repoPaths) {
    if (repoPath.trim().length > 0) {
      dirs.add(resolveFactoryWorktreeRootForRepo(repoPath));
    }
  }
  const home = homedir();
  const prismuxHome = process.env["PRISMUX_HOME"]?.trim() || join(home, `.${BRAND.appSlug}`);
  const rootsToProbe = [join(prismuxHome, "worktrees")];
  const { mode, customDir } = readPrismuxWorktreeSettings();
  if (mode === "custom" && customDir !== "") {
    const expanded =
      customDir.startsWith("~/") || customDir.startsWith("~\\")
        ? join(home, customDir.slice(2))
        : customDir === "~"
          ? home
          : customDir;
    if (isAbsolute(expanded)) {
      rootsToProbe.push(resolve(expanded));
    }
  }
  for (const root of rootsToProbe) {
    let repoDirs: string[];
    try {
      repoDirs = await readdirAsync(root);
    } catch {
      continue;
    }
    for (const entry of repoDirs) {
      const candidate = join(root, entry, "factory-jobs");
      if (existsSync(candidate)) {
        dirs.add(candidate);
      }
    }
  }
  return [...dirs];
}

export type FactoryInboundMode = "gmail-oauth2" | "imap";

export type FactoryStage =
  | "stage_a_handoff"
  | "stage_b_worktree_code"
  | "stage_c_oracle_review"
  | "stage_d_morning_report";

export type OvernightExecutionStage =
  | "queued"
  | "preparing_worktree"
  | "running_agent"
  | "verifying"
  | "reporting"
  | "completed"
  | "failed"
  | "cancelled";

export interface OvernightProgressEvent {
  stage: OvernightExecutionStage;
  level?: "info" | "warn" | "error";
  message: string;
  detail?: string;
  branchName?: string;
  worktreePath?: string;
}

export class OvernightTaskCancelledError extends Error {
  readonly code = "OVERNIGHT_TASK_CANCELLED" as const;

  constructor(message = "夜间工场任务已取消。") {
    super(message);
    this.name = "OvernightTaskCancelledError";
  }
}

export const FACTORY_STAGES: readonly FactoryStage[] = [
  "stage_a_handoff",
  "stage_b_worktree_code",
  "stage_c_oracle_review",
  "stage_d_morning_report",
] as const;

export interface FactoryInboundConfig {
  mode: FactoryInboundMode;
  matchAliasOrTag: string;
  pollIntervalMs: number;
}

export interface InboundEmailMessage {
  messageId: string;
  from: string;
  to: string[];
  cc?: string[];
  subject: string;
  textBody?: string;
  htmlBody?: string;
  attachments?: InboundMediaAttachment[];
  rawRfc822?: string;
  labels?: string[];
  receivedAt?: number;
  historyId?: string;
  uid?: number;
}

export interface MailInboundPollResult {
  messages: InboundEmailMessage[];
  nextCursor?: string;
}

export interface MailInboundAdapter {
  readonly mode: FactoryInboundMode;
  pollIncremental(cursor?: string): Promise<MailInboundPollResult>;
  startIdle?(
    onMessage: (message: InboundEmailMessage) => Promise<void> | void,
  ): Promise<() => Promise<void> | void>;
  acknowledgeProcessed?(messageId: string): Promise<void>;
}

export interface OutboundMailPayload {
  to: string[];
  cc?: string[];
  subject: string;
  html: string;
  text?: string;
  inReplyTo?: string;
  references?: string[];
  threadId?: string;
}

export interface OutboundMailReceipt {
  messageId: string;
  acceptedAt: number;
  provider: string;
}

export interface OutboundMailer {
  send(payload: OutboundMailPayload): Promise<OutboundMailReceipt>;
}

export interface MorningReportTokenStats {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
  model?: string;
  provider?: string;
}

export interface FactoryChangedFileStat {
  path: string;
  status: "added" | "modified" | "deleted" | "renamed";
  additions: number;
  deletions: number;
}

export interface FactoryCommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  combinedOutput: string;
}

export type OvernightSecretaryBrain = "gemini-api" | "codex" | "claude-code" | "antigravity";

export interface FactoryMorningReport {
  jobId: string;
  threadId: string;
  branchName: string;
  summary: string;
  changedFilesCount: number;
  reviewComments: string[];
  deepLink: string;
  emailSubject?: string;
  repoName?: string;
  commitSha?: string;
  changedFiles?: FactoryChangedFileStat[];
  diff?: string;
  testCommand?: string;
  testOutput?: string;
  testPassed?: boolean;
  tokenStats?: MorningReportTokenStats;
  artifact?: DispatchTaskArtifact;
  oracleReviewSkipped?: boolean;
  completedAt?: number;
  durationMs?: number;
}

export interface FactoryRepoTarget {
  repoPath: string;
  repoSlug?: string;
  workspaceNamespace?: MemoryNamespace;
  testCommand: string;
  baseBranch?: string;
}

export interface CodingAgentExecutionContext {
  jobId: string;
  threadId: string;
  attempt: number;
  maxAttempts: number;
  worktreePath: string;
  branchName: string;
  handoff: HandoffExecutionResult;
  memoryHits: MemoryQueryHit[];
  email: InboundEmailMessage;
  cleanedEmailText: string;
  testCommand: string;
  lastTestFailure?: string;
  routedProvider?: string;
  routedModelId?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  onLog?: (message: string, level?: "info" | "warn" | "error") => void;
  sandbox: WorktreeSandbox;
  sandboxPolicy: WorktreeSandboxPolicy;
  isolationSpec: SandboxIsolationSpec;
  hookBus: LifecycleHookBus;
  tools: {
    readFile: (filePath: string) => Promise<string>;
    writeFile: (filePath: string, content: string) => Promise<string>;
    assertWriteAllowed: (filePath: string) => void;
    isWriteAllowed: (filePath: string) => boolean;
    runCommand: (command: string) => Promise<FactoryCommandResult>;
  };
}

export interface CodingAgentExecutionResult {
  summary?: string;
  modifiedFiles?: string[];
  notes?: string;
  tokenStats?: Partial<MorningReportTokenStats>;
}

export type CodingAgentExecutor = (
  context: CodingAgentExecutionContext,
) => Promise<CodingAgentExecutionResult | void>;

export interface OracleReviewContext {
  jobId: string;
  reviewThreadId: string;
  codingThreadId: string;
  branchName: string;
  worktreePath: string;
  diff: string;
  changedFiles: FactoryChangedFileStat[];
  testCommand: string;
  testOutput: string;
  testPassed: boolean;
  handoff: HandoffExecutionResult;
  heuristicFindings: string[];
  assertReadOnlyTool: (toolName: string) => void;
}

export interface OracleReviewResult {
  comments: string[];
  tokenStats?: Partial<MorningReportTokenStats>;
}

export type OracleReviewer = (
  context: OracleReviewContext,
) => Promise<string[] | OracleReviewResult>;

export interface FactoryPluginNotification {
  jobId: string;
  threadId: string;
  branchName: string;
  title: string;
  summary: string;
  changedFilesCount: number;
  testPassed: boolean;
  reviewComments: string[];
  deepLink: string;
  estimatedCostUsd: number;
  totalTokens: number;
  islandCard: IslandHookEvent;
  shortMessage: string;
}

export interface OvernightFactoryOptions extends Partial<FactoryInboundConfig> {
  memoryStore?: MemoryStore;
  handoffEngine?: HandoffEngine;
  hookBus?: LifecycleHookBus;
  sandbox?: WorktreeSandbox;
  policyGuard?: AntigravityPolicyGuard;
  dispatchRouter?: TaskDispatchRouter;
  artifactBackdoor?: ArtifactResultBackdoor;
  dispatchHub?: DesktopIpcDispatchHub;
  callerKind?: DispatchCallerKind;
  agentProvider?: string;
  agentModel?: string;
  reasoningEffort?: DispatchReasoningEffort;
  secretaryBrain?: OvernightSecretaryBrain;
  enableOracleReview?: boolean;
  outboundMailer?: OutboundMailer;
  codingExecutor?: CodingAgentExecutor;
  oracleReviewer?: OracleReviewer;
  onNotifyPlugins?: (notification: FactoryPluginNotification) => Promise<void> | void;
  repos?: Record<string, FactoryRepoTarget>;
  defaultRepoTarget?: FactoryRepoTarget;
  worktreeBaseDir?: string;
  writableTempDirs?: string[];
  egressEnabled?: boolean;
  allowedDomains?: string[];
  maxSelfHealAttempts?: number;
  cleanupWorktree?: boolean;
  testTimeoutMs?: number;
  agentTimeoutMs?: number;
  /** Total Stage B wall-clock budget across all attempts and test runs. */
  taskDeadlineMs?: number;
  ownerVerified?: boolean;
  machineId?: string;
  now?: () => number;
}

export interface FactoryRunOptions {
  repoTarget?: FactoryRepoTarget;
  worktreePath?: string;
  writableTempDirs?: string[];
  egressEnabled?: boolean;
  allowedDomains?: string[];
  maxSelfHealAttempts?: number;
  cleanupWorktree?: boolean;
  testTimeoutMs?: number;
  agentTimeoutMs?: number;
  /** Total Stage B wall-clock budget across all attempts and test runs. */
  taskDeadlineMs?: number;
  ownerVerified?: boolean;
  callerKind?: DispatchCallerKind;
  agentProvider?: string;
  agentModel?: string;
  reasoningEffort?: DispatchReasoningEffort;
  secretaryBrain?: OvernightSecretaryBrain;
  enableOracleReview?: boolean;
  codingExecutor?: CodingAgentExecutor;
  oracleReviewer?: OracleReviewer;
  outboundMailer?: OutboundMailer;
  onNotifyPlugins?: (notification: FactoryPluginNotification) => Promise<void> | void;
  reportRecipient?: string;
  ignoreTriggerCheck?: boolean;
  allowNoFileChanges?: boolean;
  signal?: AbortSignal;
  onProgress?: (event: OvernightProgressEvent) => void;
}

export interface FactoryPipelineResult {
  status: "completed" | "awaiting_human_confirmation" | "skipped_unmatched" | "skipped_duplicate";
  jobId: string;
  messageId: string;
  threadId: string;
  codingThreadId?: string;
  reviewThreadId?: string;
  branchName?: string;
  baseBranch?: string;
  baseCommitSha?: string;
  commitSha?: string;
  worktreePath?: string;
  worktreeCleaned: boolean;
  cleanedEmailText?: string;
  memoryContext: MemoryQueryHit[];
  handoff?: HandoffExecutionResult;
  diff?: string;
  changedFiles: FactoryChangedFileStat[];
  testCommand?: string;
  testOutput?: string;
  testPassed?: boolean;
  selfHealAttempts?: number;
  reviewComments: string[];
  stopHookResult?: HookDispatchResult;
  tokenStats?: MorningReportTokenStats;
  report?: FactoryMorningReport;
  reportHtml?: string;
  mailReceipt?: OutboundMailReceipt;
  notification?: FactoryPluginNotification;
  deepLink?: string;
  requiresHumanConfirmation?: boolean;
  dispatchEnvelope?: PrismuxDispatchEnvelope;
  artifact?: DispatchTaskArtifact;
  oracleReviewSkipped?: boolean;
  routedProvider?: string;
  routedModelId?: string;
  routedReasoningEffort?: DispatchReasoningEffort;
  secretaryBrain?: OvernightSecretaryBrain;
}

export function buildReviewDeepLink(threadId: string): string {
  return `${BRAND.uriScheme}://review/${encodeURIComponent(threadId)}`;
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function sanitizeDeepLinkUrl(rawUrl: string, fallbackThreadId: string): string {
  const trimmed = rawUrl.trim();
  const expectedPrefix = `${BRAND.uriScheme}://`;
  if (trimmed.toLowerCase().startsWith(expectedPrefix.toLowerCase())) {
    return trimmed;
  }
  return buildReviewDeepLink(fallbackThreadId);
}

function normalizeMessageId(rawId: string): string {
  return rawId.trim().replace(/^<|>$/g, "").toLowerCase();
}

function normalizeAddressList(raw: string | readonly string[] | undefined): string[] {
  if (raw === undefined) {
    return [];
  }
  if (typeof raw === "string") {
    return raw
      .split(",")
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
  }
  return raw.map((item) => item.trim()).filter((item) => item.length > 0);
}

function extractEmailAddressOnly(raw: string): string {
  const angleMatch = /<([^<>]+)>/.exec(raw);
  return (angleMatch?.[1] ?? raw).trim();
}

function hasPlusAliasInRecipient(recipient: string, aliasToken: string): boolean {
  const address = extractEmailAddressOnly(recipient).toLowerCase();
  const atIndex = address.indexOf("@");
  const localPart = atIndex >= 0 ? address.slice(0, atIndex) : address;
  const normalizedAlias = aliasToken.startsWith("+") ? aliasToken : `+${aliasToken}`;
  const escaped = normalizedAlias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const regex = new RegExp(`${escaped}(?=$|[+.])`, "i");
  return regex.test(localPart);
}

/**
 * Checks whether an inbound email matches the Overnight Factory triggers:
 * - Recipient (`to` / `cc`) contains `+factory` plus-addressing alias
 * - Subject or labels contain `#factory` or `[Idea]` (case-insensitive)
 * - Or matches an explicit custom `matchAliasOrTag`
 */
export function matchesFactoryTrigger(
  email: InboundEmailMessage,
  matchAliasOrTag?: string,
): boolean {
  const recipients = [...normalizeAddressList(email.to), ...normalizeAddressList(email.cc)];
  const labels = (email.labels ?? []).map((label) => label.trim());
  const subject = email.subject ?? "";

  if (recipients.some((addr) => hasPlusAliasInRecipient(addr, "+factory"))) {
    return true;
  }

  const tagPattern = /#factory(?=$|[^a-z0-9_-])|\[idea\]/i;
  if (tagPattern.test(subject)) {
    return true;
  }

  if (
    labels.some((label) => {
      const lower = label.toLowerCase();
      return (
        lower === "factory" ||
        lower === "#factory" ||
        lower === "idea" ||
        lower === "[idea]" ||
        tagPattern.test(label)
      );
    })
  ) {
    return true;
  }

  const custom = matchAliasOrTag?.trim();
  if (custom !== undefined && custom.length > 0) {
    const customLower = custom.toLowerCase();
    if (customLower.startsWith("+")) {
      if (recipients.some((addr) => hasPlusAliasInRecipient(addr, customLower))) {
        return true;
      }
    } else {
      if (subject.toLowerCase().includes(customLower)) {
        return true;
      }
      if (labels.some((label) => label.toLowerCase().includes(customLower))) {
        return true;
      }
      if (recipients.some((addr) => addr.toLowerCase().includes(customLower))) {
        return true;
      }
    }
  }

  return false;
}

function sanitizeSlugComponent(raw: string, maxLength = 36): string {
  const ascii = raw
    .toLowerCase()
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/#[a-z0-9_-]+/gi, " ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");

  let trimmed = ascii.slice(0, maxLength).replace(/-+$/g, "");
  if (trimmed.endsWith(".lock")) {
    trimmed = trimmed.slice(0, -5).replace(/-+$/g, "");
  }
  return trimmed;
}

export function buildFactoryBranchName(subject: string, timestampMs: number = Date.now()): string {
  const date = new Date(timestampMs);
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const dd = String(date.getDate()).padStart(2, "0");
  const mmdd = `${mm}${dd}`;

  const cleanedSlug = sanitizeSlugComponent(subject, 36);
  const shortHash = createHash("sha256")
    .update(subject || String(timestampMs))
    .digest("hex")
    .slice(0, 8);
  const slug = cleanedSlug.length >= 2 ? cleanedSlug : `idea-${shortHash}`;
  return `factory/${mmdd}-${slug}`;
}

function extractSearchKeywords(subject: string, body: string, repoSlug: string): string {
  const stopWords = new Set<string>([
    "the",
    "and",
    "for",
    "with",
    "that",
    "this",
    "from",
    "into",
    "have",
    "will",
    "please",
    "idea",
    "factory",
    "subject",
    "fix",
    "add",
  ]);

  const rawText = `${repoSlug} ${subject} ${body}`
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/#[a-z0-9_-]+/gi, " ");

  const tokens = rawText
    .split(/[^a-zA-Z0-9_\u4e00-\u9fff-]+/)
    .map((t) => t.trim())
    .filter((t) => [...t].length >= 3)
    .filter((t) => !stopWords.has(t.toLowerCase()));

  const unique: string[] = [];
  const seen = new Set<string>();
  for (const token of tokens) {
    const key = token.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    unique.push(token);
    if (unique.length >= 8) {
      break;
    }
  }

  if (unique.length === 0) {
    return `${repoSlug} architecture`.trim();
  }
  return unique.join(" ");
}

function extractDirective(text: string, key: string): string | undefined {
  const regex = new RegExp(`^(?:[-*]\\s*)?${key}\\s*[:：]\\s*(.+)$`, "im");
  const match = regex.exec(text);
  return match?.[1]?.trim();
}

function extractSummarySentence(
  explicitSummary: string | undefined,
  handoff: HandoffExecutionResult,
  changedFiles: ReadonlyArray<FactoryChangedFileStat>,
  testPassed: boolean,
): string {
  if (explicitSummary !== undefined && explicitSummary.trim().length > 0) {
    return explicitSummary.trim();
  }
  const fileCount = changedFiles.length;
  const totalAdd = changedFiles.reduce((acc, f) => acc + f.additions, 0);
  const totalDel = changedFiles.reduce((acc, f) => acc + f.deletions, 0);
  const statusTag = testPassed ? "单测全绿通过" : "单测未通过";
  return `${handoff.summary.goal}（共变更 ${fileCount} 个文件，+${totalAdd}/-${totalDel} 行，${statusTag}）`;
}

/**
 * Built-in static risk analyzer for Stage C read-only Oracle review.
 * Inspects added diff lines for potential unhandled errors, hardcoded secrets,
 * debug statements, dangerous execution primitives, and test coverage gaps.
 */
export function analyzeDiffStaticRisks(
  diff: string,
  changedFiles: ReadonlyArray<FactoryChangedFileStat>,
  testPassed: boolean,
): string[] {
  const findings: string[] = [];
  const lines = diff.split(/\r?\n/);

  let currentFile = "";
  let hasCredentialRisk = false;
  let hasEmptyCatch = false;
  let hasDebugStatement = false;
  let hasDangerousPrimitive = false;
  let hasNullAssertionOrAny = false;

  for (const rawLine of lines) {
    if (rawLine.startsWith("+++ b/")) {
      currentFile = rawLine.slice(6).trim();
      continue;
    }
    if (!rawLine.startsWith("+") || rawLine.startsWith("+++")) {
      continue;
    }
    const added = rawLine.slice(1);

    if (
      !hasCredentialRisk &&
      /(?:api[_-]?key|secret|password|token|private[_-]?key)\s*[:=]\s*["'`][^"'`\s]{8,}["'`]|-----BEGIN [A-Z ]*PRIVATE KEY-----|sk-[a-zA-Z0-9]{16,}|ghp_[a-zA-Z0-9]{20,}/i.test(
        added,
      )
    ) {
      hasCredentialRisk = true;
      findings.push(
        `[Security] 疑似在 ${currentFile || "变更代码"} 中包含硬编码凭据或敏感密钥字面量，请确认并改用加密存储/环境变量。`,
      );
    }

    if (
      !hasEmptyCatch &&
      (/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(added) ||
        /\.catch\(\s*\(\s*\)\s*=>\s*\{\s*\}\s*\)/.test(added))
    ) {
      hasEmptyCatch = true;
      findings.push(
        `[Reliability] 在 ${currentFile || "变更代码"} 发现空 catch 吞没异常块，建议记录错误上下文或显式向上传递。`,
      );
    }

    if (
      !hasDebugStatement &&
      /\b(?:console\.log|console\.debug|debugger)\b|\/\/\s*(?:TODO|FIXME|XXX)\b/i.test(added) &&
      !/(?:^|\/)__tests__\/|\.test\.[cm]?[jt]sx?$/i.test(currentFile)
    ) {
      hasDebugStatement = true;
      findings.push(
        `[Hygiene] 在 ${currentFile || "变更代码"} 检测到调试语句或未清理的 TODO/FIXME 标记。`,
      );
    }

    if (
      !hasDangerousPrimitive &&
      /\b(?:eval|Function)\s*\(|shell\s*:\s*true|innerHTML\s*=/.test(added)
    ) {
      hasDangerousPrimitive = true;
      findings.push(
        `[Security] 在 ${currentFile || "变更代码"} 使用了潜在注入风险原语（eval / shell:true / innerHTML），请复核输入边界。`,
      );
    }

    if (!hasNullAssertionOrAny && /:\s*any\b|\bas\s+any\b/.test(added)) {
      hasNullAssertionOrAny = true;
      findings.push(
        `[Typing] 在 ${currentFile || "变更代码"} 引入了 \`any\` 宽松类型，建议收敛为显式接口或联合类型。`,
      );
    }
  }

  const touchedSource = changedFiles.some(
    (f) =>
      /\.[cm]?[jt]sx?$/i.test(f.path) &&
      !/(?:^|\/)(?:__tests__|tests)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(f.path),
  );
  const touchedTest = changedFiles.some((f) =>
    /(?:^|\/)(?:__tests__|tests)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(f.path),
  );

  if (touchedSource && !touchedTest) {
    findings.push(
      "[Coverage] 本次源码改动未附带测试文件变更，建议核对回归测试与边界用例是否充分。",
    );
  }

  if (!testPassed) {
    findings.push("[Tests] 验收测试尚未全部通过，合并前需人工排查失败用例。");
  }

  if (findings.length === 0) {
    findings.push(
      "[Review OK] 只读 Diff 静态审计未发现硬编码凭据、空异常吞没或遗留调试语句；测试全部通过，可审阅合并。",
    );
  }

  return findings;
}

const MAX_EMAIL_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_EMAIL_FILE_BYTES = 50 * 1024 * 1024;
const MAX_EMAIL_ATTACHMENTS = 16;

function decodeBase64UrlToBuffer(input: string): Buffer {
  const normalized = input.replaceAll("-", "+").replaceAll("_", "/").replace(/\s+/g, "");
  const padLen = (4 - (normalized.length % 4)) % 4;
  return Buffer.from(`${normalized}${"=".repeat(padLen)}`, "base64");
}

function decodeBase64Url(input: string): string {
  return decodeBase64UrlToBuffer(input).toString("utf8");
}

function decodeBytesWithCharset(bytes: Uint8Array, rawCharset?: string): string {
  const charset = (rawCharset ?? "utf-8")
    .trim()
    .replace(/^["']|["']$/g, "")
    .toLowerCase();
  const normalized =
    charset === "gb2312" || charset === "gbk" || charset === "cp936"
      ? "gb18030"
      : charset === "utf8"
        ? "utf-8"
        : charset || "utf-8";
  try {
    return new TextDecoder(normalized, { fatal: false }).decode(bytes);
  } catch {
    return Buffer.from(bytes).toString("utf8");
  }
}

function decodeQuotedPrintableBytes(raw: string): Buffer {
  const unfolded = raw.replace(/=\r?\n/g, "");
  const out: number[] = [];
  for (let i = 0; i < unfolded.length; i += 1) {
    const ch = unfolded[i]!;
    if (
      ch === "=" &&
      i + 2 < unfolded.length &&
      /^[0-9A-Fa-f]{2}$/.test(unfolded.slice(i + 1, i + 3))
    ) {
      out.push(Number.parseInt(unfolded.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      out.push(unfolded.charCodeAt(i) & 0xff);
    }
  }
  return Buffer.from(out);
}

/**
 * Decodes RFC 2047 encoded-word header values (e.g. `=?UTF-8?B?...?=` / `=?GB18030?Q?...?=`).
 */
export function decodeRfc2047EncodedWords(raw: string): string {
  if (!raw || !raw.includes("=?")) return raw;
  // Adjacent encoded words separated only by linear whitespace collapse their intervening space per RFC 2047 §6.2.
  const collapsed = raw.replace(/\?=\s+=\?/g, "?==?");
  return collapsed.replace(
    /=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/g,
    (full, charset: string, encoding: string, payload: string) => {
      try {
        if (encoding.toUpperCase() === "B") {
          const buf = Buffer.from(payload, "base64");
          return decodeBytesWithCharset(buf, charset);
        }
        const qBuf = decodeQuotedPrintableBytes(payload.replaceAll("_", " "));
        return decodeBytesWithCharset(qBuf, charset);
      } catch {
        return full;
      }
    },
  );
}

function extractHeaderParam(headerValue: string, paramName: string): string | undefined {
  // Check RFC 2231 extended syntax first: `filename*=UTF-8''%E4%B8%AD%E6%96%87.pdf`
  const extRe = new RegExp(`(?:^|;)\\s*${paramName}\\*\\s*=\\s*([^;\\r\\n]+)`, "i");
  const extMatch = extRe.exec(headerValue);
  if (extMatch?.[1]) {
    const rawVal = extMatch[1].trim().replace(/^["']|["']$/g, "");
    const parts = rawVal.split("'");
    if (parts.length >= 3) {
      const charset = parts[0] || "utf-8";
      const encoded = parts.slice(2).join("'");
      try {
        const pctBytes: number[] = [];
        for (let i = 0; i < encoded.length; i += 1) {
          if (
            encoded[i] === "%" &&
            i + 2 < encoded.length &&
            /^[0-9A-Fa-f]{2}$/.test(encoded.slice(i + 1, i + 3))
          ) {
            pctBytes.push(Number.parseInt(encoded.slice(i + 1, i + 3), 16));
            i += 2;
          } else {
            pctBytes.push(encoded.charCodeAt(i) & 0xff);
          }
        }
        return decodeBytesWithCharset(Uint8Array.from(pctBytes), charset);
      } catch {
        return encoded;
      }
    }
  }
  const plainRe = new RegExp(
    `(?:^|;)\\s*${paramName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^;\\s]+))`,
    "i",
  );
  const match = plainRe.exec(headerValue);
  const val = match?.[1] ?? match?.[2] ?? match?.[3];
  return val !== undefined ? decodeRfc2047EncodedWords(val.trim()) : undefined;
}

function decodeMimeTransferBytes(body: string, transferEncoding: string | undefined): Buffer {
  const enc = (transferEncoding ?? "").trim().toLowerCase();
  if (enc === "base64") {
    try {
      return Buffer.from(body.replace(/\s+/g, ""), "base64");
    } catch {
      return Buffer.from(body, "utf8");
    }
  }
  if (enc === "quoted-printable") {
    return decodeQuotedPrintableBytes(body);
  }
  return Buffer.from(body, "binary");
}

function stripQuotedPrintableOrBase64(
  body: string,
  transferEncoding: string | undefined,
  charset?: string,
): string {
  const enc = (transferEncoding ?? "").trim().toLowerCase();
  if (enc === "base64" || enc === "quoted-printable") {
    return decodeBytesWithCharset(decodeMimeTransferBytes(body, enc), charset);
  }
  return body;
}

function parseMimeHeaders(headerBlock: string): Map<string, string> {
  const unfoldedLines: string[] = [];
  for (const line of headerBlock.split("\n")) {
    if ((line.startsWith(" ") || line.startsWith("\t")) && unfoldedLines.length > 0) {
      const idx = unfoldedLines.length - 1;
      unfoldedLines[idx] = `${unfoldedLines[idx]} ${line.trim()}`;
    } else {
      unfoldedLines.push(line);
    }
  }

  const headers = new Map<string, string>();
  for (const line of unfoldedLines) {
    const colonIdx = line.indexOf(":");
    if (colonIdx <= 0) {
      continue;
    }
    const key = line.slice(0, colonIdx).trim().toLowerCase();
    const val = line.slice(colonIdx + 1).trim();
    if (!headers.has(key)) {
      headers.set(key, val);
    } else {
      headers.set(key, `${headers.get(key)}, ${val}`);
    }
  }
  return headers;
}

function inferEmailAttachmentKind(mimeType: string): InboundMediaAttachment["kind"] {
  const lower = mimeType.toLowerCase();
  if (lower.startsWith("image/")) return "image";
  if (lower.startsWith("video/")) return "video";
  if (lower.startsWith("audio/")) return "audio";
  return "file";
}

function parseMimeEntityRecursive(
  headers: Map<string, string>,
  rawBody: string,
  collector: {
    text?: string;
    html?: string;
    attachments: InboundMediaAttachment[];
  },
  depth = 0,
): void {
  if (depth > 8) return;
  const contentType = headers.get("content-type") ?? "text/plain; charset=utf-8";
  const mimeType = contentType.split(";")[0]?.trim().toLowerCase() || "text/plain";
  const transferEncoding = headers.get("content-transfer-encoding");
  const disposition = headers.get("content-disposition") ?? "";
  const contentId = headers.get("content-id")?.replace(/^<|>$/g, "").trim();

  if (mimeType.startsWith("multipart/")) {
    const boundary = extractHeaderParam(contentType, "boundary");
    if (!boundary) return;
    const delimiter = `--${boundary}`;
    const segments = rawBody.split(delimiter);
    for (let i = 1; i < segments.length; i += 1) {
      let part = segments[i]!;
      if (part.startsWith("--")) break; // closing boundary
      if (part.startsWith("\n")) part = part.slice(1);
      const trimmedEnd = part.replace(/\n$/, "");
      const sepIdx = trimmedEnd.indexOf("\n\n");
      if (sepIdx < 0) continue;
      const partHeaders = parseMimeHeaders(trimmedEnd.slice(0, sepIdx));
      const partBody = trimmedEnd.slice(sepIdx + 2);
      parseMimeEntityRecursive(partHeaders, partBody, collector, depth + 1);
    }
    return;
  }

  const filename =
    extractHeaderParam(disposition, "filename") ?? extractHeaderParam(contentType, "name");
  const isAttachmentDisposition = /^attachment\b/i.test(disposition.trim());
  const isInlineCidMedia =
    Boolean(contentId) &&
    (mimeType.startsWith("image/") ||
      mimeType.startsWith("video/") ||
      mimeType.startsWith("audio/"));
  const isBinaryPart = !mimeType.startsWith("text/") && mimeType !== "application/pgp-signature";

  if (isAttachmentDisposition || isInlineCidMedia || filename || isBinaryPart) {
    if (collector.attachments.length >= MAX_EMAIL_ATTACHMENTS) return;
    const bytes = decodeMimeTransferBytes(rawBody, transferEncoding);
    const kind = inferEmailAttachmentKind(mimeType);
    const maxBytes = kind === "image" ? MAX_EMAIL_IMAGE_BYTES : MAX_EMAIL_FILE_BYTES;
    if (bytes.byteLength === 0 || bytes.byteLength > maxBytes) return;
    const ext =
      mimeType
        .split("/")[1]
        ?.replace(/[^a-z0-9]/gi, "")
        .slice(0, 8) || "bin";
    const resolvedName =
      filename?.trim() ||
      (contentId
        ? `cid-${contentId.replace(/[^a-zA-Z0-9._-]/g, "_")}.${ext}`
        : `email-part-${collector.attachments.length + 1}.${ext}`);
    collector.attachments.push({
      kind,
      name: resolvedName,
      mimeType,
      sizeBytes: bytes.byteLength,
      base64: bytes.toString("base64"),
      ...(contentId ? { caption: `内嵌资源 cid:${contentId}` } : {}),
    });
    return;
  }

  const charset = extractHeaderParam(contentType, "charset");
  const decodedText = stripQuotedPrintableOrBase64(rawBody, transferEncoding, charset);
  if (mimeType === "text/plain" && collector.text === undefined) {
    collector.text = decodedText;
  } else if (mimeType === "text/html" && collector.html === undefined) {
    collector.html = decodedText;
  } else if (collector.text === undefined) {
    collector.text = decodedText;
  }
}

/**
 * Parses a raw RFC 822 / MIME email string (including nested `multipart/*`, RFC 2047 Chinese
 * headers/filenames, inline `cid:` images, and file attachments) into an `InboundEmailMessage`.
 */
export function parseRawRfc822Email(
  raw: string,
  metadata?: {
    uid?: number;
    labels?: string[];
    historyId?: string;
  },
): InboundEmailMessage {
  const normalized = raw.replace(/\r\n?/g, "\n");
  const separatorIdx = normalized.indexOf("\n\n");
  const headerBlock = separatorIdx >= 0 ? normalized.slice(0, separatorIdx) : normalized;
  const rawBody = separatorIdx >= 0 ? normalized.slice(separatorIdx + 2) : "";

  const headers = parseMimeHeaders(headerBlock);
  const collector: {
    text?: string;
    html?: string;
    attachments: InboundMediaAttachment[];
  } = { attachments: [] };
  parseMimeEntityRecursive(headers, rawBody, collector, 0);

  const dateHeader = headers.get("date");
  const parsedDate = dateHeader !== undefined ? Date.parse(dateHeader) : Number.NaN;

  const messageId =
    headers.get("message-id") ??
    `raw-${createHash("sha256").update(raw).digest("hex").slice(0, 12)}`;

  return {
    messageId,
    from: decodeRfc2047EncodedWords(headers.get("from") ?? ""),
    to: normalizeAddressList(headers.get("to")).map((addr) => decodeRfc2047EncodedWords(addr)),
    cc: normalizeAddressList(headers.get("cc")).map((addr) => decodeRfc2047EncodedWords(addr)),
    subject: decodeRfc2047EncodedWords(headers.get("subject") ?? ""),
    ...(collector.text !== undefined ? { textBody: collector.text } : {}),
    ...(collector.html !== undefined ? { htmlBody: collector.html } : {}),
    ...(collector.attachments.length > 0 ? { attachments: collector.attachments } : {}),
    rawRfc822: raw,
    ...(metadata?.labels !== undefined ? { labels: [...metadata.labels] } : {}),
    receivedAt: Number.isFinite(parsedDate) ? parsedDate : Date.now(),
    ...(metadata?.historyId !== undefined ? { historyId: metadata.historyId } : {}),
    ...(metadata?.uid !== undefined ? { uid: metadata.uid } : {}),
  };
}

interface GmailMessagePayloadPart {
  mimeType?: string;
  filename?: string;
  headers?: Array<{ name?: string; value?: string }>;
  body?: { data?: string; attachmentId?: string; size?: number };
  parts?: GmailMessagePayloadPart[];
}

interface GmailApiMessage {
  id?: string;
  historyId?: string;
  internalDate?: string;
  labelIds?: string[];
  payload?: GmailMessagePayloadPart;
}

interface PendingGmailAttachmentRef {
  readonly attachmentId?: string;
  readonly inlineData?: string;
  readonly filename: string;
  readonly mimeType: string;
  readonly sizeBytes?: number;
  readonly contentId?: string;
}

function extractGmailParts(
  part: GmailMessagePayloadPart | undefined,
  collector: {
    text?: string;
    html?: string;
    pendingAttachments: PendingGmailAttachmentRef[];
  },
): void {
  if (part === undefined) {
    return;
  }
  const mime = (part.mimeType ?? "").toLowerCase();
  const partHeaders = new Map<string, string>();
  for (const h of part.headers ?? []) {
    if (typeof h.name === "string" && typeof h.value === "string") {
      partHeaders.set(h.name.toLowerCase(), h.value);
    }
  }
  const contentId = partHeaders.get("content-id")?.replace(/^<|>$/g, "").trim();
  const filename =
    typeof part.filename === "string" ? decodeRfc2047EncodedWords(part.filename.trim()) : "";
  const isAttachmentPart =
    Boolean(part.body?.attachmentId) ||
    filename.length > 0 ||
    (Boolean(contentId) && !mime.startsWith("text/") && !mime.startsWith("multipart/"));

  if (isAttachmentPart && !mime.startsWith("multipart/")) {
    const ext =
      mime
        .split("/")[1]
        ?.replace(/[^a-z0-9]/gi, "")
        .slice(0, 8) || "bin";
    collector.pendingAttachments.push({
      ...(part.body?.attachmentId ? { attachmentId: part.body.attachmentId } : {}),
      ...(part.body?.data ? { inlineData: part.body.data } : {}),
      filename: filename || (contentId ? `cid-${contentId}.${ext}` : `gmail-attachment.${ext}`),
      mimeType: mime || "application/octet-stream",
      ...(typeof part.body?.size === "number" ? { sizeBytes: part.body.size } : {}),
      ...(contentId ? { contentId } : {}),
    });
  } else if (part.body?.data !== undefined) {
    const decoded = decodeBase64Url(part.body.data);
    if (mime === "text/plain" && collector.text === undefined) {
      collector.text = decoded;
    } else if (mime === "text/html" && collector.html === undefined) {
      collector.html = decoded;
    } else if (collector.text === undefined && !mime.startsWith("multipart/")) {
      collector.text = decoded;
    }
  }
  if (Array.isArray(part.parts)) {
    for (const child of part.parts) {
      extractGmailParts(child, collector);
    }
  }
}

async function convertGmailApiMessageWithAttachments(
  msg: GmailApiMessage,
  options?: {
    readonly apiBase?: string;
    readonly headers?: Record<string, string>;
    readonly fetchImpl?: typeof fetch;
  },
): Promise<InboundEmailMessage> {
  const headerMap = new Map<string, string>();
  for (const h of msg.payload?.headers ?? []) {
    if (typeof h.name === "string" && typeof h.value === "string") {
      headerMap.set(h.name.toLowerCase(), h.value);
    }
  }

  const bodies: {
    text?: string;
    html?: string;
    pendingAttachments: PendingGmailAttachmentRef[];
  } = { pendingAttachments: [] };
  extractGmailParts(msg.payload, bodies);

  const attachments: InboundMediaAttachment[] = [];
  for (const ref of bodies.pendingAttachments.slice(0, MAX_EMAIL_ATTACHMENTS)) {
    const kind = inferEmailAttachmentKind(ref.mimeType);
    const maxBytes = kind === "image" ? MAX_EMAIL_IMAGE_BYTES : MAX_EMAIL_FILE_BYTES;
    if (ref.sizeBytes !== undefined && ref.sizeBytes > maxBytes) {
      continue;
    }
    let buf: Buffer | null = null;
    if (ref.inlineData) {
      buf = decodeBase64UrlToBuffer(ref.inlineData);
    } else if (ref.attachmentId && msg.id && options?.apiBase && options.fetchImpl) {
      try {
        const attRes = await options.fetchImpl(
          `${options.apiBase}/users/me/messages/${encodeURIComponent(msg.id)}/attachments/${encodeURIComponent(ref.attachmentId)}`,
          { headers: options.headers },
        );
        if (attRes.ok) {
          const attJson = (await attRes.json()) as { data?: string };
          if (typeof attJson.data === "string" && attJson.data.length > 0) {
            buf = decodeBase64UrlToBuffer(attJson.data);
          }
        }
      } catch {
        // Non-fatal attachment fetch error
      }
    }
    if (buf !== null && buf.byteLength > 0 && buf.byteLength <= maxBytes) {
      attachments.push({
        kind,
        name: ref.filename,
        mimeType: ref.mimeType,
        sizeBytes: buf.byteLength,
        base64: buf.toString("base64"),
        ...(ref.contentId ? { caption: `内嵌资源 cid:${ref.contentId}` } : {}),
      });
    }
  }

  const internalDateMs = msg.internalDate !== undefined ? Number(msg.internalDate) : Number.NaN;

  return {
    messageId: headerMap.get("message-id") ?? msg.id ?? randomUUID(),
    from: decodeRfc2047EncodedWords(headerMap.get("from") ?? ""),
    to: normalizeAddressList(headerMap.get("to")).map((addr) => decodeRfc2047EncodedWords(addr)),
    cc: normalizeAddressList(headerMap.get("cc")).map((addr) => decodeRfc2047EncodedWords(addr)),
    subject: decodeRfc2047EncodedWords(headerMap.get("subject") ?? ""),
    ...(bodies.text !== undefined ? { textBody: bodies.text } : {}),
    ...(bodies.html !== undefined ? { htmlBody: bodies.html } : {}),
    ...(attachments.length > 0 ? { attachments } : {}),
    ...(msg.labelIds !== undefined ? { labels: [...msg.labelIds] } : {}),
    receivedAt: Number.isFinite(internalDateMs) ? internalDateMs : Date.now(),
    ...(msg.historyId !== undefined ? { historyId: msg.historyId } : {}),
  };
}

export interface GmailOAuth2Config {
  userEmail: string;
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  accessToken?: string;
  initialHistoryId?: string;
  apiBaseUrl?: string;
  tokenUrl?: string;
  /** When true (unified Chief inbox mode), cold-start fallback queries `in:inbox` instead of only `#factory` tags. */
  includeAllInbox?: boolean;
  fetchFn?: typeof fetch;
  historyFetcher?: (input: {
    startHistoryId?: string;
    accessToken: string;
    userEmail: string;
  }) => Promise<{
    messages: InboundEmailMessage[];
    historyId?: string;
  }>;
}

/**
 * Gmail OAuth2 inbound adapter with `historyId` incremental cursor tracking.
 */
export class GmailOAuth2InboundAdapter implements MailInboundAdapter {
  readonly mode: FactoryInboundMode = "gmail-oauth2";
  private readonly config: GmailOAuth2Config;
  private readonly acknowledgedMessageIds = new Set<string>();
  private historyId: string | undefined;
  private accessToken: string | undefined;
  private accessTokenExpiresAt = 0;

  constructor(config: GmailOAuth2Config) {
    this.config = config;
    this.historyId = config.initialHistoryId;
    this.accessToken = config.accessToken;
    if (config.accessToken !== undefined && config.accessToken.length > 0) {
      this.accessTokenExpiresAt = Date.now() + 300_000;
    }
  }

  getHistoryId(): string | undefined {
    return this.historyId;
  }

  setHistoryId(historyId: string): void {
    this.historyId = historyId;
  }

  private async ensureAccessToken(): Promise<string> {
    if (
      this.accessToken !== undefined &&
      this.accessToken.length > 0 &&
      Date.now() < this.accessTokenExpiresAt - 15_000
    ) {
      return this.accessToken;
    }

    if (this.config.historyFetcher !== undefined && this.config.tokenUrl === undefined) {
      return this.accessToken ?? "";
    }

    const fetchImpl = this.config.fetchFn ?? fetch;
    const tokenUrl = this.config.tokenUrl ?? "https://oauth2.googleapis.com/token";
    const body = new URLSearchParams({
      client_id: this.config.clientId,
      client_secret: this.config.clientSecret,
      refresh_token: this.config.refreshToken,
      grant_type: "refresh_token",
    });

    const res = await fetchImpl(tokenUrl, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    });
    if (!res.ok) {
      throw new Error(`Gmail OAuth2 token refresh failed with HTTP ${res.status}`);
    }
    const json = (await res.json()) as {
      access_token?: string;
      expires_in?: number;
    };
    if (typeof json.access_token !== "string" || json.access_token.length === 0) {
      throw new Error("Gmail OAuth2 token response missing access_token.");
    }
    this.accessToken = json.access_token;
    const ttlSec = typeof json.expires_in === "number" ? json.expires_in : 3600;
    this.accessTokenExpiresAt = Date.now() + ttlSec * 1000;
    return this.accessToken;
  }

  private updateHistoryCursor(
    explicitHistoryId: string | undefined,
    messages: ReadonlyArray<InboundEmailMessage>,
  ): void {
    let best = explicitHistoryId ?? this.historyId;
    for (const msg of messages) {
      if (msg.historyId === undefined || msg.historyId.trim().length === 0) {
        continue;
      }
      if (best === undefined) {
        best = msg.historyId;
      } else {
        const bestNum = Number(best);
        const msgNum = Number(msg.historyId);
        if (Number.isFinite(bestNum) && Number.isFinite(msgNum)) {
          if (msgNum > bestNum) {
            best = msg.historyId;
          }
        } else if (msg.historyId > best) {
          best = msg.historyId;
        }
      }
    }
    this.historyId = best;
  }

  async pollIncremental(cursor?: string): Promise<MailInboundPollResult> {
    const effectiveCursor = cursor ?? this.historyId;
    const accessToken = await this.ensureAccessToken();

    if (this.config.historyFetcher !== undefined) {
      const result = await this.config.historyFetcher({
        ...(effectiveCursor !== undefined ? { startHistoryId: effectiveCursor } : {}),
        accessToken,
        userEmail: this.config.userEmail,
      });
      this.updateHistoryCursor(result.historyId, result.messages);
      return {
        messages: result.messages,
        ...(this.historyId !== undefined ? { nextCursor: this.historyId } : {}),
      };
    }

    const fetchImpl = this.config.fetchFn ?? fetch;
    const apiBase = (this.config.apiBaseUrl ?? "https://gmail.googleapis.com/gmail/v1").replace(
      /\/+$/,
      "",
    );
    const headers = { Authorization: `Bearer ${accessToken}` };

    const messageIds = new Set<string>();
    let latestHistoryId = effectiveCursor;

    if (effectiveCursor !== undefined && effectiveCursor.length > 0) {
      const historyUrl = `${apiBase}/users/me/history?startHistoryId=${encodeURIComponent(effectiveCursor)}&historyTypes=messageAdded`;
      const historyRes = await fetchImpl(historyUrl, { headers });
      if (historyRes.status === 404) {
        // Cursor expired; fall through to list fallback below.
        latestHistoryId = undefined;
      } else if (!historyRes.ok) {
        throw new Error(`Gmail history poll failed with HTTP ${historyRes.status}`);
      } else {
        const payload = (await historyRes.json()) as {
          historyId?: string;
          history?: Array<{
            messagesAdded?: Array<{ message?: { id?: string } }>;
          }>;
        };
        if (payload.historyId !== undefined) {
          latestHistoryId = payload.historyId;
        }
        for (const item of payload.history ?? []) {
          for (const added of item.messagesAdded ?? []) {
            if (typeof added.message?.id === "string") {
              messageIds.add(added.message.id);
            }
          }
        }
      }
    }

    if (latestHistoryId === undefined) {
      const fallbackQuery = this.config.includeAllInbox
        ? "in:inbox"
        : "+factory OR #factory OR [Idea]";
      const listUrl = `${apiBase}/users/me/messages?maxResults=25&q=${encodeURIComponent(fallbackQuery)}`;
      const listRes = await fetchImpl(listUrl, { headers });
      if (!listRes.ok) {
        throw new Error(`Gmail messages list failed with HTTP ${listRes.status}`);
      }
      const listJson = (await listRes.json()) as {
        messages?: Array<{ id?: string }>;
      };
      for (const entry of listJson.messages ?? []) {
        if (typeof entry.id === "string") {
          messageIds.add(entry.id);
        }
      }
    }

    const messages: InboundEmailMessage[] = [];
    for (const id of messageIds) {
      const msgRes = await fetchImpl(
        `${apiBase}/users/me/messages/${encodeURIComponent(id)}?format=full`,
        { headers },
      );
      if (!msgRes.ok) {
        continue;
      }
      const rawMsg = (await msgRes.json()) as GmailApiMessage;
      messages.push(
        await convertGmailApiMessageWithAttachments(rawMsg, {
          apiBase,
          headers,
          fetchImpl,
        }),
      );
    }

    this.updateHistoryCursor(latestHistoryId, messages);
    return {
      messages,
      ...(this.historyId !== undefined ? { nextCursor: this.historyId } : {}),
    };
  }

  async acknowledgeProcessed(messageId: string): Promise<void> {
    this.acknowledgedMessageIds.add(messageId);
  }

  getAcknowledgedMessageIds(): string[] {
    return [...this.acknowledgedMessageIds];
  }
}

export interface ImapIdleConfig {
  host: string;
  port: number;
  secure?: boolean;
  username: string;
  password: string;
  mailbox?: string;
  initialUid?: number;
  idlePollFallbackMs?: number;
  connectTimeoutMs?: number;
  pollHandler?: (input: {
    lastUid?: number;
    mailbox: string;
  }) => Promise<{ messages: InboundEmailMessage[]; nextUid?: number }>;
  idleHandler?: (
    onMessage: (message: InboundEmailMessage) => Promise<void> | void,
  ) => Promise<() => Promise<void> | void>;
}

function escapeImapString(value: string): string {
  return `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

/**
 * Minimal IMAP IDLE / incremental UID inbound adapter over TLS/TCP or custom handlers.
 */
export class ImapIdleInboundAdapter implements MailInboundAdapter {
  readonly mode: FactoryInboundMode = "imap";
  private readonly config: ImapIdleConfig;
  private readonly acknowledgedMessageIds = new Set<string>();
  private lastUid: number | undefined;
  private activeStopper: (() => Promise<void> | void) | undefined;

  constructor(config: ImapIdleConfig) {
    this.config = config;
    this.lastUid = config.initialUid;
  }

  getLastUid(): number | undefined {
    return this.lastUid;
  }

  setLastUid(uid: number): void {
    this.lastUid = uid;
  }

  private advanceUid(
    explicitNextUid: number | undefined,
    messages: ReadonlyArray<InboundEmailMessage>,
  ): void {
    let best = explicitNextUid ?? this.lastUid;
    for (const msg of messages) {
      if (msg.uid !== undefined && (best === undefined || msg.uid > best)) {
        best = msg.uid;
      }
    }
    this.lastUid = best;
  }

  async pollIncremental(cursor?: string): Promise<MailInboundPollResult> {
    const parsedCursor =
      cursor !== undefined && /^\d+$/.test(cursor) ? Number.parseInt(cursor, 10) : undefined;
    const effectiveUid = parsedCursor ?? this.lastUid;
    const mailbox = this.config.mailbox ?? "INBOX";

    if (this.config.pollHandler !== undefined) {
      const result = await this.config.pollHandler({
        ...(effectiveUid !== undefined ? { lastUid: effectiveUid } : {}),
        mailbox,
      });
      this.advanceUid(result.nextUid, result.messages);
      return {
        messages: result.messages,
        ...(this.lastUid !== undefined ? { nextCursor: String(this.lastUid) } : {}),
      };
    }

    const messages = await this.fetchViaImapSocket(mailbox, effectiveUid);
    this.advanceUid(undefined, messages);
    return {
      messages,
      ...(this.lastUid !== undefined ? { nextCursor: String(this.lastUid) } : {}),
    };
  }

  async startIdle(
    onMessage: (message: InboundEmailMessage) => Promise<void> | void,
  ): Promise<() => Promise<void>> {
    await this.stopIdle();

    if (this.config.idleHandler !== undefined) {
      const innerStop = await this.config.idleHandler(onMessage);
      const stopper = async () => {
        await innerStop();
        if (this.activeStopper === stopper) {
          this.activeStopper = undefined;
        }
      };
      this.activeStopper = stopper;
      return stopper;
    }

    let stopped = false;
    const intervalMs = Math.max(100, this.config.idlePollFallbackMs ?? 15_000);
    const timer = setInterval(() => {
      if (stopped) {
        return;
      }
      void this.pollIncremental()
        .then(async (res) => {
          for (const msg of res.messages) {
            if (stopped) {
              break;
            }
            await onMessage(msg);
          }
        })
        .catch(() => {
          // Swallow transient idle poll errors; next tick will retry.
        });
    }, intervalMs);
    timer.unref();

    const stopper = async () => {
      stopped = true;
      clearInterval(timer);
      if (this.activeStopper === stopper) {
        this.activeStopper = undefined;
      }
    };
    this.activeStopper = stopper;
    return stopper;
  }

  async stopIdle(): Promise<void> {
    if (this.activeStopper !== undefined) {
      const fn = this.activeStopper;
      this.activeStopper = undefined;
      await fn();
    }
  }

  async acknowledgeProcessed(messageId: string): Promise<void> {
    this.acknowledgedMessageIds.add(messageId);
  }

  getAcknowledgedMessageIds(): string[] {
    return [...this.acknowledgedMessageIds];
  }

  private async fetchViaImapSocket(
    mailbox: string,
    sinceUid: number | undefined,
  ): Promise<InboundEmailMessage[]> {
    const timeoutMs = this.config.connectTimeoutMs ?? 10_000;
    const useTls = this.config.secure !== false;

    const socket: net.Socket | tls.TLSSocket = await new Promise((resolveSocket, rejectSocket) => {
      const s = useTls
        ? tls.connect({
            host: this.config.host,
            port: this.config.port,
            servername: this.config.host,
          })
        : net.connect({
            host: this.config.host,
            port: this.config.port,
          });

      const timer = setTimeout(() => {
        s.destroy();
        rejectSocket(new Error("IMAP connection timed out."));
      }, timeoutMs);

      const onError = (err: Error) => {
        clearTimeout(timer);
        rejectSocket(err);
      };

      s.once("error", onError);
      s.once(useTls ? "secureConnect" : "connect", () => {
        clearTimeout(timer);
        s.off("error", onError);
        resolveSocket(s);
      });
    });

    let buffer = "";
    const waiters: Array<() => void> = [];
    const notify = () => {
      while (waiters.length > 0) {
        const fn = waiters.shift();
        fn?.();
      }
    };
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      notify();
    });
    socket.on("close", notify);

    const waitForData = async (remainingMs: number): Promise<void> => {
      if (remainingMs <= 0) return;
      await new Promise<void>((resolveWait) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolveWait();
        };
        const timer = setTimeout(finish, remainingMs);
        waiters.push(finish);
      });
    };

    const readUntilTagged = async (tag: string): Promise<string> => {
      const start = Date.now();
      const pattern = new RegExp(`(?:^|\\r?\\n)${tag} (OK|NO|BAD)[^\\r\\n]*\\r?\\n`);
      while (!pattern.test(buffer)) {
        if (socket.destroyed || socket.closed) {
          throw new Error(`IMAP socket closed while waiting for tag ${tag}`);
        }
        const remaining = timeoutMs - (Date.now() - start);
        if (remaining <= 0) {
          throw new Error(`IMAP command ${tag} timed out.`);
        }
        await waitForData(remaining);
      }
      const match = pattern.exec(buffer)!;
      const endIdx = match.index + match[0].length;
      const chunk = buffer.slice(0, endIdx);
      buffer = buffer.slice(endIdx);
      if (match[1] !== "OK") {
        throw new Error(`IMAP command ${tag} failed: ${match[0].trim()}`);
      }
      return chunk;
    };

    const readGreeting = async (): Promise<void> => {
      const start = Date.now();
      while (!/\r?\n/.test(buffer)) {
        const remaining = timeoutMs - (Date.now() - start);
        if (socket.destroyed || remaining <= 0) {
          throw new Error("IMAP greeting timed out.");
        }
        await waitForData(remaining);
      }
      const nlIdx = buffer.indexOf("\n");
      buffer = buffer.slice(nlIdx + 1);
    };

    let seq = 0;
    const sendCommand = async (cmd: string): Promise<string> => {
      const tag = `A${++seq}`;
      socket.write(`${tag} ${cmd}\r\n`);
      return readUntilTagged(tag);
    };

    try {
      await readGreeting();
      await sendCommand(
        `LOGIN ${escapeImapString(this.config.username)} ${escapeImapString(this.config.password)}`,
      );
      await sendCommand(`SELECT ${escapeImapString(mailbox)}`);

      const searchCmd =
        sinceUid !== undefined ? `UID SEARCH UID ${sinceUid + 1}:*` : "UID SEARCH ALL";
      const searchResp = await sendCommand(searchCmd);
      const searchLine = searchResp.split(/\r?\n/).find((l) => l.startsWith("* SEARCH"));
      const uids = (searchLine ?? "")
        .replace("* SEARCH", "")
        .trim()
        .split(/\s+/)
        .filter((s) => /^\d+$/.test(s))
        .map((s) => Number.parseInt(s, 10))
        .filter((uid) => sinceUid === undefined || uid > sinceUid);

      const results: InboundEmailMessage[] = [];
      for (const uid of uids) {
        const fetchResp = await sendCommand(`UID FETCH ${uid} (UID BODY.PEEK[])`);
        const literalMatch = /\{(\d+)\}\r?\n/.exec(fetchResp);
        if (literalMatch !== null) {
          const byteCount = Number.parseInt(literalMatch[1]!, 10);
          const bodyStart = literalMatch.index + literalMatch[0].length;
          const rawMsg = fetchResp.slice(bodyStart, bodyStart + byteCount);
          results.push(parseRawRfc822Email(rawMsg, { uid }));
        }
      }

      try {
        await sendCommand("LOGOUT");
      } catch {
        // Ignore logout errors.
      }
      return results;
    } finally {
      socket.destroy();
    }
  }
}

export interface DefaultOvernightCodingExecutorOptions {
  /** Per-attempt execution timeout in milliseconds (default 15 minutes). */
  timeoutMs?: number;
  /** Optional executable resolver override for deterministic unit tests. */
  findExecutable?: (commands: readonly string[]) => string | null;
  /** Optional custom CLI runner override for deterministic unit tests. */
  spawnRunner?: (input: {
    executablePath: string;
    args: readonly string[];
    cwd: string;
    env: Record<string, string>;
    stdinPrompt?: string;
    timeoutMs: number;
    signal?: AbortSignal;
    onLine?: (line: string, level: "info" | "warn" | "error") => void;
  }) => Promise<FactoryCommandResult>;
}

interface OvernightCliAgentPlan {
  readonly commands: readonly string[];
  readonly args: readonly string[];
  readonly stdinPrompt?: string;
  readonly providerLabel: string;
}

const DEFAULT_PLACEHOLDER_MODELS = new Set([
  "",
  "default",
  "gpt-6.2-sol",
  "gpt-6.2-astra",
  "opencode-default",
  "dsh-default",
  "antigravity-commander",
]);

function normalizeExecutorProvider(raw: string | undefined): string {
  const lower = (raw ?? "codex").trim().toLowerCase();
  if (isAntigravityProvider(lower)) {
    return "antigravity";
  }
  if (
    lower === "claude" ||
    lower === "claude-code" ||
    lower === "claude_agent" ||
    lower === "claudeagent"
  ) {
    return "claudeAgent";
  }
  if (lower === "codex" || lower === "openai-codex") return "codex";
  if (lower === "opencode" || lower === "open-code") return "opencode";
  if (lower === "gemini" || lower === "gemini-cli" || lower === "gemini-api") return "gemini";
  if (lower === "dsh" || lower === "dsh-next") return "dsh";
  return raw?.trim() || "codex";
}

export function buildOvernightCliAgentPlan(
  provider: string,
  modelId: string | undefined,
  prompt: string,
  options?: { timeoutMs?: number },
): OvernightCliAgentPlan {
  const canonical = normalizeExecutorProvider(provider);
  const effectiveModel =
    modelId && !DEFAULT_PLACEHOLDER_MODELS.has(modelId.trim()) ? modelId.trim() : undefined;

  switch (canonical) {
    case "antigravity": {
      // 2026-12-01 Section 6: unmodified local official `agy -p` headless execution with hard timeout & sandbox.
      const printTimeoutSec = Math.max(
        30,
        Math.min(3600, Math.ceil((options?.timeoutMs ?? 15 * 60 * 1000) / 1000)),
      );
      return {
        commands: ["agy"],
        args: [
          "-p",
          "--output-format",
          "text",
          "--mode",
          "accept-edits",
          "--sandbox",
          "--print-timeout",
          `${printTimeoutSec}s`,
          ...(effectiveModel ? ["--model", effectiveModel] : []),
        ],
        stdinPrompt: prompt,
        providerLabel: CANONICAL_PROVIDER_DISPLAY_NAMES.antigravity,
      };
    }
    case "claudeAgent":
      return {
        commands: ["claude"],
        args: [
          "-p",
          "--permission-mode",
          "acceptEdits",
          "--output-format",
          "text",
          ...(effectiveModel ? ["--model", effectiveModel] : []),
        ],
        stdinPrompt: prompt,
        providerLabel: CANONICAL_PROVIDER_DISPLAY_NAMES.claudeAgent,
      };
    case "opencode":
      return {
        commands: ["opencode"],
        args: ["run", ...(effectiveModel ? ["--model", effectiveModel] : []), prompt],
        providerLabel: CANONICAL_PROVIDER_DISPLAY_NAMES.opencode,
      };
    case "gemini":
      return {
        commands: ["gemini"],
        args: [...(effectiveModel ? ["-m", effectiveModel] : []), "-p", prompt],
        providerLabel: CANONICAL_PROVIDER_DISPLAY_NAMES.gemini,
      };
    case "dsh":
      return {
        commands: ["dsh"],
        args: ["run", ...(effectiveModel ? ["--model", effectiveModel] : []), prompt],
        providerLabel: `${CANONICAL_PROVIDER_DISPLAY_NAMES.dsh} (dsh)`,
      };
    case "codex":
    default:
      return {
        commands: ["codex"],
        args: [
          "exec",
          "--full-auto",
          "--skip-git-repo-check",
          ...(effectiveModel ? ["-m", effectiveModel] : []),
          "-",
        ],
        stdinPrompt: prompt,
        providerLabel: CANONICAL_PROVIDER_DISPLAY_NAMES.codex,
      };
  }
}

function buildOvernightAgentPrompt(ctx: CodingAgentExecutionContext): string {
  const memoryLines =
    ctx.memoryHits.length > 0
      ? ctx.memoryHits
          .slice(0, 6)
          .map((h) => `- [${h.entry.namespace}] ${h.entry.title}: ${h.entry.content.slice(0, 260)}`)
      : [];

  const parts: string[] = [
    `你正在 Prismux 夜间全自动工场的隔离 Git Worktree 分支（${ctx.branchName}）中工作。`,
    `工作目录：${ctx.worktreePath}`,
    `安全红线：仅修改当前工作目录内的文件，禁止执行 git push 或修改工作目录外的文件。`,
    "",
    `## 任务目标`,
    `主题：${ctx.email.subject || ctx.handoff.summary.goal}`,
    ctx.cleanedEmailText || ctx.handoff.continuationPrompt,
  ];

  if (memoryLines.length > 0) {
    parts.push("", "## 相关历史记忆参考", ...memoryLines);
  }
  if (ctx.testCommand.trim().length > 0) {
    parts.push("", `## 验收命令`, `完成后将执行验收命令：\`${ctx.testCommand}\``);
  }
  if (ctx.lastTestFailure) {
    parts.push(
      "",
      `## 上一轮（第 ${ctx.attempt - 1} 轮）验收失败日志，请定位并修复`,
      ctx.lastTestFailure.slice(0, 4000),
    );
  }
  parts.push("", "请直接完成改动并在最后给出简洁的中文成果总结（1-3 句话）。");
  return parts.join("\n");
}

function defaultSpawnAgentCli(input: {
  executablePath: string;
  args: readonly string[];
  cwd: string;
  env: Record<string, string>;
  stdinPrompt?: string;
  timeoutMs: number;
  signal?: AbortSignal;
  onLine?: (line: string, level: "info" | "warn" | "error") => void;
}): Promise<FactoryCommandResult> {
  return new Promise<FactoryCommandResult>((resolveResult, rejectResult) => {
    if (input.signal?.aborted) {
      rejectResult(new OvernightTaskCancelledError());
      return;
    }

    const spec = buildSafeCliSpawnSpec(input.executablePath, input.args, {
      env: input.env,
    });

    let settled = false;
    let stdout = "";
    let stderr = "";
    let stdoutLineBuf = "";
    let stderrLineBuf = "";

    const child = spawn(spec.file, spec.args, {
      cwd: input.cwd,
      env: { ...spec.env, NO_COLOR: "1", FORCE_COLOR: "0" },
      stdio: [input.stdinPrompt !== undefined ? "pipe" : "ignore", "pipe", "pipe"],
      windowsHide: true,
      windowsVerbatimArguments: spec.windowsVerbatimArguments,
    });

    const cleanupListeners = () => {
      clearTimeout(timer);
      input.signal?.removeEventListener("abort", onAbort);
    };

    const killChild = () => {
      try {
        child.kill("SIGTERM");
      } catch {
        // ignore kill error
      }
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanupListeners();
      killChild();
      rejectResult(new OvernightTaskCancelledError());
    };
    input.signal?.addEventListener("abort", onAbort, { once: true });

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanupListeners();
      killChild();
      rejectResult(
        new Error(`代理 CLI 执行超时（超过 ${Math.round(input.timeoutMs / 1000)} 秒）。`),
      );
    }, input.timeoutMs);

    const flushLines = (chunk: Buffer | string, isErr: boolean): string => {
      const text = decodeWindowsProcessOutput(chunk);
      if (isErr) {
        stderrLineBuf += text;
        const lines = stderrLineBuf.split(/\r?\n/);
        stderrLineBuf = lines.pop() ?? "";
        for (const l of lines) {
          const trimmed = l.trim();
          if (trimmed) input.onLine?.(trimmed.slice(0, 300), "warn");
        }
      } else {
        stdoutLineBuf += text;
        const lines = stdoutLineBuf.split(/\r?\n/);
        stdoutLineBuf = lines.pop() ?? "";
        for (const l of lines) {
          const trimmed = l.trim();
          if (trimmed) input.onLine?.(trimmed.slice(0, 300), "info");
        }
      }
      return text;
    };

    child.stdout?.on("data", (chunk: Buffer | string) => {
      const text = flushLines(chunk, false);
      if (stdout.length < 512 * 1024) stdout += text;
    });
    child.stderr?.on("data", (chunk: Buffer | string) => {
      const text = flushLines(chunk, true);
      if (stderr.length < 512 * 1024) stderr += text;
    });

    child.once("error", (err: Error) => {
      if (settled) return;
      settled = true;
      cleanupListeners();
      rejectResult(err);
    });

    child.once("close", (code) => {
      if (settled) return;
      settled = true;
      cleanupListeners();
      if (stdoutLineBuf.trim()) input.onLine?.(stdoutLineBuf.trim().slice(0, 300), "info");
      if (stderrLineBuf.trim()) input.onLine?.(stderrLineBuf.trim().slice(0, 300), "warn");
      const combinedOutput = [stdout.trim(), stderr.trim()].filter((s) => s.length > 0).join("\n");
      resolveResult({
        exitCode: code ?? 1,
        stdout,
        stderr,
        combinedOutput,
      });
    });

    child.stdin?.on("error", () => {
      // Ignore asynchronous EPIPE / stream errors when child exits quickly during stdin write.
    });
    child.stdout?.on("error", () => {
      // Ignore transient pipe read errors on child exit.
    });
    child.stderr?.on("error", () => {
      // Ignore transient pipe read errors on child exit.
    });

    if (input.stdinPrompt !== undefined) {
      try {
        child.stdin?.write(input.stdinPrompt, "utf8");
        child.stdin?.end();
      } catch {
        // ignore EPIPE if child exits quickly
      }
    }
  });
}

/**
 * Default production CodingAgentExecutor for Daemon Overnight Factory runs.
 * Invokes the configured compliant local Coding Agent CLI (Codex / Claude Code / OpenCode / Gemini / DSH)
 * headlessly inside the isolated git worktree while preserving native CLI identity and stripping Electron env.
 */
export function createDefaultOvernightCodingExecutor(
  options: DefaultOvernightCodingExecutorOptions = {},
): CodingAgentExecutor {
  const timeoutMs = Math.max(5_000, options.timeoutMs ?? 15 * 60 * 1000);
  const findExec =
    options.findExecutable ??
    ((cmds: readonly string[]) =>
      findExecutableOnPath(cmds, { extraDirs: getDefaultCliExtraDirs() }));
  const spawnRunner = options.spawnRunner ?? defaultSpawnAgentCli;

  return async (ctx: CodingAgentExecutionContext): Promise<CodingAgentExecutionResult> => {
    if (ctx.signal?.aborted) {
      throw new OvernightTaskCancelledError();
    }
    const provider = normalizeExecutorProvider(ctx.routedProvider);
    const effectiveTimeoutMs = Math.max(5_000, ctx.timeoutMs ?? timeoutMs);
    const prompt = buildOvernightAgentPrompt(ctx);
    const plan = buildOvernightCliAgentPlan(provider, ctx.routedModelId, prompt, {
      timeoutMs: effectiveTimeoutMs,
    });

    const executablePath =
      findExec(plan.commands) ?? (provider === "antigravity" ? findPackagedAntigravityCli() : null);
    if (!executablePath) {
      throw new Error(
        `未在系统 PATH 中检测到 ${plan.providerLabel} CLI（${plan.commands.join(" / ")}）。请先安装并登录对应 CLI，或在执行策略中切换为已安装的合规执行代理。`,
      );
    }

    ctx.onLog?.(
      `启动 ${plan.providerLabel}（${basename(executablePath)}）于隔离工作树（第 ${ctx.attempt}/${ctx.maxAttempts} 轮）...`,
      "info",
    );

    // Wrap the agent CLI itself in the OS sandbox on macOS (sandbox-exec):
    // the spec is rebuilt for the real CLI argv so the profile's write/network
    // policy binds the child process, not just its environment.
    const isolationSpecForSpawn = ctx.sandbox.buildIsolationSpec(
      ctx.sandboxPolicy,
      executablePath,
      plan.args,
    );
    const spawnExecutablePath =
      isolationSpecForSpawn.backend === "sandbox-exec"
        ? isolationSpecForSpawn.command
        : executablePath;
    const spawnArgs =
      isolationSpecForSpawn.backend === "sandbox-exec" ? isolationSpecForSpawn.args : plan.args;

    const runRes = await spawnRunner({
      executablePath: spawnExecutablePath,
      args: spawnArgs,
      cwd: ctx.worktreePath,
      env: ctx.isolationSpec.env,
      ...(plan.stdinPrompt !== undefined ? { stdinPrompt: plan.stdinPrompt } : {}),
      timeoutMs: effectiveTimeoutMs,
      ...(ctx.signal ? { signal: ctx.signal } : {}),
      onLine: (line, level) => ctx.onLog?.(line, level),
    });

    if (runRes.exitCode !== 0) {
      const tail = (runRes.stderr || runRes.stdout).trim().slice(-600);
      throw new Error(
        `${plan.providerLabel} 执行返回非零退出码 (${runRes.exitCode})${tail ? `：${tail}` : ""}`,
      );
    }

    const summaryLines = runRes.stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    const tailSummary = summaryLines.slice(-3).join(" ").slice(0, 320);

    return {
      summary: tailSummary || `${plan.providerLabel} 已在隔离分支 ${ctx.branchName} 完成任务执行。`,
      tokenStats: {
        provider,
        ...(ctx.routedModelId ? { model: ctx.routedModelId } : {}),
      },
    };
  };
}

/**
 * Milestone M5 unattended overnight pipeline:
 * Gmail/IMAP `#factory` inbound -> Stage A Memory & Handoff -> Stage B Isolated git worktree & Sandbox coding
 * -> Stage C Read-only Oracle/Review dial -> Stage D Stop hook + Rich HTML morning report + optional plugin cards.
 */
export class OvernightFactory {
  private readonly config: FactoryInboundConfig;
  private readonly memoryStore: MemoryStore | undefined;
  private readonly handoffEngine: HandoffEngine;
  private readonly hookBus: LifecycleHookBus;
  private readonly sandbox: WorktreeSandbox;
  private readonly policyGuard: AntigravityPolicyGuard;
  private readonly dispatchRouter: TaskDispatchRouter;
  private readonly artifactBackdoor: ArtifactResultBackdoor;
  private readonly dispatchHub: DesktopIpcDispatchHub | undefined;
  private readonly callerKind: DispatchCallerKind;
  private readonly agentProvider: string | undefined;
  private readonly agentModel: string | undefined;
  private readonly reasoningEffort: DispatchReasoningEffort | undefined;
  private readonly secretaryBrain: OvernightSecretaryBrain;
  private readonly enableOracleReview: boolean | undefined;
  private readonly identityGuard = new ForwardIdentityGuard();
  private readonly collector = new DocumentCollector();
  private readonly outboundMailer: OutboundMailer | undefined;
  private readonly codingExecutor: CodingAgentExecutor | undefined;
  private readonly oracleReviewer: OracleReviewer | undefined;
  private readonly onNotifyPlugins:
    | ((notification: FactoryPluginNotification) => Promise<void> | void)
    | undefined;
  private readonly repos: Record<string, FactoryRepoTarget>;
  private readonly defaultRepoTarget: FactoryRepoTarget | undefined;
  private readonly worktreeBaseDir: string | undefined;
  private readonly writableTempDirs: string[];
  private readonly egressEnabled: boolean;
  private readonly allowedDomains: string[] | undefined;
  private readonly maxSelfHealAttempts: number;
  private readonly cleanupWorktree: boolean;
  private readonly testTimeoutMs: number;
  private readonly taskDeadlineMs: number | undefined;
  private readonly now: () => number;

  private readonly processedMessageIds = new Set<string>();
  private readonly inFlightMessageIds = new Set<string>();
  private readonly trackedRepoPaths = new Set<string>();
  private worktreeSweepTimer: ReturnType<typeof setInterval> | null = null;
  private worktreeSweepInFlight = false;

  constructor(options?: Partial<FactoryInboundConfig> | OvernightFactoryOptions) {
    const opts: OvernightFactoryOptions = options ?? {};
    this.config = {
      mode: opts.mode ?? "gmail-oauth2",
      matchAliasOrTag: opts.matchAliasOrTag ?? "#factory",
      pollIntervalMs: opts.pollIntervalMs ?? 60_000,
    };
    this.memoryStore = opts.memoryStore;
    this.handoffEngine = opts.handoffEngine ?? new HandoffEngine();
    this.hookBus = opts.hookBus ?? new LifecycleHookBus({ defaultPermissionMode: "auto" });
    if (opts.hookBus === undefined) {
      registerCredentialAccessGuard(this.hookBus);
    }
    this.sandbox = opts.sandbox ?? new WorktreeSandbox();
    this.policyGuard = opts.policyGuard ?? new AntigravityPolicyGuard();
    this.dispatchRouter = opts.dispatchRouter ?? new TaskDispatchRouter();
    this.artifactBackdoor =
      opts.artifactBackdoor ??
      new ArtifactResultBackdoor({
        policyGuard: this.policyGuard,
        now: opts.now,
      });
    this.dispatchHub = opts.dispatchHub;
    this.callerKind = opts.callerKind ?? "overnight_factory";
    this.agentProvider = opts.agentProvider;
    this.agentModel = opts.agentModel;
    this.reasoningEffort = opts.reasoningEffort;
    this.secretaryBrain = opts.secretaryBrain ?? "codex";
    this.enableOracleReview = opts.enableOracleReview;
    this.outboundMailer = opts.outboundMailer;
    this.codingExecutor = opts.codingExecutor;
    this.oracleReviewer = opts.oracleReviewer;
    this.onNotifyPlugins = opts.onNotifyPlugins;
    this.repos = { ...(opts.repos ?? {}) };
    this.defaultRepoTarget = opts.defaultRepoTarget;
    this.worktreeBaseDir = opts.worktreeBaseDir;
    this.writableTempDirs = [...(opts.writableTempDirs ?? [])];
    this.egressEnabled = opts.egressEnabled ?? false;
    this.allowedDomains = opts.allowedDomains !== undefined ? [...opts.allowedDomains] : undefined;
    this.maxSelfHealAttempts = Math.max(1, opts.maxSelfHealAttempts ?? 3);
    this.cleanupWorktree = opts.cleanupWorktree ?? true;
    this.testTimeoutMs = Math.max(500, opts.testTimeoutMs ?? 120_000);
    this.taskDeadlineMs =
      opts.taskDeadlineMs !== undefined &&
      Number.isFinite(opts.taskDeadlineMs) &&
      opts.taskDeadlineMs > 0
        ? Math.floor(opts.taskDeadlineMs)
        : undefined;
    this.now = opts.now ?? (() => Date.now());
  }

  getInboundConfig(): FactoryInboundConfig {
    return { ...this.config };
  }

  getStages(): readonly FactoryStage[] {
    return FACTORY_STAGES;
  }

  hasProcessedMessage(messageId: string): boolean {
    return this.processedMessageIds.has(normalizeMessageId(messageId));
  }

  markMessageProcessed(messageId: string): void {
    const norm = normalizeMessageId(messageId);
    if (norm.length > 0) {
      this.processedMessageIds.add(norm);
    }
  }

  getProcessedMessageIds(): string[] {
    return [...this.processedMessageIds];
  }

  getWorktreeBaseDir(): string {
    return this.worktreeBaseDir ?? join(tmpdir(), `${BRAND.appSlug}-factory-worktrees`);
  }

  trackRepoPath(repoPath: string): void {
    const trimmed = repoPath.trim();
    if (trimmed.length > 0) {
      this.trackedRepoPaths.add(resolve(trimmed));
    }
  }

  async sweepStaleWorktrees(options?: {
    maxAgeMs?: number;
    nowMs?: number;
    repoPaths?: readonly string[];
    extraDirs?: readonly string[];
  }): Promise<StaleFactoryWorktreesSweepResult> {
    const repoPaths = new Set<string>(this.trackedRepoPaths);
    for (const target of Object.values(this.repos)) {
      if (target.repoPath) repoPaths.add(resolve(target.repoPath));
    }
    if (this.defaultRepoTarget?.repoPath) {
      repoPaths.add(resolve(this.defaultRepoTarget.repoPath));
    }
    for (const repoPath of options?.repoPaths ?? []) {
      if (repoPath.trim().length > 0) repoPaths.add(resolve(repoPath));
    }
    const discoveredFactoryDirs =
      this.worktreeBaseDir !== undefined &&
      (options?.repoPaths === undefined || options.repoPaths.length === 0) &&
      repoPaths.size === 0
        ? []
        : await discoverConfiguredFactoryJobDirs(repoPaths);
    const extraDirs = [...discoveredFactoryDirs, ...(options?.extraDirs ?? [])];
    return sweepStaleFactoryWorktrees({
      baseDir: this.getWorktreeBaseDir(),
      ...(extraDirs.length > 0 ? { extraDirs } : {}),
      ...(options?.maxAgeMs !== undefined ? { maxAgeMs: options.maxAgeMs } : {}),
      ...(options?.nowMs !== undefined ? { nowMs: options.nowMs } : {}),
    });
  }

  /** Starts periodic stale factory worktree sweeping with non-overlapping guard. */
  startPeriodicWorktreeSweep(
    intervalMs: number = DEFAULT_FACTORY_WORKTREE_SWEEP_INTERVAL_MS,
    options?: { readonly maxAgeMs?: number; readonly repoPaths?: readonly string[] },
  ): void {
    this.stopPeriodicWorktreeSweep();
    const safeIntervalMs = Math.max(1_000, Math.floor(intervalMs));
    this.worktreeSweepTimer = setInterval(() => {
      if (this.worktreeSweepInFlight) return;
      this.worktreeSweepInFlight = true;
      void this.sweepStaleWorktrees(options)
        .catch(() => {
          // Non-fatal periodic worktree sweep
        })
        .finally(() => {
          this.worktreeSweepInFlight = false;
        });
    }, safeIntervalMs);
    this.worktreeSweepTimer.unref?.();
  }

  /** Stops any active periodic stale factory worktree sweep timer. */
  stopPeriodicWorktreeSweep(): void {
    if (this.worktreeSweepTimer !== null) {
      clearInterval(this.worktreeSweepTimer);
      this.worktreeSweepTimer = null;
    }
  }

  async pollInbound(
    adapter: MailInboundAdapter,
    runOptions?: FactoryRunOptions,
  ): Promise<FactoryPipelineResult[]> {
    const pollResult = await adapter.pollIncremental();
    const results: FactoryPipelineResult[] = [];

    for (const email of pollResult.messages) {
      if (!matchesFactoryTrigger(email, this.config.matchAliasOrTag)) {
        continue;
      }
      if (this.hasProcessedMessage(email.messageId)) {
        results.push({
          status: "skipped_duplicate",
          jobId: `dup-${normalizeMessageId(email.messageId)}`,
          messageId: email.messageId,
          threadId: "",
          worktreeCleaned: false,
          memoryContext: [],
          changedFiles: [],
          reviewComments: [],
        });
        continue;
      }

      const result = await this.runEmailPipeline(email, runOptions);
      results.push(result);
      if (result.status === "completed") {
        await adapter.acknowledgeProcessed?.(email.messageId);
      }
    }

    return results;
  }

  async runEmailPipeline(
    email: InboundEmailMessage,
    runOptions?: FactoryRunOptions,
  ): Promise<FactoryPipelineResult> {
    const startedAt = this.now();
    const normMsgId = normalizeMessageId(email.messageId);

    if (
      !runOptions?.ignoreTriggerCheck &&
      !matchesFactoryTrigger(email, this.config.matchAliasOrTag)
    ) {
      return {
        status: "skipped_unmatched",
        jobId: `skip-${normMsgId || randomUUID().slice(0, 8)}`,
        messageId: email.messageId,
        threadId: "",
        worktreeCleaned: false,
        memoryContext: [],
        changedFiles: [],
        reviewComments: [],
      };
    }

    if (this.processedMessageIds.has(normMsgId) || this.inFlightMessageIds.has(normMsgId)) {
      return {
        status: "skipped_duplicate",
        jobId: `dup-${normMsgId}`,
        messageId: email.messageId,
        threadId: "",
        worktreeCleaned: false,
        memoryContext: [],
        changedFiles: [],
        reviewComments: [],
      };
    }

    this.inFlightMessageIds.add(normMsgId);
    const jobId = `fac-${startedAt}-${randomUUID().slice(0, 6)}`;
    let worktreePathForCleanup: string | undefined;
    let targetRepoPathForCleanup: string | undefined;
    let worktreeCreated = false;
    let worktreeCleaned = false;
    const shouldCleanupWorktree = runOptions?.cleanupWorktree ?? this.cleanupWorktree;

    const emitProgress = (event: OvernightProgressEvent) => {
      try {
        runOptions?.onProgress?.(event);
      } catch {
        // Progress observer errors must never crash pipeline execution.
      }
    };
    const assertNotCancelled = () => {
      if (runOptions?.signal?.aborted) {
        throw new OvernightTaskCancelledError();
      }
    };

    try {
      assertNotCancelled();
      // =====================================================================
      // Pre-flight: Parameter Backdoor Routing & AGY Hard-Lock Role Guard
      // =====================================================================
      const preClean = this.collectCleanEmailBody(email);
      const effectiveCallerKind = runOptions?.callerKind ?? this.callerKind;
      const effectiveSecretaryBrain = runOptions?.secretaryBrain ?? this.secretaryBrain;
      const emailProviderDirective =
        extractDirective(preClean.cleanedEmailText, "provider") ??
        extractDirective(preClean.cleanedEmailText, "agent") ??
        extractDirective(email.subject, "provider");
      const explicitProvider =
        runOptions?.agentProvider?.trim() ||
        emailProviderDirective?.trim() ||
        this.agentProvider?.trim() ||
        undefined;
      const combinedEmailPrompt = `${email.subject}\n${preClean.cleanedEmailText}`;
      const explicitAgyMention = detectExplicitAntigravityPrompt(combinedEmailPrompt);

      const routedTarget = this.dispatchRouter.route({
        prompt: combinedEmailPrompt,
        callerKind: effectiveCallerKind,
        ...(explicitProvider !== undefined ? { provider: explicitProvider } : {}),
        ...((runOptions?.agentModel ?? this.agentModel)
          ? { modelId: (runOptions?.agentModel ?? this.agentModel)!.trim() }
          : {}),
        ...((runOptions?.reasoningEffort ?? this.reasoningEffort)
          ? { reasoningEffort: runOptions?.reasoningEffort ?? this.reasoningEffort }
          : {}),
        ...(explicitAgyMention ? { explicitAntigravityRequested: true } : {}),
      });

      const guardDecision = await this.policyGuard.evaluateDispatchAsync({
        callerKind: effectiveCallerKind,
        targetProvider: routedTarget.provider,
        targetModelId: routedTarget.modelId,
        explicitAntigravityRequested: routedTarget.explicitAntigravityRequested,
        ...(runOptions?.ownerVerified !== undefined
          ? { ownerVerified: runOptions.ownerVerified }
          : {}),
      });

      if (!guardDecision.allowed) {
        throw new AntigravityGuardDeniedError(
          guardDecision.code ?? "ERR_SUBSCRIPTION_ORCHESTRATION_BLOCKED",
          guardDecision.reason,
          guardDecision,
        );
      }

      assertNotCancelled();
      emitProgress({
        stage: "preparing_worktree",
        level: "info",
        message: `合规校验通过（代理：${routedTarget.provider}），正在召回记忆并准备隔离 Git Worktree...`,
      });

      // =====================================================================
      // Stage A: DocumentCollector -> owner_chief MemoryStore -> HandoffEngine
      // =====================================================================
      const stageA = await this.runStageA(jobId, email, startedAt, runOptions);

      targetRepoPathForCleanup = stageA.repoTarget.repoPath;
      worktreePathForCleanup = stageA.worktreePath;
      assertNotCancelled();

      // =====================================================================
      // Stage B: Isolated git worktree + WorktreeSandbox + Self-heal + Commit
      // =====================================================================
      const stageB = await this.runStageB(
        jobId,
        email,
        stageA,
        runOptions,
        () => {
          worktreeCreated = true;
        },
        {
          provider: routedTarget.provider,
          modelId: routedTarget.modelId,
        },
      );
      assertNotCancelled();

      // Extract structured deliverables directly via ArtifactResultBackdoor
      // (default v3 straight-to-email pipeline, skipping heavy Oracle second-review!).
      const totalInsertions = stageB.changedFiles.reduce((sum, f) => sum + f.additions, 0);
      const totalDeletions = stageB.changedFiles.reduce((sum, f) => sum + f.deletions, 0);
      const artifact = this.artifactBackdoor.extractArtifact({
        taskId: jobId,
        threadId: stageA.handoff.newThreadId,
        workspacePath: stageA.worktreePath,
        finalAssistantText: stageB.codingSummary ?? stageA.handoff.summary.goal,
        modifiedFiles: stageB.changedFiles.map((f) => f.path),
        diffStats: {
          filesChanged: stageB.changedFiles.length,
          insertions: totalInsertions,
          deletions: totalDeletions,
        },
        provider: stageB.tokenStats?.provider ?? routedTarget.provider,
        modelId: stageB.tokenStats?.model ?? routedTarget.modelId,
        branchName: stageA.branchName,
        commitSha: stageB.commitSha,
        testPassed: stageB.testPassed,
        skipGitInspection: true,
      });

      // =====================================================================
      // Optional Legacy Stage C: Only when caller explicitly enables Oracle review
      // =====================================================================
      const explicitReviewer = runOptions?.oracleReviewer ?? this.oracleReviewer;
      const shouldRunOracleReview =
        runOptions?.enableOracleReview === true ||
        (runOptions?.enableOracleReview !== false &&
          this.enableOracleReview !== false &&
          explicitReviewer !== undefined);

      if (shouldRunOracleReview) {
        emitProgress({
          stage: "verifying",
          level: "info",
          message: "正在执行 Oracle 只读风险审阅...",
          branchName: stageA.branchName,
        });
      }

      const stageC = shouldRunOracleReview
        ? await this.runStageC(jobId, stageA, stageB, runOptions)
        : {
            reviewThreadId: stageA.handoff.newThreadId,
            reviewComments: [
              `[ArtifactResultBackdoor 直出] 已跳过重型 Oracle 二次审查，直接基于 Diff 与单测输出生成完工早报。`,
              ...analyzeDiffStaticRisks(stageB.diff, stageB.changedFiles, stageB.testPassed),
            ],
          };
      const oracleReviewSkipped = !shouldRunOracleReview;

      assertNotCancelled();
      emitProgress({
        stage: "reporting",
        level: "info",
        message: "正在生成完工早报并触发 Stop 钩子与邮件回执...",
        branchName: stageA.branchName,
      });

      // =====================================================================
      // Stage D: Stop Hook + Rich HTML Morning Report + Mailer + Plugin Push
      // =====================================================================
      const stageD = await this.runStageD(
        jobId,
        startedAt,
        email,
        stageA,
        stageB,
        stageC,
        runOptions,
        {
          artifact,
          oracleReviewSkipped,
        },
      );

      if (shouldCleanupWorktree && worktreeCreated) {
        await this.removeWorktree(stageA.repoTarget.repoPath, stageA.worktreePath);
        worktreeCleaned = true;
      }

      this.processedMessageIds.add(normMsgId);
      emitProgress({
        stage: "completed",
        level: "info",
        message: `任务完成：分支 ${stageA.branchName}（变更 ${stageB.changedFiles.length} 个文件）`,
        branchName: stageA.branchName,
      });

      return {
        status: "completed",
        jobId,
        messageId: email.messageId,
        threadId: stageC.reviewThreadId,
        codingThreadId: stageA.handoff.newThreadId,
        reviewThreadId: stageC.reviewThreadId,
        branchName: stageA.branchName,
        baseBranch: stageB.baseBranch,
        baseCommitSha: stageB.baseCommitSha,
        commitSha: stageB.commitSha,
        worktreePath: stageA.worktreePath,
        worktreeCleaned,
        cleanedEmailText: stageA.cleanedEmailText,
        memoryContext: stageA.memoryHits,
        handoff: stageA.handoff,
        diff: stageB.diff,
        changedFiles: stageB.changedFiles,
        testCommand: stageA.repoTarget.testCommand,
        testOutput: stageB.testOutput,
        testPassed: stageB.testPassed,
        selfHealAttempts: stageB.attemptsUsed,
        reviewComments: stageC.reviewComments,
        stopHookResult: stageD.stopHookResult,
        tokenStats: stageD.tokenStats,
        report: stageD.report,
        reportHtml: stageD.reportHtml,
        mailReceipt: stageD.mailReceipt,
        notification: stageD.notification,
        deepLink: stageD.report.deepLink,
        artifact,
        oracleReviewSkipped,
        routedProvider: routedTarget.provider,
        routedModelId: routedTarget.modelId,
        routedReasoningEffort: routedTarget.reasoningEffort,
        secretaryBrain: effectiveSecretaryBrain,
      };
    } catch (error) {
      if (
        shouldCleanupWorktree &&
        worktreeCreated &&
        !worktreeCleaned &&
        targetRepoPathForCleanup !== undefined &&
        worktreePathForCleanup !== undefined
      ) {
        try {
          await this.removeWorktree(targetRepoPathForCleanup, worktreePathForCleanup);
        } catch {
          // Preserve original pipeline failure.
        }
      }
      throw error;
    } finally {
      this.inFlightMessageIds.delete(normMsgId);
    }
  }

  private collectCleanEmailBody(email: InboundEmailMessage): {
    cleanedEmailText: string;
    chunks: CollectorChunk[];
  } {
    const sourceRef = `email:${email.messageId}`;
    let chunks: CollectorChunk[] = [];

    if (email.rawRfc822 !== undefined && email.rawRfc822.trim().length > 0) {
      chunks = this.collector.collect({
        kind: "email",
        raw: email.rawRfc822,
        sourceRef,
      });
    } else if (email.textBody !== undefined && email.textBody.trim().length > 0) {
      chunks = this.collector.collect({
        kind: "email",
        raw: email.textBody,
        sourceRef,
      });
    } else if (email.htmlBody !== undefined && email.htmlBody.trim().length > 0) {
      chunks = this.collector.collect({
        kind: "html",
        raw: email.htmlBody,
        sourceRef,
      });
    }

    const cleanedEmailText =
      chunks.length > 0
        ? chunks
            .map((chunk) => chunk.text)
            .join("\n\n")
            .trim()
        : (email.subject ?? "").trim();

    return { cleanedEmailText, chunks };
  }

  private resolveTargetConfig(
    email: InboundEmailMessage,
    cleanedEmailText: string,
    runOptions?: FactoryRunOptions,
  ): FactoryRepoTarget {
    if (runOptions?.repoTarget !== undefined) {
      return runOptions.repoTarget;
    }

    const repoDirective =
      extractDirective(cleanedEmailText, "repo") ?? extractDirective(email.subject, "repo");
    if (repoDirective !== undefined && repoDirective in this.repos) {
      return this.repos[repoDirective]!;
    }

    const combinedText = `${email.subject}\n${cleanedEmailText}`.toLowerCase();
    for (const [key, candidate] of Object.entries(this.repos)) {
      if (combinedText.includes(key.toLowerCase())) {
        return candidate;
      }
    }

    if (this.defaultRepoTarget !== undefined) {
      return this.defaultRepoTarget;
    }

    throw new Error(
      `OvernightFactory could not resolve target repository for email "${email.subject}". Provide repoTarget or defaultRepoTarget.`,
    );
  }

  private async resolveUniqueBranchName(
    repoPath: string,
    subject: string,
    timestampMs: number,
  ): Promise<string> {
    const baseBranchName = buildFactoryBranchName(subject, timestampMs);
    if (!(await this.doesGitBranchExist(repoPath, baseBranchName))) {
      return baseBranchName;
    }
    const suffix = randomUUID().slice(0, 4);
    return `${baseBranchName}-${suffix}`;
  }

  private async doesGitBranchExist(repoPath: string, branchName: string): Promise<boolean> {
    try {
      await this.runGit(repoPath, ["show-ref", "--verify", "--quiet", `refs/heads/${branchName}`]);
      return true;
    } catch {
      return false;
    }
  }

  private async runStageA(
    jobId: string,
    email: InboundEmailMessage,
    startedAt: number,
    runOptions?: FactoryRunOptions,
  ): Promise<{
    cleanedEmailText: string;
    repoTarget: FactoryRepoTarget;
    repoSlug: string;
    workspaceNamespace: MemoryNamespace;
    memoryHits: MemoryQueryHit[];
    branchName: string;
    worktreePath: string;
    sourceThreadId: string;
    handoff: HandoffExecutionResult;
  }> {
    const { cleanedEmailText } = this.collectCleanEmailBody(email);
    const repoTarget = this.resolveTargetConfig(email, cleanedEmailText, runOptions);
    const repoSlug =
      repoTarget.repoSlug ??
      (basename(repoTarget.repoPath)
        .toLowerCase()
        .replace(/[^a-z0-9._-]+/g, "-") ||
        "default-repo");
    const workspaceNamespace: MemoryNamespace =
      repoTarget.workspaceNamespace ?? `workspace/${repoSlug}`;

    // Query MemoryStore using authoritative `owner_chief` scope across `workspace/<repo>` + `private/chief`.
    const memoryHits: MemoryQueryHit[] = [];
    if (this.memoryStore !== undefined) {
      const namespaces: MemoryNamespace[] = [workspaceNamespace, "private/chief"];
      const primaryQuery = extractSearchKeywords(email.subject, cleanedEmailText, repoSlug);

      const seenIds = new Set<string>();
      const pushHits = (hits: ReadonlyArray<MemoryQueryHit>) => {
        for (const hit of hits) {
          if (!seenIds.has(hit.entry.id)) {
            seenIds.add(hit.entry.id);
            memoryHits.push(hit);
          }
        }
      };

      const primaryRequest = this.identityGuard.bindCallerScope("owner_chief", {
        callerScope: "owner_chief",
        query: primaryQuery,
        namespaces,
        limit: 8,
        mode: "hybrid",
      });
      const primaryRes = await this.memoryStore.query(primaryRequest, "owner_chief");
      pushHits(primaryRes.hits);

      if (memoryHits.length === 0) {
        const fallbackRequest = this.identityGuard.bindCallerScope("owner_chief", {
          callerScope: "owner_chief",
          query: `${repoSlug} architecture convention stack test 规范 架构 技术栈`,
          namespaces,
          limit: 8,
          mode: "hybrid",
        });
        const fallbackRes = await this.memoryStore.query(fallbackRequest, "owner_chief");
        pushHits(fallbackRes.hits);
      }

      memoryHits.sort((a, b) => b.score - a.score);
    }

    const branchName = await this.resolveUniqueBranchName(
      repoTarget.repoPath,
      email.subject,
      email.receivedAt ?? startedAt,
    );

    this.trackRepoPath(repoTarget.repoPath);
    const defaultProjectWorktreeRoot = resolveFactoryWorktreeRootForRepo(repoTarget.repoPath);
    const worktreeRoot = this.worktreeBaseDir ?? defaultProjectWorktreeRoot;
    const worktreePath = runOptions?.worktreePath ?? join(worktreeRoot, jobId);

    const sourceThreadId = `factory-inbound-${jobId}`;
    const memorySummaryLines =
      memoryHits.length > 0
        ? memoryHits.map(
            (hit) =>
              `[${hit.entry.namespace}/${hit.entry.kind}] ${hit.entry.title}: ${hit.entry.content}`,
          )
        : ["（暂无命中历史仓库记忆，按标准严格工程规范执行）"];

    const transcript: HandoffTranscriptMessage[] = [
      {
        role: "user",
        content: [
          `Goal: ${email.subject.replace(/\[idea\]|#factory/gi, "").trim() || email.subject}`,
          `From: ${email.from}`,
          cleanedEmailText,
        ].join("\n\n"),
      },
      {
        role: "assistant",
        content: [
          `Decision: 创建隔离分支 ${branchName} 于工作树 ${worktreePath}，并在完成后执行验收测试 \`${repoTarget.testCommand}\`。`,
          `仓库技术栈与规范记忆（owner_chief 跨 ${workspaceNamespace} 与 private/chief 检索）：`,
          ...memorySummaryLines,
        ].join("\n"),
      },
    ];

    const handoff = await this.handoffEngine.executeHandoff({
      sourceThreadId,
      targetDialMode: "agent",
      targetWorkspace: worktreePath,
      targetBranch: branchName,
      additionalContext: [
        `目标仓库：${repoTarget.repoPath}`,
        `验收命令：${repoTarget.testCommand}`,
        `分支名称：${branchName}`,
      ].join("\n"),
      transcript,
    });

    return {
      cleanedEmailText,
      repoTarget,
      repoSlug,
      workspaceNamespace,
      memoryHits,
      branchName,
      worktreePath,
      sourceThreadId,
      handoff,
    };
  }

  // Egress proxy lifecycle: when the run policy enables egress, a local proxy is
  // started before Stage B and stopped on every exit path; its port is written
  // back into the inner policy so specs/env/SBPL all point at the live proxy.
  private async runStageB(
    jobId: string,
    email: InboundEmailMessage,
    stageA: {
      cleanedEmailText: string;
      repoTarget: FactoryRepoTarget;
      memoryHits: MemoryQueryHit[];
      branchName: string;
      worktreePath: string;
      handoff: HandoffExecutionResult;
    },
    runOptions: FactoryRunOptions | undefined,
    onWorktreeCreated: () => void,
    routedMeta?: { provider: string; modelId: string },
  ): Promise<{
    baseBranch: string;
    baseCommitSha: string;
    commitSha: string;
    diff: string;
    changedFiles: FactoryChangedFileStat[];
    testOutput: string;
    testPassed: boolean;
    attemptsUsed: number;
    codingSummary?: string;
    tokenStats?: Partial<MorningReportTokenStats>;
  }> {
    const policyForEgress = this.sandbox.createPolicy({
      worktreePath: stageA.worktreePath,
      writableTempDirs: runOptions?.writableTempDirs ?? this.writableTempDirs,
      egressEnabled: runOptions?.egressEnabled ?? this.egressEnabled,
      allowedDomains: runOptions?.allowedDomains ?? this.allowedDomains,
    });
    if (!policyForEgress.egress.enabled) {
      return this.runStageBInner(jobId, email, stageA, runOptions, onWorktreeCreated, routedMeta);
    }
    const egressProxy = this.sandbox.createEgressProxy(policyForEgress);
    await egressProxy.start();
    try {
      return await this.runStageBInner(
        jobId,
        email,
        stageA,
        runOptions,
        onWorktreeCreated,
        routedMeta,
        egressProxy,
      );
    } finally {
      await egressProxy.stop().catch(() => undefined);
    }
  }

  private async runStageBInner(
    jobId: string,
    email: InboundEmailMessage,
    stageA: {
      cleanedEmailText: string;
      repoTarget: FactoryRepoTarget;
      memoryHits: MemoryQueryHit[];
      branchName: string;
      worktreePath: string;
      handoff: HandoffExecutionResult;
    },
    runOptions: FactoryRunOptions | undefined,
    onWorktreeCreated: () => void,
    routedMeta?: { provider: string; modelId: string },
    egressProxy?: SandboxEgressProxy,
  ): Promise<{
    baseBranch: string;
    baseCommitSha: string;
    commitSha: string;
    diff: string;
    changedFiles: FactoryChangedFileStat[];
    testOutput: string;
    testPassed: boolean;
    attemptsUsed: number;
    codingSummary?: string;
    tokenStats?: Partial<MorningReportTokenStats>;
  }> {
    const codingExecutor = runOptions?.codingExecutor ?? this.codingExecutor;
    if (codingExecutor === undefined) {
      throw new Error(
        "OvernightFactory Stage B requires a CodingAgentExecutor (pass codingExecutor in options or runEmailPipeline).",
      );
    }

    if (runOptions?.signal?.aborted) {
      throw new OvernightTaskCancelledError();
    }

    const repoPath = stageA.repoTarget.repoPath;
    const [rawBaseBranch, rawBaseCommitSha] = await Promise.all([
      this.runGit(repoPath, ["rev-parse", "--abbrev-ref", "HEAD"]),
      this.runGit(repoPath, ["rev-parse", "HEAD"]),
    ]);
    const baseBranch = rawBaseBranch.trim();
    const baseCommitSha = rawBaseCommitSha.trim();

    mkdirSync(dirname(stageA.worktreePath), { recursive: true });
    await this.runGit(repoPath, [
      "worktree",
      "add",
      "-b",
      stageA.branchName,
      stageA.worktreePath,
      "HEAD",
    ]);
    onWorktreeCreated();

    runOptions?.onProgress?.({
      stage: "preparing_worktree",
      level: "info",
      message: `已创建隔离分支 ${stageA.branchName}（基于 ${baseBranch}@${baseCommitSha.slice(0, 7)}）`,
      branchName: stageA.branchName,
      worktreePath: stageA.worktreePath,
    });

    const activeWorktreeBranch = (
      await this.runGit(stageA.worktreePath, ["rev-parse", "--abbrev-ref", "HEAD"])
    ).trim();
    if (
      activeWorktreeBranch === "main" ||
      activeWorktreeBranch === "master" ||
      activeWorktreeBranch !== stageA.branchName
    ) {
      throw new Error(
        `Safety check failed: worktree branch "${activeWorktreeBranch}" must equal isolated branch "${stageA.branchName}" and never mutate main/master.`,
      );
    }

    const policy = this.sandbox.createPolicy({
      worktreePath: stageA.worktreePath,
      writableTempDirs: runOptions?.writableTempDirs ?? this.writableTempDirs,
      egressEnabled: runOptions?.egressEnabled ?? this.egressEnabled,
      allowedDomains: runOptions?.allowedDomains ?? this.allowedDomains,
    });
    if (egressProxy !== undefined) {
      policy.egress.proxyPort = egressProxy.getPort();
    }
    const isolationSpec = this.sandbox.buildIsolationSpec(policy, process.execPath, []);

    const sessionId = `factory-sess-${jobId}`;
    const threadId = stageA.handoff.newThreadId;
    const testTimeoutMs = runOptions?.testTimeoutMs ?? this.testTimeoutMs;
    const maxAttempts = Math.max(1, runOptions?.maxSelfHealAttempts ?? this.maxSelfHealAttempts);
    const taskDeadlineMs = runOptions?.taskDeadlineMs ?? this.taskDeadlineMs;
    const taskDeadlineAtMs = taskDeadlineMs !== undefined ? this.now() + taskDeadlineMs : undefined;
    const remainingTaskMs = (): number | undefined =>
      taskDeadlineAtMs === undefined ? undefined : Math.max(0, taskDeadlineAtMs - this.now());
    const assertTaskDeadline = (): void => {
      if (taskDeadlineAtMs !== undefined && this.now() >= taskDeadlineAtMs) {
        throw new Error(
          `OvernightFactory task deadline exceeded (${taskDeadlineMs}ms total budget across attempts and tests).`,
        );
      }
    };

    await this.hookBus.emit({
      event: "SessionStart",
      sessionId,
      threadId,
      permissionMode: "auto",
      toolName: "overnight_factory_stage_b",
      toolInput: {
        worktreePath: stageA.worktreePath,
        branchName: stageA.branchName,
      },
      timestamp: this.now(),
    });

    const resolveWorktreeTarget = (filePath: string): string =>
      isAbsolute(filePath) ? resolve(filePath) : resolve(stageA.worktreePath, filePath);

    const tools = {
      readFile: async (filePath: string): Promise<string> => {
        const resolved = resolveWorktreeTarget(filePath);
        const pre = await this.hookBus.emit({
          event: "PreToolUse",
          sessionId,
          threadId,
          permissionMode: "auto",
          toolName: "read_file",
          toolInput: { filePath: resolved },
          timestamp: this.now(),
        });
        if (pre.decision === "block") {
          throw new Error(pre.feedback ?? `PreToolUse blocked read_file on ${resolved}`);
        }
        const content = readFileSync(resolved, "utf8");
        await this.hookBus.emit({
          event: "PostToolUse",
          sessionId,
          threadId,
          permissionMode: "auto",
          toolName: "read_file",
          toolInput: { filePath: resolved },
          toolOutput: { bytes: Buffer.byteLength(content, "utf8") },
          timestamp: this.now(),
        });
        return content;
      },
      assertWriteAllowed: (filePath: string): void => {
        const resolved = resolveWorktreeTarget(filePath);
        this.sandbox.assertWriteTargetAllowed(policy, resolved);
      },
      isWriteAllowed: (filePath: string): boolean => {
        const resolved = resolveWorktreeTarget(filePath);
        return this.sandbox.isWriteTargetAllowed(policy, resolved);
      },
      writeFile: async (filePath: string, content: string): Promise<string> => {
        const resolved = resolveWorktreeTarget(filePath);
        this.sandbox.assertWriteTargetAllowed(policy, resolved);
        const pre = await this.hookBus.emit({
          event: "PreToolUse",
          sessionId,
          threadId,
          permissionMode: "auto",
          toolName: "write_file",
          toolInput: { filePath: resolved, bytes: Buffer.byteLength(content) },
          timestamp: this.now(),
        });
        if (pre.decision === "block") {
          throw new Error(pre.feedback ?? `PreToolUse blocked write_file on ${resolved}`);
        }
        mkdirSync(dirname(resolved), { recursive: true });
        const tmpPath = `${resolved}.tmp-${process.pid}-${randomUUID()}`;
        try {
          writeFileSync(tmpPath, content, "utf8");
          renameSync(tmpPath, resolved);
        } catch (err) {
          try {
            rmSync(tmpPath, { force: true });
          } catch {
            // ignore cleanup failure
          }
          throw err;
        }
        await this.hookBus.emit({
          event: "PostToolUse",
          sessionId,
          threadId,
          permissionMode: "auto",
          toolName: "write_file",
          toolInput: { filePath: resolved },
          toolOutput: { written: true },
          timestamp: this.now(),
        });
        return resolved;
      },
      runCommand: async (command: string): Promise<FactoryCommandResult> => {
        const pre = await this.hookBus.emit({
          event: "PreToolUse",
          sessionId,
          threadId,
          permissionMode: "auto",
          toolName: "run_command",
          toolInput: { command },
          timestamp: this.now(),
        });
        if (pre.decision === "block") {
          throw new Error(pre.feedback ?? `PreToolUse blocked command: ${command}`);
        }
        assertTaskDeadline();
        const remainingForTest = remainingTaskMs();
        const cmdResult = await this.executeSandboxedCommand(
          command,
          stageA.worktreePath,
          policy,
          remainingForTest !== undefined
            ? Math.min(testTimeoutMs, remainingForTest)
            : testTimeoutMs,
          runOptions?.signal,
        );
        await this.hookBus.emit({
          event: "PostToolUse",
          sessionId,
          threadId,
          permissionMode: "auto",
          toolName: "run_command",
          toolInput: { command },
          toolOutput: { exitCode: cmdResult.exitCode },
          timestamp: this.now(),
        });
        return cmdResult;
      },
    };

    let lastTestFailure: string | undefined;
    let testOutput = "";
    let testPassed = false;
    let attemptsUsed = 0;
    let codingResult: CodingAgentExecutionResult | undefined;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      if (runOptions?.signal?.aborted) {
        throw new OvernightTaskCancelledError();
      }
      assertTaskDeadline();
      attemptsUsed = attempt;
      runOptions?.onProgress?.({
        stage: "running_agent",
        level: "info",
        message: `正在执行编码代理（第 ${attempt}/${maxAttempts} 轮）...`,
        branchName: stageA.branchName,
        worktreePath: stageA.worktreePath,
      });
      const execRes = await codingExecutor({
        jobId,
        threadId,
        attempt,
        maxAttempts,
        worktreePath: stageA.worktreePath,
        branchName: stageA.branchName,
        handoff: stageA.handoff,
        memoryHits: stageA.memoryHits,
        email,
        cleanedEmailText: stageA.cleanedEmailText,
        testCommand: stageA.repoTarget.testCommand,
        ...(lastTestFailure !== undefined ? { lastTestFailure } : {}),
        ...(routedMeta?.provider ? { routedProvider: routedMeta.provider } : {}),
        ...(() => {
          const remainingMs = remainingTaskMs();
          const configuredMs = runOptions?.agentTimeoutMs;
          const effectiveMs =
            remainingMs !== undefined
              ? Math.min(configuredMs ?? remainingMs, remainingMs)
              : configuredMs;
          return effectiveMs !== undefined ? { timeoutMs: effectiveMs } : {};
        })(),
        ...(routedMeta?.modelId ? { routedModelId: routedMeta.modelId } : {}),
        ...(runOptions?.signal ? { signal: runOptions.signal } : {}),
        onLog: (message, level = "info") => {
          runOptions?.onProgress?.({
            stage: "running_agent",
            level,
            message,
            branchName: stageA.branchName,
            worktreePath: stageA.worktreePath,
          });
        },
        sandbox: this.sandbox,
        sandboxPolicy: policy,
        isolationSpec,
        hookBus: this.hookBus,
        tools,
      });
      if (execRes !== undefined) {
        codingResult = execRes;
      }

      if (runOptions?.signal?.aborted) {
        throw new OvernightTaskCancelledError();
      }
      runOptions?.onProgress?.({
        stage: "verifying",
        level: "info",
        message: `正在运行验收测试：${stageA.repoTarget.testCommand}`,
        branchName: stageA.branchName,
      });
      const testRun = await tools.runCommand(stageA.repoTarget.testCommand);
      testOutput = testRun.combinedOutput;
      testPassed = testRun.exitCode === 0;
      if (testPassed) {
        runOptions?.onProgress?.({
          stage: "verifying",
          level: "info",
          message: "验收测试通过。",
          branchName: stageA.branchName,
        });
        break;
      }
      runOptions?.onProgress?.({
        stage: "verifying",
        level: "warn",
        message: `第 ${attempt} 轮验收测试未通过（退出码 ${testRun.exitCode}）${attempt < maxAttempts ? "，准备进入自愈重试" : ""}`,
        branchName: stageA.branchName,
      });
      lastTestFailure = testOutput;
    }

    if (!testPassed) {
      throw new Error(
        `OvernightFactory Stage B tests failed after ${attemptsUsed} attempt(s) for command "${stageA.repoTarget.testCommand}":\n${testOutput}`,
      );
    }

    // Stage ONLY concrete changed/untracked files inside worktree (never `git add .` / `-A`).
    const filesToStage = await this.collectGitChangedPaths(stageA.worktreePath);
    if (filesToStage.length === 0) {
      if (runOptions?.allowNoFileChanges === true) {
        return {
          baseBranch,
          baseCommitSha,
          commitSha: baseCommitSha,
          diff: "",
          changedFiles: [],
          testOutput,
          testPassed,
          attemptsUsed,
          ...(codingResult?.summary !== undefined ? { codingSummary: codingResult.summary } : {}),
          ...(codingResult?.tokenStats !== undefined
            ? { tokenStats: codingResult.tokenStats }
            : {}),
        };
      }
      throw new Error(
        `OvernightFactory Stage B produced no file changes in worktree "${stageA.worktreePath}".`,
      );
    }

    await this.runGit(stageA.worktreePath, ["add", "--", ...filesToStage]);

    const commitMessage = `feat(factory): ${stageA.handoff.summary.goal.slice(0, 72).replace(/\r?\n/g, " ")}`;
    const commitArgs = await this.buildGitCommitArgs(stageA.worktreePath, commitMessage);
    await this.runGit(stageA.worktreePath, commitArgs);

    const [rawCommitSha, diff, changedFiles] = await Promise.all([
      this.runGit(stageA.worktreePath, ["rev-parse", "HEAD"]),
      this.runGit(stageA.worktreePath, ["diff", "HEAD~1"]),
      this.collectDiffStats(stageA.worktreePath),
    ]);
    const commitSha = rawCommitSha.trim();

    return {
      baseBranch,
      baseCommitSha,
      commitSha,
      diff,
      changedFiles,
      testOutput,
      testPassed,
      attemptsUsed,
      ...(codingResult?.summary !== undefined ? { codingSummary: codingResult.summary } : {}),
      ...(codingResult?.tokenStats !== undefined ? { tokenStats: codingResult.tokenStats } : {}),
    };
  }

  private async runStageC(
    jobId: string,
    stageA: {
      branchName: string;
      worktreePath: string;
      repoTarget: FactoryRepoTarget;
      handoff: HandoffExecutionResult;
    },
    stageB: {
      diff: string;
      changedFiles: FactoryChangedFileStat[];
      testOutput: string;
      testPassed: boolean;
    },
    runOptions?: FactoryRunOptions,
  ): Promise<{
    reviewThreadId: string;
    reviewComments: string[];
    reviewTokenStats?: Partial<MorningReportTokenStats>;
  }> {
    const reviewHandoff = await this.handoffEngine.executeHandoff({
      sourceThreadId: stageA.handoff.newThreadId,
      targetDialMode: "review",
      targetWorkspace: stageA.worktreePath,
      targetBranch: stageA.branchName,
      additionalContext: `只读审阅分支 ${stageA.branchName} 的 git diff 与单测结果。`,
      transcript: [
        {
          role: "assistant",
          content: `Goal: 对分支 ${stageA.branchName} 执行独立只读 Review。\n变更文件：${stageB.changedFiles.map((f) => f.path).join(", ")}`,
          touchedFiles: stageB.changedFiles.map((f) => f.path),
        },
      ],
    });

    const reviewThreadId = reviewHandoff.newThreadId;
    this.handoffEngine.setDialMode(reviewThreadId, "review");

    // Enforce read-only invariant in Review dial mode.
    if (
      isToolAllowedInDialMode("review", "write_file") ||
      this.handoffEngine.isToolAllowedForThread(reviewThreadId, "write_file")
    ) {
      throw new Error(
        `Dial mode invariant violated: write_file must be denied in review mode for thread "${reviewThreadId}".`,
      );
    }

    const assertReadOnlyTool = (toolName: string): void => {
      this.handoffEngine.assertToolAllowedForThread(reviewThreadId, toolName);
    };

    assertReadOnlyTool("git_diff");
    assertReadOnlyTool("read_file");

    const heuristicFindings = analyzeDiffStaticRisks(
      stageB.diff,
      stageB.changedFiles,
      stageB.testPassed,
    );

    const oracleReviewer = runOptions?.oracleReviewer ?? this.oracleReviewer;
    let customComments: string[] = [];
    let reviewTokenStats: Partial<MorningReportTokenStats> | undefined;

    if (oracleReviewer !== undefined) {
      const reviewResult = await oracleReviewer({
        jobId,
        reviewThreadId,
        codingThreadId: stageA.handoff.newThreadId,
        branchName: stageA.branchName,
        worktreePath: stageA.worktreePath,
        diff: stageB.diff,
        changedFiles: stageB.changedFiles,
        testCommand: stageA.repoTarget.testCommand,
        testOutput: stageB.testOutput,
        testPassed: stageB.testPassed,
        handoff: reviewHandoff,
        heuristicFindings,
        assertReadOnlyTool,
      });

      if (Array.isArray(reviewResult)) {
        customComments = reviewResult;
      } else {
        customComments = reviewResult.comments;
        reviewTokenStats = reviewResult.tokenStats;
      }
    }

    const mergedComments: string[] = [];
    const seen = new Set<string>();
    const appendComment = (item: string) => {
      const cleaned = item.trim();
      if (cleaned.length === 0) {
        return;
      }
      if (!seen.has(cleaned)) {
        seen.add(cleaned);
        mergedComments.push(cleaned);
      }
    };

    for (const c of customComments) {
      appendComment(c);
    }
    for (const h of heuristicFindings) {
      if (customComments.length > 0 && h.startsWith("[Review OK]")) {
        continue;
      }
      appendComment(h);
    }

    return {
      reviewThreadId,
      reviewComments: mergedComments,
      ...(reviewTokenStats !== undefined ? { reviewTokenStats } : {}),
    };
  }

  private async runStageD(
    jobId: string,
    startedAt: number,
    email: InboundEmailMessage,
    stageA: {
      repoSlug: string;
      repoTarget: FactoryRepoTarget;
      branchName: string;
      handoff: HandoffExecutionResult;
    },
    stageB: {
      commitSha: string;
      diff: string;
      changedFiles: FactoryChangedFileStat[];
      testOutput: string;
      testPassed: boolean;
      codingSummary?: string;
      tokenStats?: Partial<MorningReportTokenStats>;
    },
    stageC: {
      reviewThreadId: string;
      reviewComments: string[];
      reviewTokenStats?: Partial<MorningReportTokenStats>;
    },
    runOptions?: FactoryRunOptions,
    backdoorMeta?: {
      artifact?: DispatchTaskArtifact;
      oracleReviewSkipped?: boolean;
    },
  ): Promise<{
    stopHookResult: HookDispatchResult;
    tokenStats: MorningReportTokenStats;
    report: FactoryMorningReport;
    reportHtml: string;
    mailReceipt?: OutboundMailReceipt;
    notification?: FactoryPluginNotification;
  }> {
    const completedAt = this.now();
    const deepLink = buildReviewDeepLink(stageC.reviewThreadId);
    const summary = extractSummarySentence(
      stageB.codingSummary,
      stageA.handoff,
      stageB.changedFiles,
      stageB.testPassed,
    );

    const tokenStats = this.mergeTokenStats(stageB.tokenStats, stageC.reviewTokenStats);

    const stopHookResult = await this.hookBus.emit({
      event: "Stop",
      sessionId: `factory-sess-${jobId}`,
      threadId: stageC.reviewThreadId,
      permissionMode: "auto",
      toolName: "overnight_factory_report",
      toolInput: {
        jobId,
        branchName: stageA.branchName,
        commitSha: stageB.commitSha,
        changedFilesCount: stageB.changedFiles.length,
        testPassed: stageB.testPassed,
      },
      toolOutput: {
        summary,
        deepLink,
        tokenStats,
      },
      timestamp: completedAt,
    });

    if (stopHookResult.decision === "block") {
      throw new Error(
        stopHookResult.feedback ??
          `Stop hook blocked OvernightFactory report delivery for job "${jobId}".`,
      );
    }

    const report: FactoryMorningReport = {
      jobId,
      threadId: stageC.reviewThreadId,
      branchName: stageA.branchName,
      summary,
      changedFilesCount: stageB.changedFiles.length,
      reviewComments: stageC.reviewComments,
      deepLink,
      emailSubject: email.subject,
      repoName: stageA.repoSlug,
      commitSha: stageB.commitSha,
      changedFiles: stageB.changedFiles,
      diff: stageB.diff,
      testCommand: stageA.repoTarget.testCommand,
      testOutput: stageB.testOutput,
      testPassed: stageB.testPassed,
      tokenStats,
      ...(backdoorMeta?.artifact !== undefined ? { artifact: backdoorMeta.artifact } : {}),
      ...(backdoorMeta?.oracleReviewSkipped !== undefined
        ? { oracleReviewSkipped: backdoorMeta.oracleReviewSkipped }
        : {}),
      completedAt,
      durationMs: Math.max(0, completedAt - startedAt),
    };

    const reportHtml = this.renderMorningReportHtml(report);

    const mailer = runOptions?.outboundMailer ?? this.outboundMailer;
    let mailReceipt: OutboundMailReceipt | undefined;
    if (mailer !== undefined) {
      const recipient = runOptions?.reportRecipient ?? extractEmailAddressOnly(email.from);
      if (recipient.length > 0) {
        mailReceipt = await mailer.send({
          to: [recipient],
          subject: `[${BRAND.appName} 夜间工场早报] ${email.subject}`,
          html: reportHtml,
          text: [
            `${BRAND.appName} 夜间工场完工早报`,
            `成果总结：${report.summary}`,
            `交付分支：${report.branchName} (${stageB.commitSha})`,
            `变更文件数：${report.changedFilesCount}`,
            `Oracle 评语：\n${report.reviewComments.map((c) => `- ${c}`).join("\n")}`,
            `Token 消耗：${tokenStats.totalTokens}（估算 $${tokenStats.estimatedCostUsd.toFixed(4)}）`,
            `工作台审阅深链：${deepLink}`,
          ].join("\n\n"),
          inReplyTo: email.messageId,
          references: [email.messageId],
          threadId: report.threadId,
        });
      }
    }

    const notifyPlugins = runOptions?.onNotifyPlugins ?? this.onNotifyPlugins;
    let notification: FactoryPluginNotification | undefined;
    if (notifyPlugins !== undefined) {
      const islandCard: IslandHookEvent = {
        cardId: `island-factory-${jobId}`,
        kind: "factory_complete",
        title: `${BRAND.appName} 夜间工场完工 · ${stageA.repoSlug}`,
        subtitle: report.summary,
        deepLink,
        actions: ["open_workbench", "dismiss"],
        createdAt: completedAt,
      };
      notification = {
        jobId,
        threadId: report.threadId,
        branchName: report.branchName,
        title: islandCard.title,
        summary: report.summary,
        changedFilesCount: report.changedFilesCount,
        testPassed: stageB.testPassed,
        reviewComments: [...report.reviewComments],
        deepLink,
        estimatedCostUsd: tokenStats.estimatedCostUsd,
        totalTokens: tokenStats.totalTokens,
        islandCard,
        shortMessage: `【${BRAND.appName} 早报】${report.summary} | 分支 ${report.branchName} | ${deepLink}`,
      };
      await notifyPlugins(notification);
    }

    return {
      stopHookResult,
      tokenStats,
      report,
      reportHtml,
      ...(mailReceipt !== undefined ? { mailReceipt } : {}),
      ...(notification !== undefined ? { notification } : {}),
    };
  }

  private mergeTokenStats(
    codingStats?: Partial<MorningReportTokenStats>,
    reviewStats?: Partial<MorningReportTokenStats>,
  ): MorningReportTokenStats {
    const inputTokens = (codingStats?.inputTokens ?? 0) + (reviewStats?.inputTokens ?? 0);
    const outputTokens = (codingStats?.outputTokens ?? 0) + (reviewStats?.outputTokens ?? 0);
    const explicitTotal = (codingStats?.totalTokens ?? 0) + (reviewStats?.totalTokens ?? 0);
    const totalTokens = explicitTotal > 0 ? explicitTotal : inputTokens + outputTokens;
    const estimatedCostUsd =
      (codingStats?.estimatedCostUsd ?? 0) + (reviewStats?.estimatedCostUsd ?? 0);

    const model = codingStats?.model ?? reviewStats?.model;
    const provider = codingStats?.provider ?? reviewStats?.provider;
    return {
      inputTokens,
      outputTokens,
      totalTokens,
      estimatedCostUsd,
      ...(model !== undefined ? { model } : {}),
      ...(provider !== undefined ? { provider } : {}),
    };
  }

  private async runGit(cwd: string, args: string[]): Promise<string> {
    const { stdout } = await execFileAsync("git", args, {
      cwd,
      env: sanitizeChildEnv(process.env),
      encoding: "utf8",
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024,
    });
    return stdout;
  }

  private async buildGitCommitArgs(worktreePath: string, message: string): Promise<string[]> {
    let hasName = false;
    let hasEmail = false;
    try {
      const configRaw = await this.runGit(worktreePath, [
        "config",
        "--get-regexp",
        "^user\\.(name|email)$",
      ]);
      for (const line of configRaw.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (
          trimmed.startsWith("user.name ") &&
          trimmed.slice("user.name ".length).trim().length > 0
        ) {
          hasName = true;
        } else if (
          trimmed.startsWith("user.email ") &&
          trimmed.slice("user.email ".length).trim().length > 0
        ) {
          hasEmail = true;
        }
      }
    } catch {
      hasName = false;
      hasEmail = false;
    }

    const args: string[] = [];
    if (!hasName) {
      args.push("-c", `user.name=${BRAND.appName} Overnight Factory`);
    }
    if (!hasEmail) {
      args.push("-c", `user.email=factory@${BRAND.appSlug}.local`);
    }
    args.push("commit", "-m", message);
    return args;
  }

  private async collectGitChangedPaths(worktreePath: string): Promise<string[]> {
    const raw = await this.runGit(worktreePath, [
      "-c",
      "core.quotePath=false",
      "status",
      "--porcelain=v1",
      "-z",
      "-uall",
    ]);

    const tokens = raw.split("\0").filter((t) => t.length > 0);
    const files: string[] = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const entry = tokens[i]!;
      if (entry.length < 4) {
        continue;
      }
      const statusCode = entry.slice(0, 2);
      const filePath = entry.slice(3);
      if (filePath.length > 0) {
        files.push(filePath);
      }
      // Renamed or copied porcelain -z entries have an extra old-path token immediately after.
      if (statusCode.includes("R") || statusCode.includes("C")) {
        i += 1;
      }
    }
    return [...new Set(files)];
  }

  private async collectDiffStats(worktreePath: string): Promise<FactoryChangedFileStat[]> {
    const [numstatRaw, nameStatusRaw] = await Promise.all([
      this.runGit(worktreePath, ["diff", "--numstat", "HEAD~1"]),
      this.runGit(worktreePath, ["diff", "--name-status", "HEAD~1"]),
    ]);

    const statusByPath = new Map<string, FactoryChangedFileStat["status"]>();
    for (const line of nameStatusRaw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed.length === 0) {
        continue;
      }
      const parts = trimmed.split("\t");
      const code = parts[0]?.[0] ?? "M";
      const filePath = parts[parts.length - 1] ?? "";
      if (filePath.length === 0) {
        continue;
      }
      const mapped: FactoryChangedFileStat["status"] =
        code === "A" ? "added" : code === "D" ? "deleted" : code === "R" ? "renamed" : "modified";
      statusByPath.set(filePath, mapped);
    }

    const stats: FactoryChangedFileStat[] = [];
    for (const line of numstatRaw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed.length === 0) {
        continue;
      }
      const parts = trimmed.split("\t");
      if (parts.length < 3) {
        continue;
      }
      const addStr = parts[0]!;
      const delStr = parts[1]!;
      const filePath = parts.slice(2).join("\t");
      const additions = /^\d+$/.test(addStr) ? Number.parseInt(addStr, 10) : 0;
      const deletions = /^\d+$/.test(delStr) ? Number.parseInt(delStr, 10) : 0;
      stats.push({
        path: filePath,
        status: statusByPath.get(filePath) ?? "modified",
        additions,
        deletions,
      });
    }
    return stats;
  }

  private async removeWorktree(repoPath: string, worktreePath: string): Promise<void> {
    try {
      await this.runGit(repoPath, ["worktree", "remove", "--force", worktreePath]);
    } finally {
      if (existsSync(worktreePath)) {
        rmSync(worktreePath, { recursive: true, force: true });
      }
      try {
        await this.runGit(repoPath, ["worktree", "prune"]);
      } catch {
        // Ignore prune failures.
      }
    }
  }

  private async executeSandboxedCommand(
    command: string,
    cwd: string,
    policy: WorktreeSandboxPolicy,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<FactoryCommandResult> {
    if (signal?.aborted) {
      throw new OvernightTaskCancelledError();
    }
    const hasShellMeta = /[|&;<>`$\n]/.test(command);
    let executable = command;
    let args: string[] = [];
    let useShell = hasShellMeta;

    if (!hasShellMeta) {
      const parsed = splitCommandLine(command);
      if (parsed.length === 0 || parsed[0] === undefined) {
        throw new Error("Command line cannot be empty.");
      }
      executable = parsed[0];
      args = parsed.slice(1);
      if (process.platform === "win32" && isAbsolute(executable) && !existsSync(executable)) {
        let candidate = executable;
        for (let i = 1; i < parsed.length; i += 1) {
          candidate = `${candidate} ${parsed[i]!}`;
          if (existsSync(candidate)) {
            executable = candidate;
            args = parsed.slice(i + 1);
            break;
          }
        }
      }
      if (
        process.platform === "win32" &&
        (/\.(?:cmd|bat)$/i.test(executable) ||
          ["npm", "pnpm", "npx", "yarn"].includes(executable.toLowerCase()))
      ) {
        useShell = true;
        executable = command;
        args = [];
      }
    }

    // Build the isolation spec for the actual spawn target so the macOS
    // sandbox-exec wrapper (when selected) enforces write/network policy on
    // the real child process, not just its environment. Other backends keep
    // the historical direct spawn with the spec's scrubbed env.
    const targetExecutable = useShell && process.platform !== "win32" ? "/bin/sh" : executable;
    const targetArgs = useShell && process.platform !== "win32" ? ["-c", command] : args;
    const isolationSpec = this.sandbox.buildIsolationSpec(policy, targetExecutable, targetArgs);
    let spawnExecutable = executable;
    let spawnArgs = args;
    let spawnShell = useShell;
    if (isolationSpec.backend === "sandbox-exec") {
      spawnExecutable = isolationSpec.command;
      spawnArgs = isolationSpec.args;
      spawnShell = false;
    }

    const childEnv: Record<string, string> = { ...isolationSpec.env };
    // Prevent Node's `node --test` recursion guard from silently skipping isolated worktree tests
    // when OvernightFactory itself is executed inside a parent `node --test` process.
    delete childEnv.NODE_TEST_CONTEXT;

    return new Promise<FactoryCommandResult>((resolveResult, rejectResult) => {
      if (signal?.aborted) {
        rejectResult(new OvernightTaskCancelledError());
        return;
      }
      let settled = false;
      let stdout = "";
      let stderr = "";
      const stdoutDec = new StringDecoder("utf8");
      const stderrDec = new StringDecoder("utf8");

      const child = spawn(spawnExecutable, spawnArgs, {
        cwd,
        env: childEnv,
        shell: spawnShell,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });

      const onAbort = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          child.kill("SIGTERM");
        } catch {
          // Ignore kill failures.
        }
        rejectResult(new OvernightTaskCancelledError());
      };
      signal?.addEventListener("abort", onAbort, { once: true });

      const timer = setTimeout(() => {
        if (settled) {
          return;
        }
        settled = true;
        signal?.removeEventListener("abort", onAbort);
        try {
          child.kill("SIGTERM");
        } catch {
          // Ignore kill failures.
        }
        rejectResult(new Error(`Command timed out after ${timeoutMs}ms: ${command}`));
      }, timeoutMs);

      child.stdout?.on("data", (chunk: Buffer | string) => {
        const text = typeof chunk === "string" ? chunk : stdoutDec.write(chunk);
        if (stdout.length < 512 * 1024) {
          stdout += text;
        }
      });

      child.stderr?.on("data", (chunk: Buffer | string) => {
        const text = typeof chunk === "string" ? chunk : stderrDec.write(chunk);
        if (stderr.length < 512 * 1024) {
          stderr += text;
        }
      });

      child.once("error", (err: Error) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        rejectResult(err);
      });

      child.once("close", (code) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        stdout += stdoutDec.end();
        stderr += stderrDec.end();
        const combinedOutput = [stdout.trim(), stderr.trim()]
          .filter((s) => s.length > 0)
          .join("\n");
        resolveResult({
          exitCode: code ?? 1,
          stdout,
          stderr,
          combinedOutput,
        });
      });
    });
  }

  private renderDiffHtmlBlock(rawDiff: string | undefined): string {
    if (rawDiff === undefined || rawDiff.trim().length === 0) {
      return `<div style="padding:12px 14px;background:#f6f8fa;border:1px solid #d0d7de;border-radius:8px;color:#57606a;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;">（无代码 Diff 内容）</div>`;
    }

    const lines = rawDiff.replace(/\r\n?/g, "\n").split("\n");
    const maxLines = 400;
    const truncated = lines.length > maxLines;
    const visibleLines = truncated ? lines.slice(0, maxLines) : lines;

    const renderedLines = visibleLines.map((line) => {
      const escaped = line.length > 0 ? escapeHtml(line) : "&nbsp;";
      if (line.startsWith("+++") || line.startsWith("---")) {
        return `<div style="padding:1px 10px;background:#f6f8fa;color:#57606a;font-weight:600;white-space:pre-wrap;word-break:break-all;">${escaped}</div>`;
      }
      if (line.startsWith("diff --git") || line.startsWith("index ")) {
        return `<div style="padding:2px 10px;background:#f1f5f9;color:#475569;font-weight:600;border-top:1px solid #e2e8f0;white-space:pre-wrap;word-break:break-all;">${escaped}</div>`;
      }
      if (line.startsWith("@@")) {
        return `<div style="padding:2px 10px;background:#ddf4ff;color:#0550ae;font-weight:600;white-space:pre-wrap;word-break:break-all;">${escaped}</div>`;
      }
      if (line.startsWith("+")) {
        return `<div data-diff="add" style="padding:1px 10px;background:#dafbe1;color:#116329;white-space:pre-wrap;word-break:break-all;">${escaped}</div>`;
      }
      if (line.startsWith("-")) {
        return `<div data-diff="del" style="padding:1px 10px;background:#ffebe9;color:#cf222e;white-space:pre-wrap;word-break:break-all;">${escaped}</div>`;
      }
      return `<div style="padding:1px 10px;background:#ffffff;color:#24292f;white-space:pre-wrap;word-break:break-all;">${escaped}</div>`;
    });

    if (truncated) {
      renderedLines.push(
        `<div style="padding:6px 10px;background:#f6f8fa;color:#57606a;font-style:italic;">... 已截断其余 ${lines.length - maxLines} 行 Diff</div>`,
      );
    }

    return `<div style="border:1px solid #d0d7de;border-radius:8px;overflow:hidden;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;line-height:1.55;">${renderedLines.join("")}</div>`;
  }

  private renderDraftConfirmationHtml(input: {
    jobId: string;
    subject: string;
    branchName: string;
    worktreePath: string;
    memoryContextSummary?: string;
    deepLink: string;
    reason: string;
  }): string {
    const safeAppName = escapeHtml(BRAND.appName);
    const safeSubject = escapeHtml(input.subject);
    const safeJobId = escapeHtml(input.jobId);
    const safeBranch = escapeHtml(input.branchName);
    const safeWorktree = escapeHtml(input.worktreePath);
    const safeReason = escapeHtml(input.reason);
    const safeDeepLink = escapeHtml(input.deepLink);
    const safeMemory = input.memoryContextSummary
      ? escapeHtml(input.memoryContextSummary)
      : "（未命中额外记忆条目）";

    return [
      `<!doctype html>`,
      `<html lang="zh-CN">`,
      `<head><meta charset="utf-8"><title>${safeAppName} 个人版 AGY 草稿待确认</title></head>`,
      `<body style="margin:0;padding:24px 12px;background:#f4f6fb;color:#0f172a;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'PingFang SC','Microsoft YaHei',sans-serif;">`,
      `<div style="max-width:720px;margin:0 auto;background:#ffffff;border:1px solid #f59e0b;border-radius:14px;overflow:hidden;">`,
      `<div style="padding:20px 24px;background:#fffbeb;border-bottom:1px solid #fde68a;">`,
      `<div style="font-size:12px;font-weight:700;color:#b45309;">${safeAppName} · 个人版 Antigravity（AGY）硬锁定安全拦截</div>`,
      `<h1 style="margin:6px 0 0 0;font-size:18px;color:#78350f;">任务已就位至 Draft-Only 草稿，等待本人桌面端确认放行</h1>`,
      `</div>`,
      `<div style="padding:20px 24px;font-size:14px;line-height:1.65;color:#1e293b;">`,
      `<p style="margin:0 0 12px 0;">${safeReason}</p>`,
      `<ul style="margin:0 0 16px 0;padding-left:20px;">`,
      `<li><strong>原始主题：</strong>${safeSubject}</li>`,
      `<li><strong>任务 ID：</strong><code>${safeJobId}</code></li>`,
      `<li><strong>隔离分支：</strong><code>${safeBranch}</code></li>`,
      `<li><strong>Worktree 目录：</strong><code>${safeWorktree}</code></li>`,
      `<li><strong>已召回记忆：</strong>${safeMemory}</li>`,
      `</ul>`,
      `<div style="padding:14px 16px;background:#f8fafc;border:1px solid #cbd5e1;border-radius:10px;text-align:center;">`,
      `<div style="margin-bottom:8px;font-size:13px;color:#334155;">请回到桌面端确认草稿内容后手动点击「确认放行并发送」</div>`,
      `<a href="${safeDeepLink}" style="display:inline-block;padding:10px 18px;background:#d97706;color:#ffffff;text-decoration:none;border-radius:8px;font-weight:600;">在 ${safeAppName} 桌面端确认放行</a>`,
      `</div>`,
      `</div>`,
      `</div>`,
      `</body>`,
      `</html>`,
    ].join("\n");
  }

  /**
   * Renders an XSS-safe, email-client-compatible minimalist HTML morning report containing all 7 required sections.
   */
  renderMorningReportHtml(report: FactoryMorningReport): string {
    const safeAppName = escapeHtml(BRAND.appName);
    const safeJobId = escapeHtml(report.jobId);
    const safeThreadId = escapeHtml(report.threadId);
    const safeBranchName = escapeHtml(report.branchName);
    const safeSummary = escapeHtml(report.summary);
    const safeDeepLinkUrl = sanitizeDeepLinkUrl(report.deepLink, report.threadId);
    const safeDeepLink = escapeHtml(safeDeepLinkUrl);
    const safeRepoName = escapeHtml(report.repoName ?? "Workspace");
    const safeCommitSha =
      report.commitSha !== undefined ? escapeHtml(report.commitSha.slice(0, 12)) : "";
    const safeTestCommand =
      report.testCommand !== undefined ? escapeHtml(report.testCommand) : "（未指定测试命令）";
    const safeTestOutput = escapeHtml(
      report.testOutput !== undefined && report.testOutput.trim().length > 0
        ? report.testOutput
        : "（无单测输出记录）",
    );

    const testBadgeBg =
      report.testPassed === false ? "#ffebe9" : report.testPassed === true ? "#dafbe1" : "#f1f5f9";
    const testBadgeFg =
      report.testPassed === false ? "#cf222e" : report.testPassed === true ? "#116329" : "#475569";
    const testBadgeLabel =
      report.testPassed === false ? "FAILED" : report.testPassed === true ? "PASSED" : "PENDING";

    const changedFiles = report.changedFiles ?? [];
    const totalAdditions = changedFiles.reduce((sum, f) => sum + f.additions, 0);
    const totalDeletions = changedFiles.reduce((sum, f) => sum + f.deletions, 0);

    const fileRowsHtml =
      changedFiles.length > 0
        ? changedFiles
            .map((file) => {
              const safePath = escapeHtml(file.path);
              const safeStatus = escapeHtml(file.status.toUpperCase());
              return [
                `<tr>`,
                `<td style="padding:8px 12px;border-top:1px solid #e2e8f0;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;color:#0f172a;word-break:break-all;">${safePath}</td>`,
                `<td style="padding:8px 12px;border-top:1px solid #e2e8f0;font-size:12px;color:#475569;">${safeStatus}</td>`,
                `<td style="padding:8px 12px;border-top:1px solid #e2e8f0;font-family:ui-monospace,monospace;font-size:12px;color:#116329;text-align:right;">+${file.additions}</td>`,
                `<td style="padding:8px 12px;border-top:1px solid #e2e8f0;font-family:ui-monospace,monospace;font-size:12px;color:#cf222e;text-align:right;">-${file.deletions}</td>`,
                `</tr>`,
              ].join("");
            })
            .join("")
        : `<tr><td colspan="4" style="padding:10px 12px;border-top:1px solid #e2e8f0;color:#475569;font-size:13px;">共修改 ${report.changedFilesCount} 个文件</td></tr>`;

    const reviewItems =
      report.reviewComments.length > 0 ? report.reviewComments : ["（暂无额外 Oracle 审阅意见）"];
    const reviewListHtml = reviewItems
      .map(
        (comment) =>
          `<li style="margin:0 0 8px 0;padding:8px 12px;background:#f8fafc;border-left:3px solid #2563eb;border-radius:4px;color:#1e293b;font-size:13px;line-height:1.55;">${escapeHtml(comment)}</li>`,
      )
      .join("");

    const tokenStats: MorningReportTokenStats = report.tokenStats ?? {
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      estimatedCostUsd: 0,
    };
    const modelLine =
      tokenStats.model !== undefined ? ` · 模型 ${escapeHtml(tokenStats.model)}` : "";

    const diffBlockHtml = this.renderDiffHtmlBlock(report.diff);

    return [
      `<!doctype html>`,
      `<html lang="zh-CN">`,
      `<head>`,
      `<meta charset="utf-8">`,
      `<meta name="viewport" content="width=device-width,initial-scale=1">`,
      `<title>${safeAppName} 夜间工场完工早报</title>`,
      `</head>`,
      `<body style="margin:0;padding:24px 12px;background:#f4f6fb;color:#0f172a;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'PingFang SC','Microsoft YaHei',sans-serif;">`,
      `<div style="max-width:780px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:14px;overflow:hidden;box-shadow:0 8px 24px rgba(15,23,42,0.06);">`,
      // Header
      `<div style="padding:22px 26px;background:linear-gradient(135deg,#0f172a 0%,#1e293b 100%);color:#f8fafc;">`,
      `<div style="font-size:12px;letter-spacing:0.06em;text-transform:uppercase;color:#93c5fd;font-weight:600;">${safeAppName} Overnight Factory · ${safeRepoName}</div>`,
      `<h1 style="margin:6px 0 10px 0;font-size:20px;line-height:1.35;font-weight:700;color:#ffffff;">夜间全自动工场完工早报</h1>`,
      `<div style="font-size:12px;color:#cbd5e1;line-height:1.6;">`,
      `<span>任务 ID：<code style="color:#e2e8f0;">${safeJobId}</code></span>`,
      ` · <span>线程：<code style="color:#e2e8f0;">${safeThreadId}</code></span>`,
      ` · <span>交付分支：<code style="color:#86efac;">${safeBranchName}</code></span>`,
      safeCommitSha.length > 0
        ? ` · <span>Commit：<code style="color:#e2e8f0;">${safeCommitSha}</code></span>`
        : "",
      `</div>`,
      `</div>`,
      // Body container
      `<div style="padding:22px 26px;">`,
      // 1. One-sentence summary
      `<section style="margin-bottom:20px;">`,
      `<h2 style="margin:0 0 8px 0;font-size:14px;color:#334155;letter-spacing:0.02em;">1. 一句话成果总结</h2>`,
      `<div style="padding:14px 16px;background:#eff6ff;border:1px solid #bfdbfe;border-radius:10px;font-size:14px;line-height:1.6;color:#1e3a8a;font-weight:500;">${safeSummary}</div>`,
      `</section>`,
      // 2. Changed files table
      `<section style="margin-bottom:20px;">`,
      `<h2 style="margin:0 0 8px 0;font-size:14px;color:#334155;">2. 修改文件统计（${report.changedFilesCount} 个文件 · <span style="color:#116329;">+${totalAdditions}</span> / <span style="color:#cf222e;">-${totalDeletions}</span>）</h2>`,
      `<table style="width:100%;border-collapse:collapse;border:1px solid #e2e8f0;border-radius:8px;overflow:hidden;">`,
      `<thead><tr style="background:#f8fafc;text-align:left;font-size:12px;color:#475569;">`,
      `<th style="padding:8px 12px;font-weight:600;">文件路径</th>`,
      `<th style="padding:8px 12px;font-weight:600;">状态</th>`,
      `<th style="padding:8px 12px;font-weight:600;text-align:right;">新增</th>`,
      `<th style="padding:8px 12px;font-weight:600;text-align:right;">删除</th>`,
      `</tr></thead>`,
      `<tbody>${fileRowsHtml}</tbody>`,
      `</table>`,
      `</section>`,
      // 3. Colorized Diff block
      `<section style="margin-bottom:20px;">`,
      `<h2 style="margin:0 0 8px 0;font-size:14px;color:#334155;">3. 关键 Diff 高亮（绿 + / 红 -）</h2>`,
      diffBlockHtml,
      `</section>`,
      // 4. Full unit test output
      `<section style="margin-bottom:20px;">`,
      `<h2 style="margin:0 0 8px 0;font-size:14px;color:#334155;">4. 单测完整输出 <span style="display:inline-block;margin-left:8px;padding:2px 8px;border-radius:999px;background:${testBadgeBg};color:${testBadgeFg};font-size:11px;font-weight:700;">${testBadgeLabel}</span></h2>`,
      `<div style="margin-bottom:6px;font-size:12px;color:#475569;">命令：<code>${safeTestCommand}</code></div>`,
      `<pre style="margin:0;padding:12px 14px;background:#0f172a;color:#e2e8f0;border-radius:8px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;line-height:1.5;overflow-x:auto;white-space:pre-wrap;word-break:break-word;">${safeTestOutput}</pre>`,
      `</section>`,
      // 5. Oracle review comments
      `<section style="margin-bottom:20px;">`,
      `<h2 style="margin:0 0 8px 0;font-size:14px;color:#334155;">5. Oracle 只读审阅评语</h2>`,
      `<ul style="list-style:none;margin:0;padding:0;">${reviewListHtml}</ul>`,
      `</section>`,
      // 6. Token consumption & estimated cost
      `<section style="margin-bottom:22px;">`,
      `<h2 style="margin:0 0 8px 0;font-size:14px;color:#334155;">6. Token 消耗与估算成本${modelLine}</h2>`,
      `<table style="width:100%;border-collapse:collapse;border:1px solid #e2e8f0;border-radius:8px;background:#f8fafc;"><tr>`,
      `<td style="padding:10px 14px;width:25%;border-right:1px solid #e2e8f0;"><div style="font-size:11px;color:#64748b;">输入 Tokens</div><div style="font-size:15px;font-weight:700;color:#0f172a;">${tokenStats.inputTokens.toLocaleString("en-US")}</div></td>`,
      `<td style="padding:10px 14px;width:25%;border-right:1px solid #e2e8f0;"><div style="font-size:11px;color:#64748b;">输出 Tokens</div><div style="font-size:15px;font-weight:700;color:#0f172a;">${tokenStats.outputTokens.toLocaleString("en-US")}</div></td>`,
      `<td style="padding:10px 14px;width:25%;border-right:1px solid #e2e8f0;"><div style="font-size:11px;color:#64748b;">总计 Tokens</div><div style="font-size:15px;font-weight:700;color:#0f172a;">${tokenStats.totalTokens.toLocaleString("en-US")}</div></td>`,
      `<td style="padding:10px 14px;width:25%;"><div style="font-size:11px;color:#64748b;">估算成本 (USD)</div><div style="font-size:15px;font-weight:700;color:#0369a1;">$${tokenStats.estimatedCostUsd.toFixed(4)}</div></td>`,
      `</tr></table>`,
      `</section>`,
      // 7. One-click deep link CTA
      `<section style="padding:16px 18px;background:#f8fafc;border:1px solid #cbd5e1;border-radius:10px;text-align:center;">`,
      `<div style="margin-bottom:10px;font-size:13px;color:#334155;">7. 一键唤醒桌面工作台审阅并合并分支 <code>${safeBranchName}</code></div>`,
      `<a href="${safeDeepLink}" style="display:inline-block;padding:10px 20px;background:#2563eb;color:#ffffff;text-decoration:none;border-radius:8px;font-size:14px;font-weight:600;">在 ${safeAppName} 中审阅合并</a>`,
      `<div style="margin-top:8px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;color:#64748b;word-break:break-all;">${safeDeepLink}</div>`,
      `</section>`,
      `</div>`,
      `</div>`,
      `</body>`,
      `</html>`,
    ].join("\n");
  }
}
