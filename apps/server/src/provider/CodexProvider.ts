import { resolveProviderProbeTimeoutMs } from "@prismux/provider-core/server/snapshotProbe";
import { pipe } from "effect/Function";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as RcMap from "effect/RcMap";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as Types from "effect/Types";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as CodexClient from "@prismux/effect-codex-app-server/client";
import * as CodexSchema from "@prismux/effect-codex-app-server/schema";
import * as CodexErrors from "@prismux/effect-codex-app-server/errors";

import type {
  CodexSettings,
  CustomModelSetting,
  ServerProvider,
  ServerProviderState,
  ModelCapabilities,
  ProviderOptionDescriptor,
  ServerProviderModel,
  ServerProviderSkill,
  ServerProviderSlashCommand,
} from "@prismux/core-contracts";
import { PREFERRED_DEFAULT_CODEX_MODELS, ServerSettingsError } from "@prismux/core-contracts";

import {
  codexModelFamily,
  createModelCapabilities,
  formatCodexModelName,
} from "@prismux/core-shared/model";
import { resolveSpawnCommand } from "@prismux/core-shared/shell";
import { codexAppServerArgs, resolveCodexLaunchArgs } from "./codexLaunchArgs.ts";
import {
  buildServerProvider,
  COMPACT_SLASH_COMMAND,
  DEFAULT_TIMEOUT_MS,
  providerModelsFromSettings,
  providerProbeEnvironment,
  spawnAndCollect,
  type ServerProviderDraft,
} from "@prismux/provider-core/server/snapshotProbe";
import {
  discoverDiskSkillsSync,
  discoverMarkdownPromptCommandsSync,
  discoverProviderDiskSkillsSync,
  mergeDiscoveredSkills,
} from "@prismux/provider-core/server/diskSkills";
import { expandHomePath } from "@prismux/provider-core/server/pathExpansion";
import { makeUnavailableUsageLimits } from "@prismux/provider-core/server/usageLimits";
import {
  codexRateLimitsFailureMessage,
  codexRateLimitsToLimits,
  type CodexRateLimitSnapshot,
  type CodexResetCreditsSummary,
} from "./codexUsageLimits.ts";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Ensure isolated probe cwd synchronously before spawn so probe startup does not yield ahead of registry sync.
import * as NodeFS from "node:fs";
import * as HostProcess from "@prismux/core-shared/HostProcess";
import * as ProviderHost from "@prismux/provider-core/server/ProviderHost";
import * as ServerConfig from "../config.ts";
import packageJson from "../../package.json" with { type: "json" };
const isCodexAppServerSpawnError = Schema.is(CodexErrors.CodexAppServerSpawnError);

type CodexRateLimitsProbe =
  | {
      readonly snapshot: CodexRateLimitSnapshot;
      readonly rateLimitsByLimitId?:
        | Readonly<Record<string, CodexRateLimitSnapshot>>
        | null
        | undefined;
      readonly resetCredits: CodexResetCreditsSummary | null | undefined;
      readonly accountId?: string | null | undefined;
    }
  | { readonly failure: string };

const CodexRoutingConfig = Schema.Struct({
  model_provider: Schema.optionalKey(Schema.NullOr(Schema.String)),
  openai_base_url: Schema.optionalKey(Schema.NullOr(Schema.String)),
  model_providers: Schema.optionalKey(
    Schema.Record(
      Schema.String,
      Schema.Struct({ base_url: Schema.optionalKey(Schema.NullOr(Schema.String)) }),
    ),
  ),
});
const decodeCodexRoutingConfig = Schema.decodeUnknownOption(CodexRoutingConfig);

const CodexCyberAccessConfig = Schema.Struct({
  daybreak: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  features: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        api_key_cyber_access_programs: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
      }),
    ),
  ),
});
const decodeCodexCyberAccessConfig = Schema.decodeUnknownOption(CodexCyberAccessConfig);

// Null is Codex's auth-dependent OpenAI default; undefined is a route that cannot be read.
function codexRouteBaseUrl(config: unknown): string | null | undefined {
  const decoded = decodeCodexRoutingConfig(config);
  if (Option.isNone(decoded)) return undefined;
  const routing = decoded.value;
  const providerId = routing.model_provider ?? "openai";
  if (providerId === "openai") return routing.openai_base_url || null;
  const provider = routing.model_providers?.[providerId];
  return provider ? (provider.base_url ?? null) : undefined;
}

function routesToNativeOpenai(config: unknown): boolean {
  const baseUrl = codexRouteBaseUrl(config);
  if (baseUrl === undefined) return false;
  if (baseUrl === null) return true;
  if (!URL.canParse(baseUrl)) return false;
  const url = new URL(baseUrl);
  return (
    url.protocol === "https:" &&
    (url.hostname === "api.openai.com" || url.hostname === "chatgpt.com")
  );
}

/** The origin of the custom endpoint Codex sends model requests to, if it uses one. */
export function codexCustomEndpoint(config: unknown): string | undefined {
  const baseUrl = codexRouteBaseUrl(config);
  const url = baseUrl ? URL.parse(baseUrl) : null;
  return url && /^https?:$/.test(url.protocol) && !routesToNativeOpenai(config)
    ? url.origin
    : undefined;
}

// A stored login does not mean this provider's traffic spends that login's quota.
export const codexRoutesSpendNativeQuota = (
  account: CodexSchema.V2GetAccountResponse,
  config: unknown,
): boolean =>
  account.requiresOpenaiAuth && account.account?.type !== "apiKey" && routesToNativeOpenai(config);

const CODEX_APP_SERVER_PROBE_FORCE_KILL_AFTER = "2 seconds" as const;
const CODEX_CATALOG_REFRESH_TIMEOUT_MS = 3_000;
const CODEX_CONFIG_PROBE_TIMEOUT_MS = 3_000;
const CODEX_CATALOG_REFRESH_POLL = "100 millis" as const;
const CODEX_CLIENT_NAME = "codex_cli_rs";
const CODEX_CLIENT_TITLE = "Codex CLI";
// Handshake plus account/models/skills requests can exceed the shared 10s probe budget.
const CODEX_AUTH_PROBE_TIMEOUT_MS = 20_000;
const CODEX_DISCOVERY_MARGIN_MS = 250;
// `codex-cli 0.159.0`, `codex-cli 0.160.0-alpha.1` or the npm CLI's bare `0.1.4161006`.
// Keep a prerelease suffix so compatibility stays unknown for it, as it does for `initialize`.
const CODEX_CLI_VERSION_PATTERN = /(?:^|\s)v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)(?=\s|$)/u;

const CODEX_PRESENTATION = {
  displayName: "Codex",
  showInteractionModeToggle: true,
  reportsContextWindow: true,
} as const;

export const CODEX_NATIVE_SLASH_COMMANDS: ReadonlyArray<ServerProviderSlashCommand> = [
  COMPACT_SLASH_COMMAND,
  {
    name: "review",
    description: "Review local changes, a branch diff, a commit, or custom instructions",
    input: { hint: "[--base <branch> | --commit <sha> | <instructions>]" },
  },
  {
    name: "goal",
    description: "Set a goal Codex keeps working toward until it is done",
    input: { hint: "Objective, or pause, resume, clear" },
  },
  {
    name: "feedback",
    description: "Send this thread and Codex logs to OpenAI",
    input: { hint: "Describe the issue (optional)" },
  },
];

export interface CodexAppServerProviderSnapshot {
  readonly account: CodexSchema.V2GetAccountResponse;
  readonly endpoint?: string | undefined;
  readonly nativeUsage?: boolean;
  readonly rateLimits?: CodexRateLimitsProbe;
  readonly version: string | undefined;
  readonly models: ReadonlyArray<ServerProviderModel> | undefined;
  readonly serviceTier?: string | undefined;
  /** Undefined when `config/read` failed, so T3 cannot know Codex's default program. */
  readonly daybreakEnabled?: boolean | undefined;
  readonly cyberAccessProgramsUnavailable?: boolean | undefined;
  readonly skills: ReadonlyArray<ServerProviderSkill>;
}

const REASONING_EFFORT_LABELS: Readonly<Record<string, string>> = {
  none: "None",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra High",
  max: "Max",
  ultra: "Ultra",
  persistent: "Persistent",
};

const DEFAULT_SERVICE_TIER_ID = "default";

const CODEX_SPEED_TIER_LABELS = {
  fast: "Fast",
  ultrafast: "Ultra Fast",
} as const;

type ExposedCodexSpeedTierId = keyof typeof CODEX_SPEED_TIER_LABELS;

const CODEX_SPEED_TIER_ORDER: ReadonlyArray<ExposedCodexSpeedTierId> = ["fast", "ultrafast"];

const SERVICE_TIER_DESCRIPTIONS: Readonly<Record<string, string>> = {
  ultrafast: "Even faster, more expensive",
};

function normalizeExposedCodexSpeedTierId(
  id: string | null | undefined,
): ExposedCodexSpeedTierId | undefined {
  const normalized = id?.trim().toLowerCase();
  if (normalized === "fast" || normalized === "priority") return "fast";
  if (normalized === "ultrafast") return "ultrafast";
  return undefined;
}

/**
 * Custom Codex providers/gateways (e.g. `dragonapi/gpt-promax/gpt-6.2-astra`) and offline
 * caches often report empty `serviceTiers: []` & `additionalSpeedTiers: []` even though
 * flagship GPT models natively support `service_tier = fast` / `ultrafast`.
 */
function fallbackCodexSpeedTiersForModel(modelSlug: string): ReadonlyArray<{
  readonly id: ExposedCodexSpeedTierId;
  readonly name: string;
  readonly description: string;
}> {
  const family = codexModelFamily(modelSlug).trim().toLowerCase();
  if (/^gpt-(?:[6-9]|\d{2,})(?:\.\d+)?(?:-|$)/.test(family)) {
    return [
      { id: "fast", name: CODEX_SPEED_TIER_LABELS.fast, description: "" },
      {
        id: "ultrafast",
        name: CODEX_SPEED_TIER_LABELS.ultrafast,
        description: SERVICE_TIER_DESCRIPTIONS.ultrafast ?? "",
      },
    ];
  }
  if (
    /^gpt-5\.(?:[4-9]|\d{2,})(?:-|$)/.test(family) &&
    !/(?:^|-)mini(?:$|-)|(?:^|-)nano(?:$|-)/.test(family)
  ) {
    return [
      { id: "fast", name: CODEX_SPEED_TIER_LABELS.fast, description: "" },
      ...(family.includes("-sol")
        ? [
            {
              id: "ultrafast" as const,
              name: CODEX_SPEED_TIER_LABELS.ultrafast,
              description: SERVICE_TIER_DESCRIPTIONS.ultrafast ?? "",
            },
          ]
        : []),
    ];
  }
  return [];
}

const CYBER_ACCESS_PROGRAM_LABELS: Readonly<Record<string, string>> = {
  standard: "Standard",
  daybreakBlue: "Daybreak Blue",
  daybreakRed: "Daybreak Red",
};

function reasoningEffortLabel(reasoningEffort: string): string {
  const trimmed = reasoningEffort.trim();
  const known = REASONING_EFFORT_LABELS[trimmed.toLowerCase()];
  if (known) return known;
  return trimmed.length > 0 ? trimmed.charAt(0).toUpperCase() + trimmed.slice(1) : reasoningEffort;
}

function codexAccountAuthLabel(
  account: CodexSchema.V2GetAccountResponse["account"],
  usagePlanType: string | null | undefined,
) {
  if (!account) return undefined;
  if (account.type === "apiKey") return "OpenAI API Key";
  if (account.type === "amazonBedrock") return "Amazon Bedrock";
  if (account.type !== "chatgpt") return undefined;
  // account/read takes the plan from the cached login token; the usage read asks the backend.
  const usageLabel = usagePlanType === "unknown" ? undefined : codexPlanLabel(usagePlanType);
  return usageLabel ?? codexPlanLabel(account.planType);
}

export function codexPlanLabel(planType: string | null | undefined): string | undefined {
  switch (planType) {
    case "free":
      return "ChatGPT Free Subscription";
    case "go":
      return "ChatGPT Go Subscription";
    case "plus":
      return "ChatGPT Plus Subscription";
    case "pro":
      return "ChatGPT Pro 200 Subscription";
    case "prolite":
      return "ChatGPT Pro 100 Subscription";
    case "promax":
      return "ChatGPT Pro 500 Subscription";
    case "self_serve_business_prolite":
      return "ChatGPT Business Premium Subscription";
    case "team":
    case "self_serve_business_usage_based":
    case "business":
      return "ChatGPT Business Subscription";
    case "ent26":
    case "enterprise_cbp_automation":
    case "enterprise_cbp_usage_based":
    case "enterprise":
      return "ChatGPT Enterprise Subscription";
    case "edu":
    case "edu_plus":
    case "edu_pro":
      return "ChatGPT Edu Subscription";
    case "unknown":
      return "ChatGPT Subscription";
    default:
      return undefined;
  }
}

function codexAccountEmail(account: CodexSchema.V2GetAccountResponse["account"]) {
  if (!account || account.type !== "chatgpt") return undefined;
  return account.email;
}

export function codexDefaultReasoningEffortOverride(_model: string): "medium" | undefined {
  // Always honor the upstream model's declared defaultReasoningEffort instead of hardcoding overrides.
  return undefined;
}

export function mapCodexModelCapabilities(
  model: CodexSchema.V2ModelListResponse__Model,
): ModelCapabilities {
  const reasoningOptions = model.supportedReasoningEfforts.map(
    ({ reasoningEffort, description }) => {
      const trimmedDescription = description?.trim();
      const isDefault =
        typeof model.defaultReasoningEffort === "string" &&
        model.defaultReasoningEffort.length > 0 &&
        reasoningEffort === model.defaultReasoningEffort;
      return {
        id: reasoningEffort,
        label: reasoningEffortLabel(reasoningEffort),
        ...(trimmedDescription ? { description: trimmedDescription } : {}),
        ...(isDefault ? { isDefault: true as const } : {}),
      };
    },
  );
  const defaultReasoning = reasoningOptions.find((option) => option.isDefault)?.id;
  const hasExplicitCatalogTiers =
    (model.serviceTiers !== undefined && model.serviceTiers.length > 0) ||
    (model.additionalSpeedTiers !== undefined && model.additionalSpeedTiers.length > 0);
  const rawServiceTiers =
    model.serviceTiers && model.serviceTiers.length > 0
      ? model.serviceTiers
      : (model.additionalSpeedTiers ?? []).map((id) => ({
          id,
          name: id,
          description: "",
        }));
  // Surface ONLY the 2 mutually exclusive English Title-Case speed tiers: Fast (fast, mapping legacy priority)
  // and Ultra Fast (ultrafast). Hide Flex / duplicate Priority; fall back for flagship GPT models when empty.
  const normalizedTierMap = new Map<
    ExposedCodexSpeedTierId,
    { readonly id: ExposedCodexSpeedTierId; readonly label: string; readonly description: string }
  >();
  for (const tier of hasExplicitCatalogTiers
    ? rawServiceTiers
    : fallbackCodexSpeedTiersForModel(model.model)) {
    const canonicalId = normalizeExposedCodexSpeedTierId(tier.id);
    if (!canonicalId) continue;
    const description = SERVICE_TIER_DESCRIPTIONS[canonicalId] ?? tier.description;
    const existing = normalizedTierMap.get(canonicalId);
    if (!existing || (!existing.description && description)) {
      normalizedTierMap.set(canonicalId, {
        id: canonicalId,
        label: CODEX_SPEED_TIER_LABELS[canonicalId],
        description,
      });
    }
  }
  const serviceTiers = CODEX_SPEED_TIER_ORDER.flatMap((id) => {
    const entry = normalizedTierMap.get(id);
    return entry ? [entry] : [];
  });
  const normalizedCatalogDefault = normalizeExposedCodexSpeedTierId(model.defaultServiceTier);
  const defaultServiceTier =
    normalizedCatalogDefault !== undefined && normalizedTierMap.has(normalizedCatalogDefault)
      ? normalizedCatalogDefault
      : DEFAULT_SERVICE_TIER_ID;
  const optionDescriptors: ProviderOptionDescriptor[] = [];

  if (reasoningOptions.length > 0) {
    optionDescriptors.push({
      id: "reasoningEffort",
      label: "Reasoning",
      type: "select",
      options: reasoningOptions,
      ...(defaultReasoning ? { currentValue: defaultReasoning } : {}),
    });
  }
  if (serviceTiers.length > 0) {
    optionDescriptors.push({
      id: "serviceTier",
      label: "Service Tier",
      type: "select",
      options: [
        {
          id: DEFAULT_SERVICE_TIER_ID,
          label: "Standard",
          ...(defaultServiceTier === DEFAULT_SERVICE_TIER_ID ? { isDefault: true } : {}),
        },
        ...serviceTiers.map((tier) => ({
          id: tier.id,
          label: tier.label,
          ...(tier.description ? { description: tier.description } : {}),
          ...(defaultServiceTier === tier.id ? { isDefault: true } : {}),
        })),
      ],
      currentValue: defaultServiceTier,
    });
  }
  const cyberAccessPrograms = model.availableAccessPrograms?.cyber ?? [];
  if (cyberAccessPrograms.length > 0) {
    const hasStandard = cyberAccessPrograms.includes("standard");
    const defaultProgram = hasStandard ? "standard" : cyberAccessPrograms[0];
    optionDescriptors.push({
      id: "cyberAccessProgram",
      label: "Cyber Access",
      type: "select",
      // Standard stays selectable as an opt-out; Codex rejects it visibly when the login cannot use it.
      options: (hasStandard ? cyberAccessPrograms : ["standard", ...cyberAccessPrograms]).map(
        (program) => ({
          id: program,
          label: CYBER_ACCESS_PROGRAM_LABELS[program] ?? program,
          ...(program === defaultProgram ? { isDefault: true } : {}),
        }),
      ),
      ...(defaultProgram === undefined ? {} : { currentValue: defaultProgram }),
    });
  }

  return createModelCapabilities({
    optionDescriptors,
  });
}

function parseCodexModelListResponse(
  response: CodexSchema.V2ModelListResponse,
): ReadonlyArray<ServerProviderModel> {
  return response.data.map((model) => ({
    slug: model.model,
    name: formatCodexModelName(model.displayName),
    isCustom: false,
    ...(model.isDefault ? { isDefault: true } : {}),
    capabilities: mapCodexModelCapabilities(model),
  }));
}

export function applyPreferredCodexDefaultModel(
  models: ReadonlyArray<ServerProviderModel>,
): ReadonlyArray<ServerProviderModel> {
  const preferredSlug = PREFERRED_DEFAULT_CODEX_MODELS.flatMap((slug) =>
    models.filter((model) => !model.isCustom && codexModelFamily(model.slug) === slug),
  )[0]?.slug;
  if (!preferredSlug) {
    return models;
  }
  return models.map((model) => {
    if (model.slug === preferredSlug) {
      return model.isDefault ? model : { ...model, isDefault: true };
    }
    if (!model.isDefault) {
      return model;
    }
    const { isDefault: _isDefault, ...rest } = model;
    return rest;
  });
}

function mapCodexOptionDescriptors(
  models: ReadonlyArray<ServerProviderModel>,
  update: (
    descriptors: ReadonlyArray<ProviderOptionDescriptor>,
    model: ServerProviderModel,
  ) => ReadonlyArray<ProviderOptionDescriptor>,
): ReadonlyArray<ServerProviderModel> {
  return models.map((model) => {
    if (!model.capabilities?.optionDescriptors) return model;
    return {
      ...model,
      capabilities: {
        ...model.capabilities,
        optionDescriptors: update(model.capabilities.optionDescriptors, model),
      },
    };
  });
}

function withConfiguredSelectDefault(
  models: ReadonlyArray<ServerProviderModel>,
  descriptorId: string,
  pick: (options: ReadonlyArray<{ readonly id: string }>) => string | undefined,
): ReadonlyArray<ServerProviderModel> {
  return mapCodexOptionDescriptors(models, (descriptors) =>
    descriptors.map((descriptor) => {
      if (descriptor.id !== descriptorId || descriptor.type !== "select") return descriptor;
      const value = pick(descriptor.options);
      if (!value) return descriptor;
      return {
        ...descriptor,
        currentValue: value,
        options: descriptor.options.map(({ isDefault: _isDefault, ...option }) =>
          option.id === value ? { ...option, isDefault: true } : option,
        ),
      };
    }),
  );
}

function applyConfiguredCodexServiceTier(
  models: ReadonlyArray<ServerProviderModel>,
  serviceTier: string | undefined,
): ReadonlyArray<ServerProviderModel> {
  const normalized = normalizeExposedCodexSpeedTierId(serviceTier);
  if (!normalized) return models;
  return withConfiguredSelectDefault(
    models,
    "serviceTier",
    (options) => options.find((option) => option.id === normalized)?.id,
  );
}

/** Mirrors Codex: `daybreak = true` prefers a Daybreak program, Blue before Red. */
function applyConfiguredCodexCyberAccess(
  models: ReadonlyArray<ServerProviderModel>,
  snapshot: Pick<
    CodexAppServerProviderSnapshot,
    "daybreakEnabled" | "cyberAccessProgramsUnavailable"
  >,
): ReadonlyArray<ServerProviderModel> {
  // Without a descriptor no turn sends a program; without a default only an explicit choice goes.
  const offered = mapCodexOptionDescriptors(models, (descriptors, model) =>
    descriptors.flatMap((descriptor): ReadonlyArray<ProviderOptionDescriptor> => {
      if (descriptor.id !== "cyberAccessProgram" || descriptor.type !== "select") {
        return [descriptor];
      }
      if (model.isCustom || snapshot.cyberAccessProgramsUnavailable === true) return [];
      if (snapshot.daybreakEnabled !== undefined) return [descriptor];
      const { currentValue: _currentValue, ...withoutDefault } = descriptor;
      return [
        {
          ...withoutDefault,
          options: descriptor.options.map(({ isDefault: _isDefault, ...option }) => option),
        },
      ];
    }),
  );
  if (snapshot.daybreakEnabled !== true) return offered;
  return withConfiguredSelectDefault(offered, "cyberAccessProgram", (options) =>
    ["daybreakBlue", "daybreakRed"].find((program) =>
      options.some((option) => option.id === program),
    ),
  );
}

/**
 * Custom Codex models keep ONLY the capabilities explicitly configured by the user (or discovered
 * natively) — never borrowing a built-in model's reasoning options when none were declared.
 */
function appendCustomCodexModels(
  models: ReadonlyArray<ServerProviderModel>,
  customModels: ReadonlyArray<CustomModelSetting>,
): ReadonlyArray<ServerProviderModel> {
  return providerModelsFromSettings(models, customModels, null);
}

function parseCodexSkillsListResponse(
  response: CodexSchema.V2SkillsListResponse,
  cwd: string,
): ReadonlyArray<ServerProviderSkill> {
  const matchingEntry = response.data.find((entry) => entry.cwd === cwd);
  const skills = matchingEntry
    ? matchingEntry.skills
    : response.data.flatMap((entry) => entry.skills);

  return skills.map((skill) => {
    const shortDescription =
      skill.shortDescription ?? skill.interface?.shortDescription ?? undefined;

    const parsedSkill: Types.Mutable<ServerProviderSkill> = {
      name: skill.name,
      path: skill.path,
      enabled: skill.enabled,
    };

    if (skill.description) {
      parsedSkill.description = skill.description;
    }
    if (skill.scope) {
      parsedSkill.scope = skill.scope;
    }
    if (skill.interface?.displayName) {
      parsedSkill.displayName = skill.interface.displayName;
    }
    if (shortDescription) {
      parsedSkill.shortDescription = shortDescription;
    }

    return parsedSkill;
  });
}

const requestAllCodexModels = Effect.fn("requestAllCodexModels")(function* (
  client: CodexClient.CodexAppServerClient["Service"],
) {
  const models: ServerProviderModel[] = [];
  let cursor: string | null | undefined = undefined;

  do {
    const response: CodexSchema.V2ModelListResponse = yield* client.request(
      "model/list",
      cursor ? { cursor } : {},
    );
    models.push(...parseCodexModelListResponse(response));
    cursor = response.nextCursor;
  } while (cursor);

  return models;
});

const decodeCodexModelsCacheStamp = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ fetched_at: Schema.String })),
);

const readCodexModelsCacheFetchedAt = Effect.fn("readCodexModelsCacheFetchedAt")(function* (
  codexHome: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const text = yield* fileSystem
    .readFileString(path.join(codexHome, "models_cache.json"))
    .pipe(Effect.option);
  return Option.flatMap(text, decodeCodexModelsCacheStamp).pipe(
    Option.flatMap((stamp) => DateTime.make(stamp.fetched_at)),
    Option.match({ onNone: () => Number.NaN, onSome: DateTime.toEpochMillis }),
  );
});

const withCodexDiscoveryDeadline = Effect.fnUntraced(function* <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  deadlineMs: number,
  timeoutMs = Infinity,
) {
  const remainingMs = Math.min(timeoutMs, deadlineMs - DateTime.toEpochMillis(yield* DateTime.now));
  if (remainingMs <= 0) return undefined;
  return yield* effect.pipe(
    Effect.timeoutOption(Duration.millis(remainingMs)),
    Effect.map(Option.getOrUndefined),
  );
});

/**
 * Every Codex client on the machine shares that file, and the backend tailors
 * the catalog to each client's originator: the plain CLI does not get Sol
 * Ultrafast. App-server refreshes the catalog online at startup, so wait until
 * a write newer than this process's spawn lands, then list again.
 */
const requestCodexChatGptModels = Effect.fn("requestCodexChatGptModels")(function* (input: {
  readonly client: CodexClient.CodexAppServerClient["Service"];
  readonly codexHome: string;
  readonly spawnedAtMs: number;
  readonly deadlineMs: number;
}) {
  const models = yield* withCodexDiscoveryDeadline(
    requestAllCodexModels(input.client),
    input.deadlineMs,
  );
  if (models === undefined) return undefined;
  const refreshed = yield* withCodexDiscoveryDeadline(
    readCodexModelsCacheFetchedAt(input.codexHome).pipe(
      Effect.repeat({
        schedule: Schedule.spaced(CODEX_CATALOG_REFRESH_POLL),
        until: (fetchedAtMs) => fetchedAtMs >= input.spawnedAtMs,
      }),
    ),
    input.deadlineMs,
    CODEX_CATALOG_REFRESH_TIMEOUT_MS,
  );
  if (refreshed === undefined) {
    yield* Effect.logWarning(
      "Codex did not refresh its model catalog in time; using the cached catalog.",
    );
    return models;
  }
  return (
    (yield* withCodexDiscoveryDeadline(requestAllCodexModels(input.client), input.deadlineMs)) ??
    models
  );
});

/**
 * Preserve caller env without forcing `CODEX_INTERNAL_ORIGINATOR_OVERRIDE`, so `codex app-server`
 * and `codex exec` keep Codex CLI's native default originator unless the user explicitly overrides it.
 * Also explicitly clear ELECTRON_RUN_AS_NODE so Codex (and any tool/browser it launches) never inherits
 * Electron's Node-only runtime flag from the embedded desktop server process.
 */
export const codexAppServerEnvironment = (
  environment: NodeJS.ProcessEnv | undefined,
): NodeJS.ProcessEnv => {
  const next: NodeJS.ProcessEnv = {
    ...environment,
  };
  next.ELECTRON_RUN_AS_NODE = undefined;
  next.PRISMUX_DAEMON_TOKEN = undefined;
  return next;
};

export function buildCodexInitializeParams(): CodexSchema.V1InitializeParams {
  return {
    clientInfo: {
      name: CODEX_CLIENT_NAME,
      title: CODEX_CLIENT_TITLE,
      version: packageJson.version,
    },
    capabilities: {
      experimentalApi: true,
    },
  };
}

const codexProcessEnvironment = Effect.fn("codexProcessEnvironment")(function* (input: {
  readonly homePath?: string | undefined;
  readonly environment?: NodeJS.ProcessEnv | undefined;
}) {
  // Expand CODEX_HOME explicitly: spawn passes a literal ~ that Codex rejects.
  const resolvedHomePath = input.homePath
    ? expandHomePath(input.homePath, yield* HostProcess.HomeDirectory)
    : undefined;
  return {
    ...codexAppServerEnvironment(input.environment),
    ...(resolvedHomePath ? { CODEX_HOME: resolvedHomePath } : {}),
  };
});

export const withCodexAppServerClient = Effect.fn("withCodexAppServerClient")(function* (input: {
  readonly binaryPath: string;
  readonly homePath?: string | undefined;
  readonly launchArgs?: string | undefined;
  readonly cwd: string;
  readonly environment?: NodeJS.ProcessEnv | undefined;
}) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const environment = yield* codexProcessEnvironment(input);
  const spawnCommand = yield* resolveSpawnCommand(
    input.binaryPath,
    codexAppServerArgs(input.launchArgs),
    { env: environment, extendEnv: true, bypassNpmShim: true },
  );
  const child = yield* spawner
    .spawn(
      ChildProcess.make(spawnCommand.command, spawnCommand.args, {
        cwd: input.cwd,
        env: environment,
        extendEnv: true,
        forceKillAfter: CODEX_APP_SERVER_PROBE_FORCE_KILL_AFTER,
        shell: spawnCommand.shell,
      }),
    )
    .pipe(
      Effect.mapError(
        (cause) =>
          new CodexErrors.CodexAppServerSpawnError({
            command: `${input.binaryPath} app-server`,
            cause,
          }),
      ),
    );
  const clientContext = yield* Layer.build(CodexClient.layerChildProcess(child));
  const client = yield* Effect.service(CodexClient.CodexAppServerClient).pipe(
    Effect.provide(clientContext),
  );
  const initialize = yield* client.request("initialize", buildCodexInitializeParams());
  yield* client.notify("initialized", undefined);
  return { client, initialize, pid: child.pid };
});

// Codex runs git (ssh for ssh URLs) for plugin marketplaces at launch and exits without waiting
// for it, so stopping a short probe mid-fetch strands ssh in an SSH-agent request.
const CODEX_STARTUP_WORK_GRACE = Duration.minutes(1);

const codexProcessGroupIsBusy = Effect.fn("codexProcessGroupIsBusy")(
  function* (pid: number) {
    if ((yield* HostProcess.Platform) === "win32") return false;
    const { stdout } = yield* spawnAndCollect(
      "pgrep",
      ChildProcess.make("pgrep", ["-g", `${pid}`]),
    );
    return stdout.split("\n").some((line) => line.trim() !== "" && Number(line) !== pid);
  },
  Effect.orElseSucceed(() => false),
);

const stopCodexAfterStartupWork = (pid: number, processScope: Scope.Closeable) =>
  codexProcessGroupIsBusy(pid).pipe(
    Effect.repeat({ schedule: Schedule.spaced("500 millis"), while: (busy) => busy }),
    Effect.timeoutOption(CODEX_STARTUP_WORK_GRACE),
    Effect.ensuring(Scope.close(processScope, Exit.void)),
  );

// Usage is an enrichment: a failure or a slow answer degrades to "no usage this
// probe" rather than costing the account and models.
const readCodexRateLimits = (
  client: CodexClient.CodexAppServerClient["Service"],
  deadlineMs: number,
) =>
  withCodexDiscoveryDeadline(client.request("account/rateLimits/read", null), deadlineMs).pipe(
    Effect.map((response): CodexRateLimitsProbe =>
      response
        ? {
            snapshot: response.rateLimits,
            rateLimitsByLimitId: response.rateLimitsByLimitId,
            resetCredits: response.rateLimitResetCredits,
            accountId: response.accountId,
          }
        : { failure: "Codex did not answer the usage request." },
    ),
    Effect.catch((error) =>
      Effect.logDebug("Codex rate-limit read failed.", { cause: error }).pipe(
        Effect.as<CodexRateLimitsProbe>({ failure: codexRateLimitsFailureMessage(error) }),
      ),
    ),
  );

const probeCodexAppServerProvider = Effect.fn("probeCodexAppServerProvider")(function* (input: {
  readonly probeTimeoutMs: number;
  readonly binaryPath: string;
  readonly homePath?: string;
  readonly launchArgs?: string;
  readonly cwd: string;
  readonly environment?: NodeJS.ProcessEnv;
  readonly skipNativeUsage?: boolean;
}) {
  const spawnedAtMs = DateTime.toEpochMillis(yield* DateTime.now);
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const processScope = yield* Scope.make();
  let pid: number | undefined;
  // Returning the snapshot must not wait for Codex's own startup work.
  yield* Effect.addFinalizer(() =>
    pid === undefined
      ? Scope.close(processScope, Exit.void)
      : stopCodexAfterStartupWork(pid, processScope).pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.forkDetach,
          Effect.asVoid,
        ),
  );
  const opened = yield* withCodexAppServerClient(input).pipe(Scope.provide(processScope));
  pid = opened.pid;
  const { client, initialize } = opened;

  const versionMatch = initialize.userAgent.match(/\/([^\s]+)/);
  const version = versionMatch ? versionMatch[1] : undefined;

  const accountResponse = yield* client.request("account/read", {});
  if (!accountResponse.account && accountResponse.requiresOpenaiAuth) {
    return {
      account: accountResponse,
      version,
      models: [],
      skills: [],
    } satisfies CodexAppServerProviderSnapshot;
  }

  // Optional discovery must finish before the outer timeout can discard the account result.
  const deadlineMs = spawnedAtMs + input.probeTimeoutMs - CODEX_DISCOVERY_MARGIN_MS;
  const [skillsResponse, models, { config, nativeUsage, rateLimits }] = yield* Effect.all(
    [
      withCodexDiscoveryDeadline(client.request("skills/list", { cwds: [input.cwd] }), deadlineMs),
      accountResponse.account?.type === "chatgpt"
        ? requestCodexChatGptModels({
            client,
            codexHome: initialize.codexHome,
            spawnedAtMs,
            deadlineMs,
          })
        : withCodexDiscoveryDeadline(requestAllCodexModels(client), deadlineMs),
      // The shared catalog must exclude config from the server's launch project.
      withCodexDiscoveryDeadline(
        client.request("config/read", { includeLayers: false }),
        deadlineMs,
        CODEX_CONFIG_PROBE_TIMEOUT_MS,
      ).pipe(
        Effect.catch(() => Effect.logDebug("Codex config read failed.").pipe(Effect.as(undefined))),
        Effect.flatMap((config) => {
          // Only a confirmed native route may probe or publish the login's quota.
          const nativeUsage =
            !input.skipNativeUsage &&
            config !== undefined &&
            codexRoutesSpendNativeQuota(accountResponse, config.config);
          const readUsage: Effect.Effect<CodexRateLimitsProbe | undefined> = nativeUsage
            ? readCodexRateLimits(client, deadlineMs)
            : Effect.undefined;
          return readUsage.pipe(
            Effect.map((rateLimits) => ({
              config: config?.config,
              nativeUsage,
              rateLimits,
            })),
          );
        }),
      ),
    ],
    { concurrency: "unbounded" },
  );

  const cyberAccess = Option.getOrUndefined(decodeCodexCyberAccessConfig(config));
  return {
    account: accountResponse,
    endpoint: config ? codexCustomEndpoint(config) : undefined,
    nativeUsage,
    ...(rateLimits ? { rateLimits } : {}),
    version,
    models,
    serviceTier: config?.service_tier ?? undefined,
    daybreakEnabled: config === undefined ? undefined : cyberAccess?.daybreak === true,
    // An unread config cannot rule out an API key with the programs turned off.
    cyberAccessProgramsUnavailable:
      accountResponse.account?.type === "apiKey" &&
      (config === undefined || cyberAccess?.features?.api_key_cyber_access_programs === false),
    skills: skillsResponse ? parseCodexSkillsListResponse(skillsResponse, input.cwd) : [],
  } satisfies CodexAppServerProviderSnapshot;
});

// Old CLIs can exit before initialize reports the version needed for compatibility advice.
const probeCodexCliVersion = Effect.fn("probeCodexCliVersion")(
  function* (input: {
    readonly binaryPath: string;
    readonly homePath?: string | undefined;
    readonly cwd: string;
    readonly environment?: NodeJS.ProcessEnv | undefined;
  }) {
    const environment = yield* codexProcessEnvironment(input);
    const spawnCommand = yield* resolveSpawnCommand(input.binaryPath, ["--version"], {
      env: environment,
      extendEnv: true,
      bypassNpmShim: true,
    });
    const result = yield* spawnAndCollect(
      input.binaryPath,
      ChildProcess.make(spawnCommand.command, spawnCommand.args, {
        cwd: input.cwd,
        env: environment,
        extendEnv: true,
        forceKillAfter: CODEX_APP_SERVER_PROBE_FORCE_KILL_AFTER,
        shell: spawnCommand.shell,
      }),
    );
    if (result.code !== 0) return null;
    return CODEX_CLI_VERSION_PATTERN.exec(result.stdout)?.[1] ?? null;
  },
  (effect, input) =>
    effect.pipe(
      Effect.timeoutOption(
        resolveProviderProbeTimeoutMs("codex", DEFAULT_TIMEOUT_MS, input.environment),
      ),
    ),
  Effect.map(Option.getOrNull),
  Effect.catch((cause) =>
    Effect.logDebug("Codex --version fallback failed.", { cause }).pipe(Effect.as(null)),
  ),
);

export const probeCodexSkillsForCwd = Effect.fn("probeCodexSkillsForCwd")(function* (input: {
  readonly binaryPath: string;
  readonly homePath?: string;
  readonly launchArgs?: string;
  readonly cwd: string;
  readonly environment?: NodeJS.ProcessEnv;
}) {
  const { client } = yield* withCodexAppServerClient({
    ...input,
    environment: providerProbeEnvironment(input.environment ?? process.env),
  });
  const skillsResponse = yield* client.request("skills/list", { cwds: [input.cwd] });
  return parseCodexSkillsListResponse(skillsResponse, input.cwd);
});

// Long enough for a burst of workspace switches; short because the helper holds the user's
// binary open, and Windows refuses to overwrite or delete a running executable.
const CODEX_SKILLS_HELPER_IDLE_TTL = "30 seconds";

function isSameDirectoryPath(
  pathService: Path.Path,
  platform: NodeJS.Platform,
  left: string,
  right: string,
): boolean {
  const resolvedLeft = pathService.resolve(left);
  const resolvedRight = pathService.resolve(right);
  return platform === "win32"
    ? resolvedLeft.toLowerCase() === resolvedRight.toLowerCase()
    : resolvedLeft === resolvedRight;
}

function ensureDirectorySync(dir: string): void {
  try {
    NodeFS.mkdirSync(dir, { recursive: true });
  } catch {
    // Ignore filesystem permission/mock errors; spawn will report any real cwd error.
  }
}

const resolveIsolatedCodexProbeCwd = Effect.fn("resolveIsolatedCodexProbeCwd")(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const pathService = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const homeDirectory = yield* HostProcess.HomeDirectory;
  const providerHost = yield* Effect.serviceOption(ProviderHost.ProviderHost);
  const serverConfig = yield* Effect.serviceOption(ServerConfig.ServerConfig);
  const cacheDir = Option.isSome(providerHost)
    ? providerHost.value.paths.providerStatusCacheDir
    : Option.isSome(serverConfig)
      ? serverConfig.value.providerStatusCacheDir
      : undefined;
  if (cacheDir !== undefined) {
    const probeCwd = pathService.join(cacheDir, "probes", "codex");
    ensureDirectorySync(probeCwd);
    return probeCwd;
  }
  const currentCwd = process.cwd();
  if (!isSameDirectoryPath(pathService, platform, currentCwd, homeDirectory)) {
    return currentCwd;
  }
  return yield* fileSystem
    .makeTempDirectoryScoped({ prefix: "prismux-codex-probe-" })
    .pipe(Effect.orElseSucceed(() => currentCwd));
});

/** Reuses one app-server per launch identity; each read passes its cwd and rescans from disk. */
export const makeCodexSkillsProbe = Effect.fn("makeCodexSkillsProbe")(function* () {
  const fileSystemOption = yield* Effect.serviceOption(FileSystem.FileSystem);
  const pathOption = yield* Effect.serviceOption(Path.Path);
  const providerHostOption = yield* Effect.serviceOption(ProviderHost.ProviderHost);
  const serverConfigOption = yield* Effect.serviceOption(ServerConfig.ServerConfig);
  const platform = yield* HostProcess.Platform;
  const homeDirectory = yield* HostProcess.HomeDirectory;
  const resolveSkillsHelperCwd = Effect.gen(function* () {
    const cacheDir = Option.isSome(providerHostOption)
      ? providerHostOption.value.paths.providerStatusCacheDir
      : Option.isSome(serverConfigOption)
        ? serverConfigOption.value.providerStatusCacheDir
        : undefined;
    if (cacheDir !== undefined && Option.isSome(pathOption)) {
      const probeCwd = pathOption.value.join(cacheDir, "probes", "codex");
      ensureDirectorySync(probeCwd);
      return probeCwd;
    }
    const currentCwd = process.cwd();
    if (
      Option.isSome(pathOption) &&
      Option.isSome(fileSystemOption) &&
      isSameDirectoryPath(pathOption.value, platform, currentCwd, homeDirectory)
    ) {
      return yield* fileSystemOption.value
        .makeTempDirectoryScoped({ prefix: "prismux-codex-skills-probe-" })
        .pipe(Effect.orElseSucceed(() => currentCwd));
    }
    return currentCwd;
  });
  const helpers = yield* RcMap.make({
    lookup: (launch: {
      readonly binaryPath: string;
      readonly homePath?: string;
      readonly launchArgs?: string;
      readonly environment: NodeJS.ProcessEnv;
    }) =>
      resolveSkillsHelperCwd.pipe(
        Effect.flatMap((cwd) => withCodexAppServerClient({ ...launch, cwd })),
        Effect.map(({ client }) => client),
      ),
    idleTimeToLive: CODEX_SKILLS_HELPER_IDLE_TTL,
  });
  return Effect.fn("CodexSkillsProbe.probe")(function* (input: {
    readonly binaryPath: string;
    readonly homePath?: string;
    readonly launchArgs?: string;
    readonly cwd: string;
    readonly environment?: NodeJS.ProcessEnv;
  }) {
    const { cwd, ...rest } = input;
    const launch = {
      ...rest,
      environment: providerProbeEnvironment(rest.environment ?? process.env),
    };
    // Retire helpers for a previous binary, home, credentials, or launch options.
    const stale = Array.from(yield* RcMap.keys(helpers)).filter(
      (key) => !Equal.equals(key, launch),
    );
    yield* Effect.forEach(stale, (key) => RcMap.invalidate(helpers, key), { discard: true });
    const skillsResponse = yield* RcMap.get(helpers, launch).pipe(
      Effect.flatMap((client) => client.request("skills/list", { cwds: [cwd], forceReload: true })),
      Effect.scoped,
      // RcMap keeps a failed spawn, and a dead helper keeps failing; drop it so the retry respawns.
      Effect.onError(() => RcMap.invalidate(helpers, launch)),
      Effect.retry({ times: 1 }),
    );
    const rpcSkills = parseCodexSkillsListResponse(skillsResponse, cwd);
    const diskSkills = input.homePath
      ? discoverProviderDiskSkillsSync({
          home: input.homePath,
          homeSubdirs: [
            { segments: ["skills"], scope: "user" },
            { segments: ["skills", ".system"], scope: "system" },
          ],
          projectSubdirs: [
            [".codex", "skills"],
            [".agents", "skills"],
          ],
          cwd,
        })
      : discoverProviderDiskSkillsSync({
          homeSubdirs: [
            { segments: [".codex", "skills"], scope: "user" },
            { segments: [".codex", "skills", ".system"], scope: "system" },
          ],
          projectSubdirs: [
            [".codex", "skills"],
            [".agents", "skills"],
          ],
          cwd,
        });
    return mergeDiscoveredSkills(rpcSkills, diskSkills);
  });
});

const emptyCodexModelsFromSettings = (codexSettings: CodexSettings): ServerProvider["models"] =>
  appendCustomCodexModels([], codexSettings.customModels);

const makePendingCodexProvider = Effect.fn("CodexProvider.makePendingCodexProvider")(function* (
  codexSettings: CodexSettings,
): Effect.fn.Return<ServerProviderDraft> {
  const checkedAt = yield* Effect.map(DateTime.now, DateTime.formatIso);
  const models = emptyCodexModelsFromSettings(codexSettings);

  if (!codexSettings.enabled) {
    return buildServerProvider({
      presentation: CODEX_PRESENTATION,
      enabled: false,
      checkedAt,
      models,
      skills: [],
      probe: {
        installed: false,
        version: null,
        status: "warning",
        auth: { status: "unknown" },
        message: "Codex is disabled in Prismux settings.",
      },
    });
  }

  return buildServerProvider({
    presentation: CODEX_PRESENTATION,
    enabled: true,
    checkedAt,
    models,
    skills: [],
    probe: {
      installed: false,
      version: null,
      status: "warning",
      auth: { status: "unknown" },
      message: "Codex provider status has not been checked in this session yet.",
    },
  });
});

const quotePath = Schema.encodeSync(Schema.fromJsonString(Schema.String));

function accountProbeStatus(
  { account, endpoint, rateLimits }: CodexAppServerProviderSnapshot,
  codexHome: string | undefined,
): {
  readonly status: Exclude<ServerProviderState, "disabled">;
  readonly auth: ServerProvider["auth"];
  readonly message?: string;
} {
  const usagePlanType =
    rateLimits && "snapshot" in rateLimits ? rateLimits.snapshot.planType : undefined;
  const authLabel = codexAccountAuthLabel(account.account, usagePlanType);
  const authEmail = codexAccountEmail(account.account);
  const workspaceId =
    rateLimits && "accountId" in rateLimits ? rateLimits.accountId?.trim() : undefined;
  const subscriptionType =
    !endpoint && account.account?.type === "chatgpt"
      ? usagePlanType && usagePlanType !== "unknown"
        ? usagePlanType
        : account.account.planType && account.account.planType !== "unknown"
          ? account.account.planType
          : undefined
      : undefined;
  const auth = {
    status: account.account ? ("authenticated" as const) : ("unknown" as const),
    ...(account.account?.type ? { type: account.account?.type } : {}),
    ...(authLabel ? { label: authLabel } : {}),
    ...(authEmail ? { email: authEmail } : {}),
    ...(workspaceId ? { workspaceId } : {}),
    ...(subscriptionType ? { subscriptionType } : {}),
    requiresOpenaiAuth: account.requiresOpenaiAuth,
  } satisfies ServerProvider["auth"];

  if (account.account) {
    return { status: "ready", auth };
  }

  if (account.requiresOpenaiAuth) {
    return {
      status: "error",
      auth: { status: "unauthenticated", requiresOpenaiAuth: true },
      message: codexHome
        ? `Codex CLI is not authenticated. Run \`codex login\` with CODEX_HOME set to ${quotePath(codexHome)} and try again.`
        : "Codex CLI is not authenticated. Run `codex login` and try again.",
    };
  }

  return { status: "ready", auth };
}

export const checkCodexProviderStatus = Effect.fn("checkCodexProviderStatus")(function* (
  codexSettings: CodexSettings,
  probe: (input: {
    readonly probeTimeoutMs: number;
    readonly binaryPath: string;
    readonly homePath?: string;
    readonly launchArgs?: string;
    readonly cwd: string;
    readonly environment?: NodeJS.ProcessEnv;
    readonly skipNativeUsage?: boolean;
  }) => Effect.Effect<
    CodexAppServerProviderSnapshot,
    CodexErrors.CodexAppServerError,
    ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem | Path.Path | Scope.Scope
  > = probeCodexAppServerProvider,
  environment?: NodeJS.ProcessEnv,
  managedAuth?: ServerProvider["auth"],
): Effect.fn.Return<
  ServerProviderDraft,
  ServerSettingsError,
  ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem | Path.Path
> {
  const resolvedEnvironment = providerProbeEnvironment(environment ?? process.env);
  const checkedAt = DateTime.formatIso(yield* DateTime.now);
  const emptyModels = emptyCodexModelsFromSettings(codexSettings);

  if (!codexSettings.enabled) {
    return buildServerProvider({
      presentation: CODEX_PRESENTATION,
      enabled: false,
      checkedAt,
      models: emptyModels,
      skills: [],
      probe: {
        installed: false,
        version: null,
        status: "warning",
        auth: { status: "unknown" },
        message: "Codex is disabled in Prismux settings.",
      },
    });
  }

  const probeTimeoutMs = resolveProviderProbeTimeoutMs(
    "codex",
    CODEX_AUTH_PROBE_TIMEOUT_MS,
    resolvedEnvironment,
  );
  const { probeResult, versionOnFailure } = yield* Effect.scoped(
    Effect.gen(function* () {
      const probeCwd = yield* resolveIsolatedCodexProbeCwd();
      const probeResult = yield* probe({
        probeTimeoutMs,
        binaryPath: codexSettings.binaryPath,
        homePath: codexSettings.homePath,
        launchArgs: resolveCodexLaunchArgs(codexSettings.launchArgs, resolvedEnvironment),
        cwd: probeCwd,
        environment: resolvedEnvironment,
        ...(managedAuth ? { skipNativeUsage: true } : {}),
      }).pipe(
        // Process teardown can outlast the work budget without discarding a completed snapshot.
        Effect.timeoutOption(Duration.millis(probeTimeoutMs)),
        Effect.scoped,
        Effect.result,
      );
      const versionOnFailure =
        Result.isFailure(probeResult) && !isCodexAppServerSpawnError(probeResult.failure)
          ? yield* probeCodexCliVersion({
              binaryPath: codexSettings.binaryPath,
              homePath: codexSettings.homePath,
              cwd: probeCwd,
              environment: resolvedEnvironment,
            })
          : null;
      return { probeResult, versionOnFailure };
    }),
  );

  if (Result.isFailure(probeResult)) {
    const error = probeResult.failure;
    const installed = !isCodexAppServerSpawnError(error);
    const version = versionOnFailure;
    return buildServerProvider({
      presentation: CODEX_PRESENTATION,
      enabled: codexSettings.enabled,
      checkedAt,
      models: emptyModels,
      skills: [],
      probe: {
        installed,
        version,
        status: "error",
        auth: { status: "unknown" },
        message: installed
          ? `Codex app-server provider probe failed: ${error.message}.`
          : `Could not start Codex CLI (\`${codexSettings.binaryPath}\`). Check Settings → Providers → Codex → Binary path on the server.` +
            (codexSettings.binaryPath === "codex"
              ? " Installing ChatGPT or Codex desktop may not add codex to PATH."
              : " Make sure the configured executable exists and can be run."),
      },
    });
  }

  if (Option.isNone(probeResult.success)) {
    return buildServerProvider({
      presentation: CODEX_PRESENTATION,
      enabled: codexSettings.enabled,
      checkedAt,
      models: emptyModels,
      skills: [],
      probe: {
        installed: true,
        version: null,
        status: "error",
        auth: { status: "unknown" },
        message: "Timed out while checking Codex app-server provider status.",
      },
    });
  }

  const snapshot = probeResult.success.value;
  const accountStatus = managedAuth
    ? { status: "ready" as const, auth: managedAuth, message: undefined }
    : accountProbeStatus(
        snapshot,
        codexSettings.homePath
          ? expandHomePath(codexSettings.homePath, yield* HostProcess.HomeDirectory)
          : undefined,
      );
  // Sign-in guidance still applies when Codex itself says it needs an OpenAI login.
  const usageLimits =
    !snapshot.nativeUsage && !accountStatus.message
      ? makeUnavailableUsageLimits({ checkedAt, reason: "unsupported" })
      : snapshot.rateLimits === undefined || "failure" in snapshot.rateLimits
        ? makeUnavailableUsageLimits({
            checkedAt,
            reason: "probeFailed",
            ...(accountStatus.message ? { message: accountStatus.message } : {}),
            ...(snapshot.rateLimits ? { message: snapshot.rateLimits.failure } : {}),
          })
        : codexRateLimitsToLimits({
            snapshot: snapshot.rateLimits.snapshot,
            rateLimitsByLimitId: snapshot.rateLimits.rateLimitsByLimitId,
            resetCredits: snapshot.rateLimits.resetCredits,
            checkedAt,
          });

  const homeDir = yield* HostProcess.HomeDirectory;
  const pathService = yield* Path.Path;
  const codexHomeDir = codexSettings.homePath
    ? expandHomePath(codexSettings.homePath, homeDir)
    : pathService.join(homeDir, ".codex");
  const diskFallbackSkills = discoverDiskSkillsSync([
    { directory: pathService.join(codexHomeDir, "skills"), scope: "user" },
    { directory: pathService.join(codexHomeDir, "skills", ".system"), scope: "system" },
  ]);
  const customPromptCommands = discoverMarkdownPromptCommandsSync(
    pathService.join(codexHomeDir, "prompts"),
  );
  const existingNativeNames = new Set(
    CODEX_NATIVE_SLASH_COMMANDS.map((command) => command.name.toLowerCase()),
  );
  const combinedCodexCommands = [
    ...CODEX_NATIVE_SLASH_COMMANDS,
    ...customPromptCommands.filter((cmd) => !existingNativeNames.has(cmd.name.toLowerCase())),
  ];

  return buildServerProvider({
    presentation: CODEX_PRESENTATION,
    enabled: codexSettings.enabled,
    checkedAt,
    models: pipe(
      appendCustomCodexModels(snapshot.models ?? [], codexSettings.customModels),
      applyPreferredCodexDefaultModel,
      (models) => applyConfiguredCodexServiceTier(models, snapshot.serviceTier),
      (models) => applyConfiguredCodexCyberAccess(models, snapshot),
    ),
    skills: mergeDiscoveredSkills(snapshot.skills, diskFallbackSkills),
    slashCommands: combinedCodexCommands,
    probe: {
      installed: true,
      version: snapshot.version ?? null,
      status: snapshot.models === undefined ? "warning" : accountStatus.status,
      auth: snapshot.endpoint
        ? { ...accountStatus.auth, endpoint: snapshot.endpoint }
        : accountStatus.auth,
      ...(accountStatus.message
        ? { message: accountStatus.message }
        : snapshot.models === undefined
          ? { message: "Codex did not return its model catalog in time." }
          : {}),
      ...(managedAuth ? {} : { usageLimits }),
    },
  });
});

export { makePendingCodexProvider };
