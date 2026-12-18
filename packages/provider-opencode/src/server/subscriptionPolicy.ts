/**
 * OpenCode 多上游接入的 Google AI Ultra / Google OAuth 个人订阅识别助手（纯字符串识别，零接触 auth.json / opencode.db）。
 */
const OPENCODE_GOOGLE_SUBSCRIPTION_SUB_PROVIDERS = new Set([
  "google-ai-ultra",
  "google-gemini-cli",
  "antigravity",
  "google-antigravity",
  "google-oauth",
]);

export function normalizeOpenCodeSubProvider(subProvider: string | undefined): string | undefined {
  const trimmed = subProvider?.trim().toLowerCase();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

/** 判断 OpenCode 子提供方是否属于 Google AI Ultra / Google 个人订阅 OAuth 通道。 */
export function isOpenCodeGoogleSubscriptionSubProvider(subProvider: string | undefined): boolean {
  const normalized = normalizeOpenCodeSubProvider(subProvider);
  return normalized !== undefined && OPENCODE_GOOGLE_SUBSCRIPTION_SUB_PROVIDERS.has(normalized);
}

/** 从 `<subProvider>/<modelId>` 形式的 OpenCode 模型标识提取并判定是否属于 Google 个人订阅通道。 */
export function isOpenCodeGoogleSubscriptionModelSlug(modelSlug: string | undefined): boolean {
  if (typeof modelSlug !== "string") return false;
  const slashIndex = modelSlug.indexOf("/");
  if (slashIndex <= 0) return false;
  return isOpenCodeGoogleSubscriptionSubProvider(modelSlug.slice(0, slashIndex));
}

export function openCodeGoogleSubscriptionTextGenErrorDetail(
  subProvider: string | undefined,
): string {
  const providerLabel = normalizeOpenCodeSubProvider(subProvider) ?? "google-ai-ultra";
  return `ERR_SUBSCRIPTION_ORCHESTRATION_BLOCKED (ERR_TITLE_GEN_GOOGLE_SUBSCRIPTION_BLOCKED): OpenCode model provider '${providerLabel}' runs via personal Google subscription / AI Ultra OAuth and cannot be used for background tool-disabled text generation. Choose a standalone text generator API or API-key model instead.`;
}
