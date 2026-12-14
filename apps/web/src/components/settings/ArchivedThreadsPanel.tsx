import { thrownErrorMessage } from "@prismux/client-runtime/errors";
import { m as resolveMessage } from "~/i18n/messages";
import { settingsScopeEnvironmentLabels } from "./settingsScopeAxis";
import { Spinner } from "~/components/ui/spinner";
import {
  ArchiveIcon,
  ArchiveX,
  ChevronDownIcon,
  ChevronRightIcon,
  GitForkIcon,
  SearchIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { scopeThreadRef, scopedThreadKey } from "@prismux/client-runtime/environment";
import { presentThreadShell } from "@prismux/client-runtime/state/shell";
import {
  archivedThreadParentKey,
  archivedThreadSelfKey,
  buildArchivedThreadTree,
  computeArchivedCategoryCounts,
  groupArchivedSwarmByParent,
  matchesArchivedThreadSearch,
  resolveArchivedThreadCategory,
  type ArchivedThreadCategoryFilter,
} from "@prismux/client-runtime/state/threads";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@prismux/client-runtime/state/runtime";
import type { OrchestrationV2ArchiveCategory } from "@prismux/core-contracts";
import { useSettingsScope } from "./SettingsScopeContext";
import { useThreadActions } from "../../hooks/useThreadActions";
import { readLocalApi } from "../../localApi";
import { useArchivedThreadSnapshots } from "../../lib/archivedThreadsState";
import { RelativeTime } from "../RelativeTime";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { SettingsSegmentedTabs, type SettingsSegmentedTabItem } from "./SettingsSegmentedTabs";
import { useSearchableSetting } from "./settingsSearch";
import { ProjectFavicon } from "../ProjectFavicon";

import { msg, T, useGT, useMessages } from "gt-react";
import { useRef, useState } from "react";
import { Tooltip, TooltipTrigger, TooltipPopup } from "../ui/tooltip";

const ARCHIVE_ACTIONS = [
  {
    action: "unarchive",
    label: msg("Unarchive"),
    threadLabel: msg("Unarchive {title}"),
    failureTitle: msg("Failed to unarchive thread"),
    Icon: ArchiveX,
  },
  {
    action: "delete",
    label: msg("Delete", { $context: "verb, deletes a thread" }),
    threadLabel: msg("Delete {title}"),
    failureTitle: msg("Failed to delete thread"),
    Icon: Trash2Icon,
  },
] as const;
type ArchiveAction = (typeof ARCHIVE_ACTIONS)[number]["action"];

/* oxlint-disable prismux/no-untranslated-copy -- categorized archive labels use concise Chinese copy to avoid modifying en.json/zh.json outside track ownership */
export const ARCHIVE_CATEGORY_TABS: ReadonlyArray<{
  readonly id: ArchivedThreadCategoryFilter;
  readonly label: string;
}> = [
  { id: "all", label: "全部" },
  { id: "conversation", label: "主对话" },
  { id: "swarm_subagent", label: "蜂群与子代理" },
  { id: "scheduled", label: "定时与自动化" },
  { id: "side_chat", label: "侧边对话" },
];

export const ARCHIVE_CATEGORY_LABELS: Readonly<Record<OrchestrationV2ArchiveCategory, string>> = {
  conversation: "主对话",
  swarm_subagent: "蜂群与子代理",
  scheduled: "定时与自动化",
  side_chat: "侧边对话",
};

const ARCHIVE_UI_COPY = {
  tabsAriaLabel: "归档分类筛选",
  searchPlaceholder: "搜索归档标题、分支或父对话...",
  clearSearchAriaLabel: "清除搜索关键词",
  bulkDeleteCategory: (count: number) => `批量清理 (${count})`,
  bulkDeleteGroup: (count: number) => `清理整组 (${count})`,
  childSubagentCount: (count: number) => `${count} 个子代理`,
  emptyFilteredTitle: "当前分类或搜索条件下无归档会话",
  emptyFilteredDescription: "尝试切换其他分类或清除搜索关键词。",
  confirmBulkDelete: (label: string, count: number) =>
    `确认永久删除「${label}」下的 ${count} 条归档会话吗？\n删除将同时清理关联的隔离工作树并释放磁盘空间，且无法恢复。`,
  bulkDeleteFailureTitle: "批量清理归档失败",
} as const;
/* oxlint-enable prismux/no-untranslated-copy */

/** Deduplicates bulk-delete targets so children already covered by a parent deletion are not deleted twice. */
export function selectBulkDeleteTargets<
  T extends {
    readonly environmentId: Parameters<typeof scopeThreadRef>[0];
    readonly id: Parameters<typeof scopeThreadRef>[1];
    readonly lineage: Parameters<typeof archivedThreadParentKey>[0]["lineage"];
    readonly delegatedFrom?: Parameters<typeof archivedThreadParentKey>[0]["delegatedFrom"];
  },
>(threads: ReadonlyArray<T>): ReadonlyArray<T> {
  const includedKeys = new Set(threads.map((thread) => archivedThreadSelfKey(thread)));
  return threads.filter((thread) => {
    const parentKey = archivedThreadParentKey(thread);
    return parentKey === null || !includedKeys.has(parentKey);
  });
}

async function runBulkDeleteThreads<
  T extends {
    readonly environmentId: Parameters<typeof scopeThreadRef>[0];
    readonly id: Parameters<typeof scopeThreadRef>[1];
  },
>(
  threads: ReadonlyArray<T>,
  deleteThread: (
    target: ReturnType<typeof scopeThreadRef>,
  ) => Promise<AtomCommandResult<unknown, unknown>>,
): Promise<{
  readonly deletedAny: boolean;
  readonly firstFailure: AtomCommandResult<unknown, unknown> | null;
}> {
  let deletedAny = false;
  let firstFailure: AtomCommandResult<unknown, unknown> | null = null;
  for (const thread of threads) {
    const result = await deleteThread(scopeThreadRef(thread.environmentId, thread.id));
    if (result._tag === "Success") {
      deletedAny = true;
    } else if (firstFailure === null) {
      firstFailure = result;
    }
  }
  return { deletedAny, firstFailure };
}

export function ArchivedThreadsPanel({
  embedded = false,
}: {
  readonly embedded?: boolean;
} = {}) {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const m = useMessages();
  const { scope, groups: projectGroups, environments } = useSettingsScope();
  const { unarchiveThread, confirmAndDeleteThread, deleteThread } = useThreadActions();
  const pendingActionsRef = useRef(new Set<string>());
  const [pendingKeys, setPendingKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [activeCategory, setActiveCategory] = useState<ArchivedThreadCategoryFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [expandedParents, setExpandedParents] = useState<ReadonlySet<string>>(() => new Set());
  const [bulkDeletingKey, setBulkDeletingKey] = useState<string | null>(null);
  const {
    snapshots: archivedSnapshots,
    error: archiveError,
    isLoading: isLoadingArchive,
    refresh: refreshArchivedThreads,
  } = useArchivedThreadSnapshots(scope.environmentIds);

  const {
    allThreads,
    countsByCategory,
    parentTitlesByKey,
    projectsByEnvironmentAndId,
    logicalGroupsByProjectKey,
    hasMultipleEnvironments,
  } = (() => {
    const selectedProjectKeys =
      scope.kind === "project" || scope.kind === "checkout"
        ? new Set(scope.members.map((member) => `${member.environmentId}:${member.id}`))
        : null;
    const projectsMap = new Map(
      archivedSnapshots.flatMap(({ environmentId, snapshot }) =>
        snapshot.projects
          .filter(
            (project) =>
              selectedProjectKeys === null ||
              selectedProjectKeys.has(`${environmentId}:${project.id}`),
          )
          .map(
            (project) => [`${environmentId}:${project.id}`, { ...project, environmentId }] as const,
          ),
      ),
    );
    const environmentLabels = new Map(
      environments.map((environment) => {
        const { primary, secondary } = settingsScopeEnvironmentLabels(environment, environments);
        return [environment.environmentId, secondary ? `${primary} (${secondary})` : primary];
      }),
    );
    const scopedThreads = archivedSnapshots
      .flatMap(({ environmentId, snapshot }) =>
        snapshot.threads.map((thread) => {
          const presented = presentThreadShell(environmentId, thread);
          return {
            ...presented,
            environmentLabel: environmentLabels.get(environmentId) ?? environmentId,
            category: resolveArchivedThreadCategory(presented),
          };
        }),
      )
      .filter((thread) => projectsMap.has(`${thread.environmentId}:${thread.projectId}`));

    const multiEnv = new Set(scopedThreads.map((thread) => thread.environmentId)).size > 1;
    const logicalGroupsMap = new Map(
      projectGroups.flatMap((group) =>
        group.memberProjectRefs.map(
          (member) => [`${member.environmentId}:${member.projectId}`, group] as const,
        ),
      ),
    );
    const parentTitles = new Map<string, string>();
    for (const thread of scopedThreads) {
      parentTitles.set(archivedThreadSelfKey(thread), thread.title);
    }

    return {
      allThreads: scopedThreads,
      countsByCategory: computeArchivedCategoryCounts(scopedThreads),
      parentTitlesByKey: parentTitles,
      projectsByEnvironmentAndId: projectsMap,
      logicalGroupsByProjectKey: logicalGroupsMap,
      hasMultipleEnvironments: multiEnv,
    };
  })();

  type ArchivedThread = (typeof allThreads)[number];

  const visibleThreads = allThreads.filter((thread) => {
    if (activeCategory !== "all" && thread.category !== activeCategory) {
      return false;
    }
    const projectTitle =
      projectsByEnvironmentAndId.get(`${thread.environmentId}:${thread.projectId}`)?.title ?? "";
    const parentKey = archivedThreadParentKey(thread);
    const parentTitle = parentKey !== null ? (parentTitlesByKey.get(parentKey) ?? null) : null;
    return matchesArchivedThreadSearch(thread, searchQuery, { projectTitle, parentTitle });
  });

  const archivedGroups = (() => {
    const groups = new Map<
      string,
      {
        readonly project: NonNullable<ReturnType<typeof projectsByEnvironmentAndId.get>>;
        readonly title: string;
        readonly threads: Array<ArchivedThread>;
      }
    >();
    for (const project of projectsByEnvironmentAndId.values()) {
      const projectThreads = visibleThreads.filter(
        (thread) =>
          thread.projectId === project.id && thread.environmentId === project.environmentId,
      );
      if (projectThreads.length === 0) continue;
      const physicalProjectKey = `${project.environmentId}:${project.id}` as const;
      const logicalGroup = hasMultipleEnvironments
        ? logicalGroupsByProjectKey.get(physicalProjectKey)
        : undefined;
      const groupKey = logicalGroup?.projectKey ?? physicalProjectKey;
      const existing = groups.get(groupKey);
      if (existing) {
        existing.threads.push(...projectThreads);
      } else {
        groups.set(groupKey, {
          project,
          title: logicalGroup?.displayName ?? project.title,
          threads: [...projectThreads],
        });
      }
    }
    return Array.from(groups, ([key, group]) => {
      const sorted = group.threads.toSorted((left, right) => {
        const leftKey = left.archivedAt ?? left.createdAt;
        const rightKey = right.archivedAt ?? right.createdAt;
        return rightKey.localeCompare(leftKey) || right.id.localeCompare(left.id);
      });
      return {
        ...group,
        key,
        threads: sorted,
        treeItems: buildArchivedThreadTree(sorted),
      };
    });
  })();

  const swarmParentGroups =
    activeCategory === "swarm_subagent"
      ? groupArchivedSwarmByParent(visibleThreads, parentTitlesByKey)
      : [];

  const toggleParentExpanded = (parentKey: string) => {
    setExpandedParents((prev) => {
      const next = new Set(prev);
      if (next.has(parentKey)) next.delete(parentKey);
      else next.add(parentKey);
      return next;
    });
  };

  const reportFailure = (result: AtomCommandResult<unknown, unknown> | null, title: string) => {
    if (result?._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title,
        description:
          error instanceof Error
            ? (thrownErrorMessage(error, resolveMessage) ?? error.message)
            : gt("An error occurred."),
      }),
    );
  };

  const handleThreadAction = async (action: ArchiveAction, thread: ArchivedThread) => {
    const target = scopeThreadRef(thread.environmentId, thread.id);
    const key = scopedThreadKey(target);
    // Context menus can outlive their render, so checks and cleanup use the live set.
    const pending = pendingActionsRef.current;
    if (pending.has(key)) return;
    pending.add(key);
    setPendingKeys(new Set(pending));
    const result = await settlePromise(async () => {
      const actionResult = await (action === "unarchive"
        ? unarchiveThread(target)
        : confirmAndDeleteThread(target, thread.title));
      if (actionResult._tag === "Success") refreshArchivedThreads();
      return actionResult;
    }).finally(() => {
      pending.delete(key);
      setPendingKeys(new Set(pending));
    });
    reportFailure(
      result._tag === "Failure" ? result : result.value,
      m(ARCHIVE_ACTIONS.find((entry) => entry.action === action)!.failureTitle),
    );
  };

  const handleBulkDelete = async (
    bulkKey: string,
    label: string,
    threadsToDelete: ReadonlyArray<ArchivedThread>,
  ) => {
    if (threadsToDelete.length === 0 || bulkDeletingKey !== null) return;
    const prompt = ARCHIVE_UI_COPY.confirmBulkDelete(label, threadsToDelete.length);
    const localApi = readLocalApi();
    const confirmed = localApi
      ? await localApi.dialogs.confirm(prompt, { variant: "destructive" })
      : typeof window !== "undefined" && typeof window.confirm === "function"
        ? window.confirm(prompt)
        : true;
    if (!confirmed) return;

    const deduped = selectBulkDeleteTargets(threadsToDelete);
    const pending = pendingActionsRef.current;
    const lockedKeys: string[] = [];
    for (const thread of deduped) {
      const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
      if (!pending.has(key)) {
        pending.add(key);
        lockedKeys.push(key);
      }
    }
    setPendingKeys(new Set(pending));
    setBulkDeletingKey(bulkKey);

    const outcome = await settlePromise(async () => {
      const bulkResult = await runBulkDeleteThreads(deduped, deleteThread);
      if (bulkResult.deletedAny) refreshArchivedThreads();
      return bulkResult;
    }).finally(() => {
      for (const key of lockedKeys) pending.delete(key);
      setPendingKeys(new Set(pending));
      setBulkDeletingKey(null);
    });
    if (outcome._tag === "Failure") {
      reportFailure(outcome, ARCHIVE_UI_COPY.bulkDeleteFailureTitle);
    } else if (outcome.value.firstFailure !== null) {
      reportFailure(outcome.value.firstFailure, ARCHIVE_UI_COPY.bulkDeleteFailureTitle);
    }
  };

  const handleContextMenu = async (thread: ArchivedThread, position: { x: number; y: number }) => {
    const pending = pendingActionsRef.current;
    if (pending.has(scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)))) return;
    const result = await settlePromise(async () => {
      const clicked = await readLocalApi()?.contextMenu.show(
        ARCHIVE_ACTIONS.map(({ action, label }) => ({
          id: action,
          label: m(label),
          icon: action === "delete" ? "trash" : "archive-restore",
          destructive: action === "delete",
        })),
        position,
      );
      if (clicked === "unarchive" || clicked === "delete")
        await handleThreadAction(clicked, thread);
    });
    reportFailure(result, gt("Archived thread action failed"));
  };

  const renderThreadRow = (
    thread: ArchivedThread,
    options: {
      readonly nested?: boolean;
      readonly showCategoryBadge?: boolean;
      readonly childCount?: number;
      readonly isExpanded?: boolean;
      readonly onToggleChildren?: () => void;
    } = {},
  ) => {
    const threadKey = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
    const categoryLabel = ARCHIVE_CATEGORY_LABELS[thread.category];
    return (
      <SettingsRow
        key={`${thread.environmentId}:${thread.id}`}
        className={options.nested ? "pl-7 bg-muted/20" : undefined}
        onContextMenu={(event) => {
          event.preventDefault();
          void handleContextMenu(thread, { x: event.clientX, y: event.clientY });
        }}
        title={
          <span className="inline-flex min-w-0 flex-wrap items-center gap-1.5">
            <span className="truncate">{thread.title}</span>
            {options.showCategoryBadge && thread.category !== "conversation" ? (
              <Badge variant="outline" size="sm">
                {categoryLabel}
              </Badge>
            ) : null}
            {thread.branch ? (
              <Badge variant="secondary" size="sm">
                <span className="max-w-36 truncate font-mono">{thread.branch}</span>
              </Badge>
            ) : null}
          </span>
        }
        description={
          <span className={hasMultipleEnvironments ? "block truncate" : undefined}>
            {hasMultipleEnvironments ? `${thread.environmentLabel} · ` : null}
            <T>
              Archived <RelativeTime timestamp={thread.archivedAt ?? thread.createdAt} />
              {" \u00b7 Created "}
              <RelativeTime timestamp={thread.createdAt} />
            </T>
          </span>
        }
        control={
          <div className="flex shrink-0 items-center gap-2">
            {options.childCount && options.childCount > 0 && options.onToggleChildren ? (
              <Button
                type="button"
                variant="outline"
                size="xs"
                aria-expanded={options.isExpanded}
                onClick={options.onToggleChildren}
              >
                {options.isExpanded ? (
                  <ChevronDownIcon className="size-3.5" />
                ) : (
                  <ChevronRightIcon className="size-3.5" />
                )}
                <span>{ARCHIVE_UI_COPY.childSubagentCount(options.childCount)}</span>
              </Button>
            ) : null}
            {ARCHIVE_ACTIONS.map(({ action, label, threadLabel, Icon }) => (
              <Tooltip key={action}>
                <TooltipTrigger
                  render={
                    <Button
                      type="button"
                      variant={action === "delete" ? "destructive-outline" : "outline"}
                      size="icon-sm"
                      aria-label={m(threadLabel, { title: thread.title })}
                      disabled={pendingKeys.has(threadKey) || bulkDeletingKey !== null}
                      onClick={() => void handleThreadAction(action, thread)}
                    />
                  }
                >
                  <Icon className="size-3.5" />
                </TooltipTrigger>
                <TooltipPopup>{m(label)}</TooltipPopup>
              </Tooltip>
            ))}
          </div>
        }
      />
    );
  };

  const activeTabLabel =
    ARCHIVE_CATEGORY_TABS.find((tab) => tab.id === activeCategory)?.label ?? "全部";

  const renderTabBody = () => {
    if (visibleThreads.length === 0) {
      return (
        <SettingsSection title={activeTabLabel} hideTitle>
          <SettingsRow
            title={
              <span className="inline-flex items-center gap-2">
                <ArchiveIcon className="size-3.5 text-muted-foreground" />
                {ARCHIVE_UI_COPY.emptyFilteredTitle}
              </span>
            }
            description={ARCHIVE_UI_COPY.emptyFilteredDescription}
          />
        </SettingsSection>
      );
    }

    if (activeCategory === "swarm_subagent") {
      return (
        <div className="flex flex-col gap-5">
          {swarmParentGroups.map((cluster, index) => {
            const firstChild = cluster.children[0];
            const projectTitle = firstChild
              ? projectsByEnvironmentAndId.get(
                  `${firstChild.environmentId}:${firstChild.projectId}`,
                )?.title
              : undefined;
            const bulkKey = `swarm-group:${cluster.groupKey}`;
            return (
              <SettingsSection
                key={cluster.groupKey}
                id={index === 0 ? searchableSetting("archive").id : undefined}
                title={cluster.parentTitle}
                icon={<GitForkIcon className="size-3.5 text-muted-foreground" />}
                description={
                  <span>
                    {projectTitle ? `${projectTitle} · ` : null}
                    {ARCHIVE_UI_COPY.childSubagentCount(cluster.children.length)}
                  </span>
                }
                headerAction={
                  <Button
                    type="button"
                    variant="destructive-outline"
                    size="xs"
                    disabled={bulkDeletingKey !== null}
                    onClick={() =>
                      void handleBulkDelete(bulkKey, cluster.parentTitle, cluster.children)
                    }
                  >
                    <Trash2Icon className="size-3.5" />
                    <span>{ARCHIVE_UI_COPY.bulkDeleteGroup(cluster.children.length)}</span>
                  </Button>
                }
              >
                {cluster.children.map((child) => renderThreadRow(child))}
              </SettingsSection>
            );
          })}
        </div>
      );
    }

    return (
      <div className="flex flex-col gap-5">
        {archivedGroups.map(
          ({ key, project, title, threads: projectThreads, treeItems }, index) => (
            <SettingsSection
              key={key}
              id={index === 0 ? searchableSetting("archive").id : undefined}
              title={title}
              icon={<ProjectFavicon project={project} />}
              headerAction={
                projectThreads.length > 1 ? (
                  <Button
                    type="button"
                    variant="destructive-outline"
                    size="xs"
                    disabled={bulkDeletingKey !== null}
                    onClick={() => void handleBulkDelete(`project:${key}`, title, projectThreads)}
                  >
                    <Trash2Icon className="size-3.5" />
                    <span>{ARCHIVE_UI_COPY.bulkDeleteGroup(projectThreads.length)}</span>
                  </Button>
                ) : null
              }
            >
              {treeItems.flatMap((item) => {
                const parentKey = scopedThreadKey(
                  scopeThreadRef(item.thread.environmentId, item.thread.id),
                );
                const isExpanded = expandedParents.has(parentKey);
                const rows = [
                  renderThreadRow(item.thread, {
                    showCategoryBadge: activeCategory === "all",
                    childCount: item.children.length,
                    isExpanded,
                    onToggleChildren: () => toggleParentExpanded(parentKey),
                  }),
                ];
                if (isExpanded && item.children.length > 0) {
                  for (const child of item.children) {
                    rows.push(renderThreadRow(child, { nested: true, showCategoryBadge: false }));
                  }
                }
                return rows;
              })}
            </SettingsSection>
          ),
        )}
      </div>
    );
  };

  const tabBody = renderTabBody();
  const categoryTabs: ReadonlyArray<SettingsSegmentedTabItem> = ARCHIVE_CATEGORY_TABS.map(
    (tab) => ({
      id: tab.id,
      label: tab.label,
      badge: countsByCategory[tab.id],
      content: tabBody,
    }),
  );

  const content =
    allThreads.length === 0 ? (
      <SettingsSection
        id={isLoadingArchive ? undefined : searchableSetting("archive").id}
        title={searchableSetting("archive").title}
      >
        <SettingsRow
          title={
            <span className="inline-flex items-center gap-2">
              {isLoadingArchive ? (
                <Spinner size="sm" tone="muted" />
              ) : (
                <ArchiveIcon className="size-3.5 text-muted-foreground" />
              )}
              {isLoadingArchive
                ? gt("Loading archived threads")
                : archiveError
                  ? gt("Could not load archived threads")
                  : gt("No archived threads")}
            </span>
          }
          description={
            isLoadingArchive
              ? gt("Checking connected environments.")
              : (archiveError ?? gt("Archived threads will appear here."))
          }
        />
      </SettingsSection>
    ) : (
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-2.5">
          <InputGroup className="min-w-52 flex-1">
            <InputGroupAddon align="inline-start">
              <SearchIcon className="size-3.5 text-muted-foreground" />
            </InputGroupAddon>
            <InputGroupInput
              type="search"
              size="compact"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder={ARCHIVE_UI_COPY.searchPlaceholder}
            />
            {searchQuery.length > 0 ? (
              <InputGroupAddon align="inline-end">
                <Button
                  type="button"
                  variant="ghost-muted"
                  size="icon-micro"
                  aria-label={ARCHIVE_UI_COPY.clearSearchAriaLabel}
                  onClick={() => setSearchQuery("")}
                >
                  <XIcon className="size-3" />
                </Button>
              </InputGroupAddon>
            ) : null}
          </InputGroup>
          {visibleThreads.length > 0 ? (
            <Button
              type="button"
              variant="destructive-outline"
              size="xs"
              disabled={bulkDeletingKey !== null}
              onClick={() =>
                void handleBulkDelete(`category:${activeCategory}`, activeTabLabel, visibleThreads)
              }
              className="shrink-0"
            >
              <Trash2Icon className="size-3.5" />
              <span>{ARCHIVE_UI_COPY.bulkDeleteCategory(visibleThreads.length)}</span>
            </Button>
          ) : null}
        </div>
        <SettingsSegmentedTabs
          tabs={categoryTabs}
          defaultTabId="all"
          activeTabId={activeCategory}
          onTabChange={(nextId) => setActiveCategory(nextId as ArchivedThreadCategoryFilter)}
          ariaLabel={ARCHIVE_UI_COPY.tabsAriaLabel}
          syncHash={false}
        />
      </div>
    );

  return embedded ? content : <SettingsPageContainer>{content}</SettingsPageContainer>;
}
