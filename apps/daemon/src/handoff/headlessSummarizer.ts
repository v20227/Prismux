import type { ChiefProviderKind, HandoffSummary } from "@prismux/protocol";
import {
  isSupportedHeadlessChiefProvider,
  resolveHeadlessChiefInvocation,
  runHeadlessAcpSingleTurn,
  runSafeCliCapture,
  type HeadlessChiefInvocation,
  type HeadlessChiefRunOutcome,
} from "../chief/ChiefHeadlessRunner.js";
import type {
  HandoffExecutionRequest,
  HandoffSummarizer,
  HandoffTranscriptMessage,
} from "./HandoffEngine.js";

export interface HeadlessHandoffSummarizerDeps {
  readonly getActiveProviderModel: () => {
    readonly provider: ChiefProviderKind;
    readonly model?: string | undefined;
  };
  readonly getDefaultCwd: () => string;
  readonly resolveInvocation?: typeof resolveHeadlessChiefInvocation;
  readonly runCli?: typeof runSafeCliCapture;
  readonly runAcp?: typeof runHeadlessAcpSingleTurn;
  readonly timeoutMs?: number;
}

const DEFAULT_SUMMARIZER_TIMEOUT_MS = 30_000;
const MAX_TRANSCRIPT_CHARS = 12_000;

export function buildHandoffSummarizationPrompt(input: {
  readonly request: HandoffExecutionRequest;
  readonly transcript: ReadonlyArray<HandoffTranscriptMessage>;
  readonly fallbackSummary: HandoffSummary;
}): string {
  const transcriptText = input.transcript
    .map((message) => `${message.role}: ${message.content}`)
    .join("\n")
    .slice(-MAX_TRANSCRIPT_CHARS);
  return [
    "你负责把一段编码会话记录蒸馏成结构化续跑摘要。只输出一个 JSON 对象，不要任何解释或 Markdown 代码块外的内容。",
    'JSON 字段：{"goal": string, "decisions": string[], "touchedFiles": string[], "openQuestions": string[]}。',
    "goal 用一句话说清用户真正想要的结果；decisions 只记录已拍板的关键决定；touchedFiles 只列对话中真实出现过的文件路径；openQuestions 只列尚未解决的问题。",
    "",
    "## 参考摘要（正则蒸馏，可修正但不要编造不存在的信息）",
    JSON.stringify(input.fallbackSummary),
    "",
    "## 会话记录",
    transcriptText || "（无记录）",
  ].join("\n");
}

export function parseHandoffSummarizerOutput(output: string): Partial<HandoffSummary> {
  const start = output.indexOf("{");
  const end = output.lastIndexOf("}");
  if (start < 0 || end <= start) {
    throw new Error("Handoff summarizer output contains no JSON object.");
  }
  const parsed = JSON.parse(output.slice(start, end + 1)) as Record<string, unknown>;
  const stringList = (value: unknown): string[] | undefined =>
    Array.isArray(value)
      ? value.filter((item): item is string => typeof item === "string")
      : undefined;
  return {
    ...(typeof parsed.goal === "string" ? { goal: parsed.goal } : {}),
    ...(stringList(parsed.decisions) !== undefined
      ? { decisions: stringList(parsed.decisions) }
      : {}),
    ...(stringList(parsed.touchedFiles) !== undefined
      ? { touchedFiles: stringList(parsed.touchedFiles) }
      : {}),
    ...(stringList(parsed.openQuestions) !== undefined
      ? { openQuestions: stringList(parsed.openQuestions) }
      : {}),
  };
}

// Production summarizer backed by the daemon's headless chief invocation path.
// Any provider/resolve/run/parse failure throws; HandoffEngine then keeps its
// deterministic regex fallback summary, so wiring this never hard-breaks handoff.
export function createHeadlessHandoffSummarizer(
  deps: HeadlessHandoffSummarizerDeps,
): HandoffSummarizer {
  const resolveInvocation = deps.resolveInvocation ?? resolveHeadlessChiefInvocation;
  const runCli = deps.runCli ?? runSafeCliCapture;
  const runAcp = deps.runAcp ?? runHeadlessAcpSingleTurn;
  const timeoutMs = deps.timeoutMs ?? DEFAULT_SUMMARIZER_TIMEOUT_MS;

  return async ({ request, transcript, fallbackSummary }) => {
    const { provider, model } = deps.getActiveProviderModel();
    if (!isSupportedHeadlessChiefProvider(provider)) {
      throw new Error(`Handoff summarizer: unsupported headless provider "${provider}".`);
    }
    const prompt = buildHandoffSummarizationPrompt({ request, transcript, fallbackSummary });
    const cwd = request.targetWorkspace?.trim() || deps.getDefaultCwd();
    const invocation: HeadlessChiefInvocation | { readonly unsupportedReason: string } =
      await resolveInvocation({
        provider,
        prompt,
        ...(model ? { model } : {}),
        cwd,
      });
    if ("unsupportedReason" in invocation) {
      throw new Error(`Handoff summarizer: ${invocation.unsupportedReason}`);
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let outcome: HeadlessChiefRunOutcome;
    try {
      outcome =
        invocation.mode === "acp-single-turn"
          ? await runAcp(invocation, controller.signal)
          : await runCli(invocation, controller.signal);
    } finally {
      clearTimeout(timer);
    }
    if (!outcome.ok || outcome.output === undefined || outcome.output.trim().length === 0) {
      throw new Error(
        `Handoff summarizer: headless run failed${outcome.error ? `: ${outcome.error}` : "."}`,
      );
    }
    return parseHandoffSummarizerOutput(outcome.output);
  };
}
