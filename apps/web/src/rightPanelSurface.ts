import {
  PlanId,
  ThreadId,
  type EnvironmentId,
  type ProviderInstanceId,
} from "@prismux/core-contracts";

import type { LinkedThreadSurface } from "./linkedThreadSurface";
import type { AgentBrandId } from "./prismux/agentBrand";
import type { ProviderInstanceEntry } from "./providerInstances";
import type { ChatFileAttachment } from "./types";

export const RIGHT_PANEL_KINDS = [
  "session-assets",
  "plan",
  "diff",
  "files",
  "file",
  "preview",
  "device",
  "terminal",
  "pull-request",
  "pull-request-empty",
  "pull-requests",
  "issue",
  "thread",
  "side-chat-empty",
  "linked-thread",
  "wallpaper",
  "agent-session",
  "agent-aux",
] as const;
export type RightPanelKind = (typeof RIGHT_PANEL_KINDS)[number];

export type PullRequestDetailTab = "summary" | "guide" | "timeline" | "code";

export interface DeviceTabTarget {
  hostId: string;
  deviceId: string;
  platform: "ios" | "android";
  name: string;
}

export interface AgentAuxSurface {
  readonly id: "agent-aux";
  readonly kind: "agent-aux";
  readonly title: string;
  readonly auxKind: string;
  readonly provider?: string | null | undefined;
  readonly providerBrand?: AgentBrandId | null | undefined;
  readonly activeCount?: number | undefined;
}

export interface OpenAgentAuxInput {
  readonly title: string;
  readonly auxKind: string;
  readonly provider?: string | null | undefined;
  readonly providerBrand?: AgentBrandId | null | undefined;
  readonly activeCount?: number | undefined;
}

export interface AgentSessionSurface {
  readonly id: `agent-session:${string}`;
  readonly kind: "agent-session";
  readonly title: string;
  readonly providerId: string;
  readonly instanceId?: ProviderInstanceId | null | undefined;
  readonly model?: string | null | undefined;
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly threadId?: ThreadId | null | undefined;
}

export interface OpenAgentSessionInput {
  readonly id?: `agent-session:${string}`;
  readonly title: string;
  readonly providerId: string;
  readonly instanceId?: ProviderInstanceId | null | undefined;
  readonly model?: string | null | undefined;
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly threadId?: ThreadId | null | undefined;
  readonly providerEntries?: ReadonlyArray<ProviderInstanceEntry> | undefined;
}

export interface PlanSurface {
  readonly id: "plan";
  readonly kind: "plan";
  readonly planId?: PlanId | undefined;
  readonly title?: string | undefined;
  readonly artifactKind?: "plan" | "walkthrough" | undefined;
  readonly walkthroughMarkdown?: string | undefined;
}

export interface OpenPlanInput {
  readonly planId?: PlanId | undefined;
  readonly title?: string | undefined;
  readonly artifactKind?: "plan" | "walkthrough" | undefined;
  readonly walkthroughMarkdown?: string | undefined;
}

export type ThreadSurface = { id: `thread:${string}`; kind: "thread"; threadId: ThreadId };

export type RightPanelSurface =
  | { id: "session-assets"; kind: "session-assets" }
  | PlanSurface
  | { id: `browser:${string}`; kind: "preview"; resourceId: string }
  | { id: "browser:new"; kind: "preview"; resourceId: null }
  | { id: "device" | `device:${string}`; kind: "device"; target?: DeviceTabTarget; title?: string }
  | {
      id: `terminal:${string}`;
      kind: "terminal";
      resourceId: string;
      terminalIds: string[];
      activeTerminalId: string;
      splitDirection?: "horizontal" | "vertical";
    }
  | { id: "diff"; kind: "diff" }
  | {
      id: "files";
      kind: "files";
      /** Set when breadcrumbs moved a folder browser up to the workspace root. */
      folderTrail?: string;
    }
  | {
      id: `file:${string}` | `attachment:${string}`;
      kind: "file";
      relativePath: string;
      revealLine: number | null;
      revealRequestId: number;
      attachment?: ChatFileAttachment;
      /** Deepest workspace path retained for navigating back down after moving up. */
      folderTrail?: string;
    }
  | {
      id: `pull-request:${string}`;
      kind: "pull-request";
      /** Cross-environment lists can repeat project ids; thread panels inherit their ref's environment. */
      environmentId?: string;
      projectId: string;
      host?: string;
      repository: string;
      number: number;
      url?: string;
      /** A clicked link waiting for the panel to show where it points; cleared once shown. */
      revealUrl?: string;
      detailTab?: PullRequestDetailTab;
    }
  | { id: "pull-request:empty"; kind: "pull-request-empty" }
  | { id: "pull-requests"; kind: "pull-requests" }
  /**
   * An issue opened in the issues list's shared panel, or beside a thread. Like `pull-request`,
   * the reference lives in the id so several issues can stay open as peer tabs.
   */
  | {
      id: `issue:${string}`;
      kind: "issue";
      environmentId?: string;
      projectId: string;
      tracker: string;
      host?: string;
      scope: string;
      key: string;
      url?: string;
    }
  /**
   * A thread of the panel's environment shown beside it: a side chat or a subagent. Which one is
   * the thread's own lineage, so the surface only names it.
   */
  | ThreadSurface
  | { id: "side-chat:empty"; kind: "side-chat-empty" }
  /** A linked environment's thread, read through `viaEnvironmentId`; it has no thread here. */
  | LinkedThreadSurface
  /** Prismux liquid-glass & wallpaper engine right-sidebar quick panel. */
  | { id: "wallpaper"; kind: "wallpaper" }
  /** Quick-launched multi-agent conversation hosted seamlessly inside the right sidebar. */
  | AgentSessionSurface
  /** Read-only native multi-agent auxiliary sidebar (AGY Swarm / CC Teams / Codex Collab). */
  | AgentAuxSurface;

export const threadSurface = (threadId: ThreadId): ThreadSurface => ({
  id: `thread:${threadId}`,
  kind: "thread",
  threadId,
});

/**
 * A saved thread surface with its id rebuilt, or null when it names no thread. Builds before
 * subagents opened here saved it as `side-chat`.
 */
export function decodeThreadSurface(surface: object): ThreadSurface | null {
  const { kind, threadId } = surface as Record<string, unknown>;
  if ((kind !== "thread" && kind !== "side-chat") || typeof threadId !== "string") return null;
  return threadId === "" ? null : threadSurface(ThreadId.make(threadId));
}
