import {
  scopedProjectKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@prismux/client-runtime/environment";
import {
  DEFAULT_SERVER_SETTINGS,
  primaryWorkspaceId,
  type ModelSelection,
  type ScopedProjectRef,
  type ThreadId,
  type WorkspaceId,
} from "@prismux/core-contracts";
import { msg } from "gt-react";
import { m } from "../i18n/messages";
import { type AnyRouter, useRouter } from "@tanstack/react-router";
import {
  composerDraftHasUserContent,
  markPromotedDraftThreadByRef,
  type DraftId,
  type DraftThreadEnvMode,
  type DraftThreadState,
  useComposerDraftStore,
} from "../composerDraftStore";
import { newDraftId, newThreadId } from "../lib/utils";
import { orderItemsByPreferredIds } from "../components/Sidebar.logic";
import {
  deriveLogicalProjectKeyFromSettings,
  getProjectOrderKey,
  resolveGroupDefaultProject,
  selectProjectGroupingSettings,
  type ProjectGroupingSettings,
} from "@prismux/client-runtime/state/project-grouping";
import {
  resolveNewThreadEnvMode,
  resolveProjectSettings,
} from "@prismux/core-shared/projectSettings";
import {
  readProject,
  readProjects,
  readProjectWorkspaces,
  readThreadShell,
  readThreadShells,
  readWorkspace,
  useProjects,
  useQuietThreadShell,
} from "../state/entities";
import {
  draftModelSelectionApplies,
  hasExplicitComposerModelSelection,
  resolveNewDraftStartFromOrigin,
  resolveNewThreadModelSelectionOverride,
  threadHasStarted,
} from "../lib/chatThreadActions";
import type { EnvironmentProject } from "@prismux/client-runtime/state/shell";
import { readPrismuxProjectFile } from "../lib/prismuxProjectFileDefaults";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentSummaries } from "../state/presentation";
import { environmentServerConfigsAtom } from "../state/server";
import { resolveThreadRouteTarget } from "../threadRoutes";
import { legacyProjectCwdPreferenceKey, useUiStateStore } from "../uiStateStore";
import { getClientSettings, useClientSettings } from "./useSettings";
import { getLocalStorageItem, useLocalStorage } from "./useLocalStorage";
import * as Schema from "effect/Schema";
import { useAtomValue } from "@effect/atom-react";
import { defaultProjectFallbackReadyAtom } from "../state/projects";
import { useThreadRouteTarget } from "./useThreadRouteTarget";
import { readUnloadedThreadCount } from "../state/olderSettledShelf";
import { resolveProjectDefaultProviderModelSelection } from "../providerInstances";
import {
  resolveProjectDefaultModelSelectionForDraft,
  stripReasoningEffortFromSelection,
} from "../reasoningEffort";
import { resolveNewThreadModelSelection } from "@prismux/core-shared/usageLimits";
import { isIsolatedEphemeralDraftSession } from "../lib/ephemeralDraftIsolation";
import { isChiefWorkspaceProject } from "../components/sidebar/sidebarWorkspaceGrouping";
import { toastManager } from "../components/ui/toast";
import { buildThreadRouteParams } from "../threadRoutes";

export const LAST_USED_PROJECT_STORAGE_KEY = "prismux:last-used-project:v1";
export const lastUsedProjectKeySchema = Schema.NullOr(Schema.String);

export function readLastUsedProjectKey(): string | null {
  try {
    return getLocalStorageItem(LAST_USED_PROJECT_STORAGE_KEY, lastUsedProjectKeySchema);
  } catch {
    return null;
  }
}

interface NewThreadWorkspaceOptions {
  workspaceId?: WorkspaceId | null;
  branch?: string | null;
  worktreePath?: string | null;
  envMode?: DraftThreadEnvMode;
  startFromOrigin?: boolean;
}

function pickExplicitWorkspaceOptions(options: NewThreadWorkspaceOptions | undefined) {
  return {
    ...(options?.workspaceId !== undefined ? { workspaceId: options.workspaceId } : {}),
    ...(options?.branch !== undefined ? { branch: options.branch } : {}),
    ...(options?.worktreePath !== undefined ? { worktreePath: options.worktreePath } : {}),
    ...(options?.envMode !== undefined ? { envMode: options.envMode } : {}),
    ...(options?.startFromOrigin !== undefined ? { startFromOrigin: options.startFromOrigin } : {}),
  };
}

export function useNewThreadHandler() {
  return createNewThreadHandler(useRouter());
}

export type NewThreadHandler = ReturnType<typeof createNewThreadHandler>;

export function createNewThreadHandler(router: AnyRouter) {
  const getCurrentRouteTarget = () => {
    const currentRouteParams = router.state.matches[router.state.matches.length - 1]?.params ?? {};
    return resolveThreadRouteTarget(currentRouteParams);
  };

  return (
    projectRef: ScopedProjectRef,
    options?: {
      workspaceId?: WorkspaceId | null;
      branch?: string | null;
      worktreePath?: string | null;
      envMode?: DraftThreadEnvMode;
      startFromOrigin?: boolean;
      replace?: boolean;
      /** Composer text for the draft, set before it shows. A draft with user text keeps it. */
      prompt?: string;
      /** Always allocate a fresh independent draft session instead of reusing an existing empty draft. */
      forceNew?: boolean;
      /** Mark the opened draft session as a pure UI-only ephemeral new-session surface. */
      ephemeral?: boolean;
      /** Explicit model selection to bind immediately on the created draft. */
      modelSelection?: ModelSelection | null;
    },
  ): Promise<{ draftId: DraftId; threadId: ThreadId } | null> => {
    const requestedWorkspace =
      options?.workspaceId != null
        ? readWorkspace({
            environmentId: projectRef.environmentId,
            workspaceId: options.workspaceId,
          })
        : null;
    const matchedWorktreeWorkspace =
      requestedWorkspace === null && options?.worktreePath
        ? (readProjectWorkspaces(projectRef).find((ws) => {
            if (!ws.worktreePath) return false;
            const norm = (value: string) =>
              value.trim().replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
            return norm(ws.worktreePath) === norm(options.worktreePath!);
          }) ?? null)
        : null;
    const effectiveWorkspace = requestedWorkspace ?? matchedWorktreeWorkspace;
    const resolvedOptions =
      effectiveWorkspace !== null
        ? {
            ...options,
            workspaceId: effectiveWorkspace.id,
            worktreePath: options?.worktreePath ?? effectiveWorkspace.worktreePath,
            branch:
              options?.branch ??
              (effectiveWorkspace.kind === "primary" ? null : effectiveWorkspace.branch),
            envMode:
              options?.envMode ??
              (effectiveWorkspace.worktreePath !== null
                ? ("worktree" as const)
                : ("local" as const)),
          }
        : options;
    const defaultWorkspaceIdForEnvMode = (envMode: DraftThreadEnvMode) =>
      envMode === "worktree" && !resolvedOptions?.worktreePath
        ? undefined
        : primaryWorkspaceId(projectRef.projectId);
    const hasSeedPrompt = options?.prompt !== undefined && options.prompt.trim().length > 0;
    const resolveEphemeralPatch = (
      existingDraft?: Pick<DraftThreadState, "ephemeral"> | null,
    ): { readonly ephemeral: boolean } | Record<string, never> => {
      if (hasSeedPrompt) {
        return options?.ephemeral !== undefined || existingDraft?.ephemeral === true
          ? { ephemeral: false }
          : {};
      }
      if (options?.ephemeral !== undefined) {
        return { ephemeral: options.ephemeral };
      }
      if (existingDraft?.ephemeral === true) {
        return { ephemeral: false };
      }
      return {};
    };
    const projects = readProjects();
    const projectGroupingSettings = selectProjectGroupingSettings(getClientSettings());
    // Read at call time; status pushes replace the config map and would recreate every sidebar handler.
    const environmentServerConfigs = appAtomRegistry.get(environmentServerConfigsAtom);
    const targetServerSettings =
      environmentServerConfigs.get(projectRef.environmentId)?.settings ?? DEFAULT_SERVER_SETTINGS;
    const {
      getComposerDraft,
      getDraftSessionByLogicalProjectKey,
      getDraftSession,
      getDraftThread,
      applyStickyState,
      setDraftThreadContext,
      setLogicalProjectDraftThreadId,
      setModelSelection,
      setPrompt,
    } = useComposerDraftStore.getState();
    // Never over text the user wrote: a draft can gain some while this awaits.
    const seedPrompt = (draftId: DraftId) => {
      if (options?.prompt === undefined) return;
      if (composerDraftHasUserContent(getComposerDraft(draftId))) return;
      setPrompt(draftId, options.prompt);
    };
    const requestingRouteHref = router.state.location.href;
    const routeChangedSinceRequest = () => router.state.location.href !== requestingRouteHref;
    const currentRouteTarget = getCurrentRouteTarget();
    const carrySourceShell =
      currentRouteTarget?.kind === "server" ? readThreadShell(currentRouteTarget.threadRef) : null;
    const carrySourceDraft =
      currentRouteTarget?.kind === "draft" ? getDraftSession(currentRouteTarget.draftId) : null;
    const carryBlockedByIsolation =
      options?.ephemeral === true || isIsolatedEphemeralDraftSession(carrySourceDraft);
    const carrySourceComposer =
      !carryBlockedByIsolation && currentRouteTarget
        ? getComposerDraft(
            currentRouteTarget.kind === "server"
              ? currentRouteTarget.threadRef
              : currentRouteTarget.draftId,
          )
        : null;
    const composerActiveProvider = draftModelSelectionApplies(
      carrySourceComposer,
      threadHasStarted(carrySourceShell),
    )
      ? (carrySourceComposer?.activeProvider ?? null)
      : null;
    const composerModelSelection = composerActiveProvider
      ? (carrySourceComposer?.modelSelectionByProvider[composerActiveProvider] ?? null)
      : null;
    const rawCarryModelSelection = carryBlockedByIsolation
      ? null
      : (composerModelSelection ?? carrySourceShell?.modelSelection ?? null);
    const carryModelSelection = rawCarryModelSelection
      ? stripReasoningEffortFromSelection(rawCarryModelSelection)
      : null;
    const carryInteractionMode = carryBlockedByIsolation
      ? null
      : (carrySourceComposer?.interactionMode ??
        carrySourceShell?.interactionMode ??
        carrySourceDraft?.interactionMode ??
        null);
    const project = projects.find(
      (candidate) =>
        candidate.id === projectRef.projectId &&
        candidate.environmentId === projectRef.environmentId,
    );
    // 秘书工作区仅维持唯一持久主会话：禁止任何手动新建会话路径，仅允许使用顶部「轮换」按钮。
    if (project !== undefined && isChiefWorkspaceProject(project)) {
      toastManager.add({
        type: "info",
        title: m(msg("Chief Secretary workspace keeps a single persistent session")),
        description: m(
          msg(
            "To start a fresh context, click the Rotate button in the Chief Secretary top banner.",
          ),
        ),
      });
      const existingChiefThread = readThreadShells()
        .filter(
          (candidate) =>
            candidate.environmentId === project.environmentId &&
            candidate.projectId === project.id &&
            candidate.archivedAt === null,
        )
        .toSorted((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))[0];
      if (existingChiefThread) {
        const existingRef = scopeThreadRef(
          existingChiefThread.environmentId,
          existingChiefThread.id,
        );
        const alreadyOnChief =
          currentRouteTarget?.kind === "server" &&
          currentRouteTarget.threadRef.environmentId === existingRef.environmentId &&
          currentRouteTarget.threadRef.threadId === existingRef.threadId;
        if (!alreadyOnChief) {
          void router.navigate({
            to: "/$environmentId/$threadId",
            params: buildThreadRouteParams(existingRef),
            replace: options?.replace ?? false,
          });
        }
      }
      return Promise.resolve(null);
    }
    const abandonedSinceRequest = () =>
      (!options?.forceNew && routeChangedSinceRequest()) ||
      (project !== undefined && readProject(projectRef) === null);
    const projectSettings = resolveProjectSettings(
      targetServerSettings,
      project?.id ?? null,
      project,
    );
    const targetProviders = environmentServerConfigs.get(projectRef.environmentId)?.providers ?? [];
    const configuredDefaultModelSelection = resolveProjectDefaultModelSelectionForDraft(
      projectSettings,
      targetProviders,
    );
    const fallbackResolution = resolveNewThreadModelSelection({
      defaultSelection:
        configuredDefaultModelSelection ??
        (carryModelSelection || useComposerDraftStore.getState().stickyActiveProvider !== null
          ? null
          : resolveProjectDefaultProviderModelSelection(
              targetProviders,
              targetServerSettings,
              projectRef.projectId,
            )),
      fallbackSelection: targetServerSettings.fallbackModelSelection ?? null,
      providers: targetProviders,
      settings: targetServerSettings,
      projectId: projectRef.projectId,
      now: Date.now(),
    });
    const projectDefaultModelSelection = fallbackResolution.fallback
      ? fallbackResolution.selection
      : configuredDefaultModelSelection;
    const defaultRuntimeMode = projectSettings.settings.defaultRuntimeMode;
    const resolveModelSelectionOverride = (destinationDraftId: DraftId) =>
      resolveNewThreadModelSelectionOverride({
        projectDefaultSelection: projectDefaultModelSelection ?? null,
        carrySelection: carryModelSelection,
        carrySourceDraftId:
          currentRouteTarget?.kind === "draft" ? currentRouteTarget.draftId : null,
        destinationDraftId,
      });
    const resolveDefaultEnvMode = async (): Promise<DraftThreadEnvMode> => {
      // Environment queries wait for a connection, so reading the project file on an
      // offline machine would never settle and the draft would never open.
      const consultProjectFile =
        project !== undefined &&
        projectSettings.settings.defaultThreadEnvMode === null &&
        appAtomRegistry
          .get(environmentSummaries.connectedEnvironmentIdsAtom)
          .includes(project.environmentId);
      const projectFile = consultProjectFile
        ? await readPrismuxProjectFile(project.environmentId, project.workspaceRoot)
        : null;
      return resolveNewThreadEnvMode({
        projectSettings: resolveProjectSettings(
          targetServerSettings,
          project?.id ?? null,
          project,
          projectFile,
        ),
        workspaceRoot: project?.workspaceRoot ?? null,
        newProjectsRoot: environmentServerConfigs.get(projectRef.environmentId)?.newProjectsRoot,
        projectHasThreads:
          readThreadShells().some(
            (thread) =>
              thread.environmentId === projectRef.environmentId &&
              thread.projectId === projectRef.projectId,
          ) ||
          readUnloadedThreadCount(
            [{ environmentId: projectRef.environmentId, id: projectRef.projectId }],
            [],
          ) > 0,
      });
    };
    const logicalProjectKey = project
      ? deriveLogicalProjectKeyFromSettings(project, projectGroupingSettings)
      : scopedProjectKey(projectRef);
    // Another opener (home's own first-project draft) may have reached this project's draft first.
    // Matches lag the location during a navigation, so compare against the location.
    const resultIfAbandoned = () => {
      const draft = getDraftSessionByLogicalProjectKey(logicalProjectKey);
      if (draft === null || draft.promotedTo != null || readProject(projectRef) === null) {
        return null;
      }
      const draftHref = router.buildLocation({
        to: "/draft/$draftId",
        params: { draftId: draft.draftId },
      }).href;
      return router.state.location.href === draftHref
        ? { draftId: draft.draftId, threadId: draft.threadId }
        : null;
    };
    const hasWorkspaceIdOption = resolvedOptions?.workspaceId !== undefined;
    const hasBranchOption = resolvedOptions?.branch !== undefined;
    const hasWorktreePathOption = resolvedOptions?.worktreePath !== undefined;
    const hasEnvModeOption = resolvedOptions?.envMode !== undefined;
    const hasStartFromOriginOption = resolvedOptions?.startFromOrigin !== undefined;
    const storedDraftThread = getDraftSessionByLogicalProjectKey(logicalProjectKey);
    const storedDraftThreadRef = storedDraftThread
      ? scopeThreadRef(storedDraftThread.environmentId, storedDraftThread.threadId)
      : null;
    const reusableStoredDraftThread =
      storedDraftThread !== null &&
      storedDraftThread.promotedTo == null &&
      storedDraftThreadRef !== null &&
      readThreadShell(storedDraftThreadRef) === null
        ? storedDraftThread
        : null;
    if (storedDraftThreadRef && reusableStoredDraftThread === null) {
      markPromotedDraftThreadByRef(storedDraftThreadRef);
    }
    const emptyStoredDraftThread =
      reusableStoredDraftThread &&
      !composerDraftHasUserContent(getComposerDraft(reusableStoredDraftThread.draftId))
        ? reusableStoredDraftThread
        : null;
    const latestActiveDraftThread: DraftThreadState | null = currentRouteTarget
      ? currentRouteTarget.kind === "server"
        ? getDraftThread(currentRouteTarget.threadRef)
        : getDraftSession(currentRouteTarget.draftId)
      : null;
    if (!options?.forceNew && emptyStoredDraftThread) {
      return (async () => {
        const isDraftAlreadyOpen =
          currentRouteTarget?.kind === "draft" &&
          currentRouteTarget.draftId === emptyStoredDraftThread.draftId;
        const hasExplicitWorkspaceOption =
          hasWorkspaceIdOption ||
          hasBranchOption ||
          hasWorktreePathOption ||
          hasEnvModeOption ||
          hasStartFromOriginOption;
        let workspaceContext: NewThreadWorkspaceOptions | null = null;
        if (hasExplicitWorkspaceOption) {
          workspaceContext = pickExplicitWorkspaceOptions(resolvedOptions);
        } else if (!isDraftAlreadyOpen) {
          const defaultEnvMode = await resolveDefaultEnvMode();
          if (abandonedSinceRequest()) {
            return resultIfAbandoned();
          }
          // Concurrent calls may change the draft; stale resets, remaps, or navigation could clobber it.
          const routeTargetNow = getCurrentRouteTarget();
          const openedMeanwhile =
            routeTargetNow?.kind === "draft" &&
            routeTargetNow.draftId === emptyStoredDraftThread.draftId;
          const promotedMeanwhile =
            storedDraftThreadRef !== null && readThreadShell(storedDraftThreadRef) !== null;
          const remappedMeanwhile =
            getDraftSessionByLogicalProjectKey(logicalProjectKey)?.draftId !==
            emptyStoredDraftThread.draftId;
          const investedMeanwhile = composerDraftHasUserContent(
            getComposerDraft(emptyStoredDraftThread.draftId),
          );
          if (openedMeanwhile || promotedMeanwhile || remappedMeanwhile || investedMeanwhile) {
            return null;
          }
          const fallbackWorkspaceId = defaultWorkspaceIdForEnvMode(defaultEnvMode);
          workspaceContext = {
            ...(fallbackWorkspaceId !== undefined ? { workspaceId: fallbackWorkspaceId } : {}),
            branch: null,
            worktreePath: null,
            envMode: defaultEnvMode,
            startFromOrigin: resolveNewDraftStartFromOrigin({
              envMode: defaultEnvMode,
              newWorktreesStartFromOrigin: projectSettings.settings.newWorktreesStartFromOrigin,
            }),
          };
        }
        if (workspaceContext) {
          setDraftThreadContext(emptyStoredDraftThread.draftId, {
            ...workspaceContext,
            ...(!isDraftAlreadyOpen ? { runtimeMode: defaultRuntimeMode } : {}),
            ...(carryInteractionMode ? { interactionMode: carryInteractionMode } : {}),
          });
        }
        const storedDraft = getComposerDraft(emptyStoredDraftThread.draftId);
        const storedDraftHasExplicitModelPick = hasExplicitComposerModelSelection(storedDraft);
        if (options?.modelSelection) {
          setModelSelection(emptyStoredDraftThread.draftId, options.modelSelection, {
            explicit: true,
            replaceOptions: true,
          });
        } else if (!storedDraftHasExplicitModelPick) {
          applyStickyState(emptyStoredDraftThread.draftId, { stripReasoningEffort: true });
          const modelSelectionOverride = resolveModelSelectionOverride(
            emptyStoredDraftThread.draftId,
          );
          if (modelSelectionOverride) {
            setModelSelection(emptyStoredDraftThread.draftId, modelSelectionOverride, {
              replaceOptions: true,
            });
          }
        }
        // Remapping physical projects clears workspace context; preserve the branch and worktree.
        setLogicalProjectDraftThreadId(
          logicalProjectKey,
          projectRef,
          emptyStoredDraftThread.draftId,
          {
            threadId: emptyStoredDraftThread.threadId,
            ...workspaceContext,
            ...(!isDraftAlreadyOpen ? { runtimeMode: defaultRuntimeMode } : {}),
            ...(carryInteractionMode ? { interactionMode: carryInteractionMode } : {}),
            ...resolveEphemeralPatch(emptyStoredDraftThread),
          },
        );
        const opened = {
          draftId: emptyStoredDraftThread.draftId,
          threadId: emptyStoredDraftThread.threadId,
        };
        seedPrompt(emptyStoredDraftThread.draftId);
        const routeTargetAfterWrites = getCurrentRouteTarget();
        if (
          routeTargetAfterWrites?.kind === "draft" &&
          routeTargetAfterWrites.draftId === emptyStoredDraftThread.draftId
        ) {
          return opened;
        }
        await router.navigate({
          to: "/draft/$draftId",
          params: { draftId: emptyStoredDraftThread.draftId },
          replace: options?.replace ?? false,
        });
        return opened;
      })();
    }

    if (
      !options?.forceNew &&
      latestActiveDraftThread &&
      currentRouteTarget?.kind === "draft" &&
      latestActiveDraftThread.logicalProjectKey === logicalProjectKey &&
      latestActiveDraftThread.promotedTo == null &&
      !composerDraftHasUserContent(getComposerDraft(currentRouteTarget.draftId))
    ) {
      if (
        hasWorkspaceIdOption ||
        hasBranchOption ||
        hasWorktreePathOption ||
        hasEnvModeOption ||
        hasStartFromOriginOption
      ) {
        setDraftThreadContext(
          currentRouteTarget.draftId,
          pickExplicitWorkspaceOptions(resolvedOptions),
        );
      }
      setLogicalProjectDraftThreadId(logicalProjectKey, projectRef, currentRouteTarget.draftId, {
        threadId: latestActiveDraftThread.threadId,
        createdAt: latestActiveDraftThread.createdAt,
        runtimeMode: latestActiveDraftThread.runtimeMode,
        interactionMode: latestActiveDraftThread.interactionMode,
        ...pickExplicitWorkspaceOptions(resolvedOptions),
        ...resolveEphemeralPatch(latestActiveDraftThread),
      });
      seedPrompt(currentRouteTarget.draftId);
      return Promise.resolve({
        draftId: currentRouteTarget.draftId,
        threadId: latestActiveDraftThread.threadId,
      });
    }

    const draftId = newDraftId();
    const threadId = newThreadId();
    const createdAt = new Date().toISOString();
    return (async () => {
      const initialEnvMode = resolvedOptions?.envMode ?? (await resolveDefaultEnvMode());
      if (abandonedSinceRequest()) {
        return resultIfAbandoned();
      }
      // Reuse drafts registered while awaiting so their pending navigation cannot lose them.
      const racedDraft = options?.forceNew
        ? null
        : getDraftSessionByLogicalProjectKey(logicalProjectKey);
      if (
        racedDraft &&
        racedDraft.draftId !== storedDraftThread?.draftId &&
        readThreadShell(scopeThreadRef(racedDraft.environmentId, racedDraft.threadId)) === null
      ) {
        const racedHasContent = composerDraftHasUserContent(getComposerDraft(racedDraft.draftId));
        setLogicalProjectDraftThreadId(logicalProjectKey, projectRef, racedDraft.draftId, {
          threadId: racedDraft.threadId,
          createdAt: racedDraft.createdAt,
          runtimeMode: racedDraft.runtimeMode,
          interactionMode: racedDraft.interactionMode,
          ...pickExplicitWorkspaceOptions(resolvedOptions),
          ...(racedHasContent ? {} : resolveEphemeralPatch(racedDraft)),
        });
        seedPrompt(racedDraft.draftId);
        await router.navigate({
          to: "/draft/$draftId",
          params: { draftId: racedDraft.draftId },
          replace: options?.replace ?? false,
        });
        return { draftId: racedDraft.draftId, threadId: racedDraft.threadId };
      }
      const initialWorkspaceId =
        resolvedOptions?.workspaceId !== undefined
          ? resolvedOptions.workspaceId
          : defaultWorkspaceIdForEnvMode(initialEnvMode);
      setLogicalProjectDraftThreadId(logicalProjectKey, projectRef, draftId, {
        threadId,
        createdAt,
        ...(initialWorkspaceId !== undefined ? { workspaceId: initialWorkspaceId } : {}),
        branch: resolvedOptions?.branch ?? null,
        worktreePath: resolvedOptions?.worktreePath ?? null,
        envMode: initialEnvMode,
        startFromOrigin:
          resolvedOptions?.startFromOrigin ??
          resolveNewDraftStartFromOrigin({
            envMode: initialEnvMode,
            newWorktreesStartFromOrigin: projectSettings.settings.newWorktreesStartFromOrigin,
          }),
        runtimeMode: defaultRuntimeMode,
        ...(carryInteractionMode ? { interactionMode: carryInteractionMode } : {}),
        ...resolveEphemeralPatch(),
        ...(options?.forceNew ? { preservePreviousDraft: true } : {}),
      });
      if (options?.modelSelection) {
        setModelSelection(draftId, options.modelSelection, {
          explicit: true,
          replaceOptions: true,
        });
      } else {
        applyStickyState(draftId, { stripReasoningEffort: true });
        const modelSelectionOverride = resolveModelSelectionOverride(draftId);
        if (modelSelectionOverride) {
          setModelSelection(draftId, modelSelectionOverride, { replaceOptions: true });
        }
      }
      seedPrompt(draftId);
      await router.navigate({
        to: "/draft/$draftId",
        params: { draftId },
        replace: options?.replace ?? false,
      });
      return { draftId, threadId };
    })();
  };
}

export function resolveDefaultProjectRef(
  projects: ReadonlyArray<EnvironmentProject>,
  projectOrder: readonly string[],
  lastUsedProjectKey: string | null,
  fallbackReady = true,
  groupingSettings?: ProjectGroupingSettings,
): ScopedProjectRef | null {
  const lastUsed = projects.find(
    (project) =>
      project.archivedAt == null &&
      !isChiefWorkspaceProject(project) &&
      scopedProjectKey(scopeProjectRef(project.environmentId, project.id)) === lastUsedProjectKey,
  );
  if (lastUsed) return scopeProjectRef(lastUsed.environmentId, lastUsed.id);
  if (!fallbackReady) return null;
  const liveProjects = projects.filter(
    (project) => project.archivedAt == null && !isChiefWorkspaceProject(project),
  );
  const [firstProject] = orderItemsByPreferredIds({
    items: liveProjects,
    preferredIds: projectOrder,
    getId: getProjectOrderKey,
    getPreferenceIds: (project) => [
      getProjectOrderKey(project),
      legacyProjectCwdPreferenceKey(project.workspaceRoot),
    ],
  });
  if (!firstProject) return null;
  const defaultProject = groupingSettings
    ? resolveGroupDefaultProject(firstProject, liveProjects, groupingSettings)
    : firstProject;
  return scopeProjectRef(defaultProject.environmentId, defaultProject.id);
}

export function useHandleNewThread() {
  const projectOrder = useUiStateStore((store) => store.projectOrder);
  const [lastUsedProjectKey] = useLocalStorage(
    LAST_USED_PROJECT_STORAGE_KEY,
    null,
    lastUsedProjectKeySchema,
  );
  const defaultProjectFallbackReady = useAtomValue(
    defaultProjectFallbackReadyAtom(lastUsedProjectKey),
  );
  const routeTarget = useThreadRouteTarget();
  const routeThreadRef = routeTarget?.kind === "server" ? routeTarget.threadRef : null;
  const routeDraftId = routeTarget?.kind === "draft" ? routeTarget.draftId : null;
  const activeThread = useQuietThreadShell(routeThreadRef);
  const getDraftThread = useComposerDraftStore((store) => store.getDraftThread);
  const activeDraftThread = useComposerDraftStore(() =>
    routeTarget
      ? routeTarget.kind === "server"
        ? getDraftThread(routeTarget.threadRef)
        : useComposerDraftStore.getState().getDraftSession(routeTarget.draftId)
      : null,
  );
  const projects = useProjects();
  const handleNewThread = useNewThreadHandler();
  const groupingSettings = useClientSettings(selectProjectGroupingSettings);
  const defaultProjectRef = resolveDefaultProjectRef(
    projects,
    projectOrder,
    lastUsedProjectKey,
    defaultProjectFallbackReady,
    groupingSettings,
  );

  return {
    activeDraftThread,
    activeThread,
    defaultProjectRef,
    defaultProjectFallbackReady,
    handleNewThread,
    routeDraftId,
    routeThreadRef,
  };
}
