/**
 * Pi 接入的 Google AI Ultra / Google OAuth 个人订阅识别助手（纯字符串识别，零接触凭据文件）。
 */
const PI_GOOGLE_SUBSCRIPTION_SUB_PROVIDERS = new Set([
  "google-ai-ultra",
  "google-gemini-cli",
  "antigravity",
  "google-antigravity",
  "google-oauth",
]);

export function normalizePiSubProvider(subProvider: string | undefined): string | undefined {
  const trimmed = subProvider?.trim().toLowerCase();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

/** 判断子提供方是否属于 Google AI Ultra / Google 个人订阅 OAuth 通道。 */
export function isPiGoogleSubscriptionSubProvider(subProvider: string | undefined): boolean {
  const normalized = normalizePiSubProvider(subProvider);
  return normalized !== undefined && PI_GOOGLE_SUBSCRIPTION_SUB_PROVIDERS.has(normalized);
}

/** 从 `<subProvider>/<modelId>` 形式的 Pi 模型标识提取并判定是否属于 Google 个人订阅通道。 */
export function isPiGoogleSubscriptionModelSlug(modelSlug: string | undefined): boolean {
  if (typeof modelSlug !== "string") return false;
  const slashIndex = modelSlug.indexOf("/");
  if (slashIndex <= 0) return false;
  return isPiGoogleSubscriptionSubProvider(modelSlug.slice(0, slashIndex));
}

export function piGoogleSubscriptionTextGenErrorDetail(subProvider: string | undefined): string {
  const providerLabel = normalizePiSubProvider(subProvider) ?? "google-ai-ultra";
  return `ERR_SUBSCRIPTION_ORCHESTRATION_BLOCKED (ERR_TITLE_GEN_GOOGLE_SUBSCRIPTION_BLOCKED): Pi model provider '${providerLabel}' runs via personal Google subscription / AI Ultra OAuth and cannot be used for tool-disabled (--no-tools) text generation. Choose a standalone text generator API or API-key model instead.`;
}
