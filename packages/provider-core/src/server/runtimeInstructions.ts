import type { ProviderAdapterV2RuntimePolicy } from "./ProviderAdapter.ts";
import { detectPrismuxPromptIntent } from "./orchestrationInstructions.ts";

/** Session-invariant; encourages every main-thread harness to maintain Prismux's live task checklist cleanly. */
export const TASK_PROGRESS_PANEL_INSTRUCTIONS = `<task_progress>Prismux displays a live task checklist panel above the composer synced from your native checklist/plan tool (\`update_steps\`, \`TodoWrite\`, \`TaskCreate\`/\`TaskUpdate\`, \`update_plan\`, \`todo_write\`, or \`todowrite\`). Proactively create and maintain it as soon as you start any multi-step task (2+ distinct steps, code edits, debugging, research, or multi-tool work), instead of reserving it only for huge projects. Keep one active step marked in-progress at a time, update progress as milestones finish, and mark every step completed before your final reply so the panel auto-closes cleanly. When a new task starts in the same thread, replace the checklist with fresh steps for the new task (or pass an empty list for a quick Q&A) so previous completed steps never linger.</task_progress>`;

/** Session-invariant; harnesses with a native system-prompt append can carry it once per session. */
export const PULL_REQUEST_LINKING_INSTRUCTIONS = `<pull_request_linking>
Link each PR you create, take over, or push to: pr_thread(action:"link"), with full URL (or batch urls), every stack layer, as your next call. Host tools don't link for you. If linking fails, say so. Skip PRs you only read or review and PRs named only as background. Call pr_thread(action:"watch") when asked to monitor or babysit, or when work you were asked to do, such as a merge, still waits on checks or reviews, even after an earlier unwatch. Finish any needed branch update and push first, then watch and end your turn. Otherwise act now or hand back. Delegated children never watch, even if the brief says babysit. After PR work, a child's last line is: PR <full URL>, head <SHA>, checks and reviews <state>. Links and watches persist across pushes. For PR waits, no sleep, loops, gh --watch, Monitor or ScheduleWakeup. Before handback, call pr_thread(action:"unwatch") on any PR you watch. When pr_read/pr_write tools are listed, use them, not gh or cafe, to read, list, open, edit, review, reply on, close, merge PRs, or inspect/rerun CI checks. pr_write(action:"create") links for you.
If available, call prismux_issue_write(action:"link") for each issue you take on or file, even via CLI; skip issues you only read.
</pull_request_linking>`;

export function shouldIncludePullRequestLinking(input: {
  readonly pullRequestLinking?: boolean | undefined;
  readonly prompt?: string | undefined;
  readonly isSubagent?: boolean | undefined;
  readonly isGitProject?: boolean | undefined;
}): boolean {
  if (input.pullRequestLinking === false) return false;
  if (input.pullRequestLinking === true) return true;
  if (input.isGitProject === false) return false;
  if (input.prompt !== undefined) {
    return detectPrismuxPromptIntent(input.prompt).needsPullRequestLinking;
  }
  return input.isSubagent !== true;
}

/** Omit model and effort when the harness manages them dynamically. */
export function buildRuntimeInstructions(runtime: {
  readonly harness: string;
  readonly model?: string | undefined;
  readonly modelName?: string | undefined;
  readonly reasoningEffort?: string | undefined;
  /** Explicitly controls PR linking; when omitted, inferred on demand from prompt & thread role. */
  readonly pullRequestLinking?: boolean | undefined;
  /** Explicitly controls live task checklist guidance; defaults to true on top-level threads and false on subagents. */
  readonly taskProgressPanel?: boolean | undefined;
  /** Prompt text used to decide whether PR/issue linking guidance is relevant for this turn. */
  readonly prompt?: string | undefined;
  /** Delegated subagent threads omit PR/issue linking unless the task prompt involves PR/git work. */
  readonly isSubagent?: boolean | undefined;
  /** False skips PR/issue linking on non-git projects. */
  readonly isGitProject?: boolean | undefined;
  /** Adds the folder list of a multi-folder thread and optional managed artifact directory. */
  readonly runtimePolicy?:
    | Pick<
        ProviderAdapterV2RuntimePolicy,
        "cwd" | "workspace" | "interactionMode" | "managedArtifactRoots"
      >
    | undefined;
}): string {
  const harness = toSingleLine(runtime.harness);
  const model = toSingleLine(runtime.model ?? "");
  const modelName = toSingleLine(runtime.modelName ?? "");
  const effort = toSingleLine(runtime.reasoningEffort ?? "");
  const modelLabel =
    modelName && modelName !== model ? `${modelName} (model slug: ${model})` : model;
  const modelInfo = model && model !== "auto" && model !== "default" ? `, as ${modelLabel}` : "";
  const effortInfo = effort ? ` with ${effort} reasoning effort` : "";
  const runtimeInfo = `<runtime_info>In case you're asked: you are running in Prismux through the ${harness} harness${modelInfo}${effortInfo}. No need to mention this otherwise. You can embed images, video, and audio using Markdown image syntax with absolute file paths. Link every other file you cite or produce by its absolute path, as in [http.ts:42](/abs/path/http.ts:42), so the user can open it in Prismux's files viewer.</runtime_info>`;
  const includeTaskProgress = runtime.taskProgressPanel ?? runtime.isSubagent !== true;
  const includePullRequestLinking = shouldIncludePullRequestLinking({
    pullRequestLinking: runtime.pullRequestLinking,
    prompt: runtime.prompt,
    isSubagent: runtime.isSubagent,
    isGitProject: runtime.isGitProject,
  });
  const workspace =
    runtime.runtimePolicy === undefined ? "" : buildWorkspaceInstructions(runtime.runtimePolicy);
  const artifactRoot = runtime.runtimePolicy?.managedArtifactRoots?.[0]?.trim();
  const artifactHint =
    artifactRoot && runtime.runtimePolicy?.interactionMode === "plan"
      ? `<plan_artifact_dir>When saving implementation_plan.md or walkthrough.md in Plan Mode, prefer writing inside ${folderPath(artifactRoot)} so artifacts stay alongside this project workspace.</plan_artifact_dir>`
      : "";
  return [
    runtimeInfo,
    ...(includeTaskProgress ? [TASK_PROGRESS_PANEL_INSTRUCTIONS] : []),
    ...(includePullRequestLinking ? [PULL_REQUEST_LINKING_INSTRUCTIONS] : []),
    ...(workspace === "" ? [] : [workspace]),
    ...(artifactHint === "" ? [] : [artifactHint]),
  ].join("\n\n");
}

function toSingleLine(value: string): string {
  return value.replaceAll(/\s+/g, " ").trim();
}

// Codex truncates context entries over 4,000 bytes, and this block is sent as its own entry.
const WORKSPACE_INSTRUCTIONS_MAX_BYTES = 3_600;
const FOLDER_NAME_MAX_LENGTH = 64;
// Control characters and Unicode line separators would let a name or path add lines.
const LINE_BREAKING = /[\p{Cc}\p{Zl}\p{Zp}]/gu;
const textEncoder = new TextEncoder();

const byteLength = (value: string) => textEncoder.encode(value).length;

/** Names come from users and disk; keep each one a short label that cannot close the block. */
function folderLabel(name: string): string {
  const label = Array.from(
    name.replaceAll(LINE_BREAKING, " ").replaceAll(/[<>`]/g, " ").replaceAll(/\s+/g, " ").trim(),
  );
  if (label.length === 0) return "folder";
  return label.length > FOLDER_NAME_MAX_LENGTH
    ? `${label.slice(0, FOLDER_NAME_MAX_LENGTH - 1).join("")}…`
    : label.join("");
}

const folderPath = (value: string) =>
  value.replaceAll(LINE_BREAKING, "?").replaceAll("<", "‹").replaceAll(">", "›");

/** Lists a multi-folder thread's folders. Empty for single-folder threads, so their text is unchanged. */
export function buildWorkspaceInstructions(
  runtimePolicy: Pick<ProviderAdapterV2RuntimePolicy, "cwd" | "workspace">,
): string {
  const workspace = runtimePolicy.workspace;
  if (workspace === undefined || workspace.folders.length === 0) return "";
  const head = [
    "<workspace_folders>",
    "This project spans several folders. Each Git repository has its own history and branches: run Git commands inside the repository you change, and commit each one separately.",
    ...(runtimePolicy.cwd === null
      ? []
      : [`- Your working directory: ${folderPath(runtimePolicy.cwd)}`]),
  ];
  const tail = ["</workspace_folders>"];
  const entries = workspace.folders.map(
    (folder) =>
      `- ${folderLabel(folder.name)} (${folder.isGitRepository ? "Git repository" : "folder"}): ${folderPath(folder.path)}`,
  );
  // Reserve room for the line that counts folders left out.
  let budget = WORKSPACE_INSTRUCTIONS_MAX_BYTES - byteLength([...head, ...tail].join("\n")) - 32;
  const shown: Array<string> = [];
  for (const entry of entries) {
    budget -= byteLength(entry) + 1;
    if (budget < 0) break;
    shown.push(entry);
  }
  const hidden = entries.length - shown.length;
  return [...head, ...shown, ...(hidden > 0 ? [`- Not listed: ${hidden} more`] : []), ...tail].join(
    "\n",
  );
}
