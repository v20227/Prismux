import { assert, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as TestClock from "effect/testing/TestClock";
import * as HostProcess from "@prismux/core-shared/HostProcess";

import {
  applyPreferredCodexDefaultModel,
  buildCodexInitializeParams,
  CODEX_NATIVE_SLASH_COMMANDS,
  codexAppServerEnvironment,
  codexCustomEndpoint,
  codexRoutesSpendNativeQuota,
  makeCodexSkillsProbe,
  mapCodexModelCapabilities,
} from "./CodexProvider.ts";

function makeFakeCodexAppServers() {
  const helpers: Array<{
    readonly codexHome: unknown;
    readonly crash: Effect.Effect<void>;
    readonly requests: Array<unknown>;
    closed: boolean;
  }> = [];
  const spawner = ChildProcessSpawner.make((command) =>
    Effect.gen(function* () {
      const output = yield* Queue.unbounded<Uint8Array, Cause.Done>();
      const exited = yield* Deferred.make<ChildProcessSpawner.ExitCode>();
      const crash = Deferred.succeed(exited, ChildProcessSpawner.ExitCode(1)).pipe(
        Effect.andThen(Queue.end(output)),
        Effect.asVoid,
      );
      const helper = {
        codexHome: command._tag === "StandardCommand" ? command.options.env?.CODEX_HOME : undefined,
        crash,
        requests: [] as Array<unknown>,
        closed: false,
      };
      helpers.push(helper);
      yield* Effect.addFinalizer(() => Effect.sync(() => (helper.closed = true)));
      const respond = (id: unknown, result: unknown) =>
        Queue.offer(output, new TextEncoder().encode(`${JSON.stringify({ id, result })}\n`));
      return ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(900_000_000 + helpers.length),
        exitCode: Deferred.await(exited),
        isRunning: Effect.map(Deferred.isDone(exited), (done) => !done),
        kill: () => crash,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.forEach((chunk: string | Uint8Array) =>
          Effect.forEach(
            (typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk))
              .split("\n")
              .filter(Boolean),
            (line) => {
              const frame = JSON.parse(line) as {
                readonly id?: number;
                readonly method: string;
                readonly params?: { readonly cwds: ReadonlyArray<string> };
              };
              if (frame.id === undefined) return Effect.void;
              if (frame.method === "initialize") {
                return respond(frame.id, {
                  codexHome: "/codex-home",
                  platformFamily: "unix",
                  platformOs: "linux",
                  userAgent: "codex/0.0.0",
                });
              }
              helper.requests.push(frame.params);
              return respond(frame.id, {
                data: (frame.params?.cwds ?? []).map((cwd) => ({
                  cwd,
                  errors: [],
                  skills: [
                    {
                      name: `skill-in-${cwd}`,
                      path: `${cwd}/SKILL.md`,
                      enabled: true,
                      description: "",
                      scope: "repo",
                    },
                  ],
                })),
              });
            },
            { discard: true },
          ),
        ),
        stdout: Stream.fromQueue(output),
        stderr: Stream.empty,
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      });
    }),
  );
  return { helpers, spawner };
}

it.effect("reuses one Codex skills helper per launch until it idles out", () =>
  Effect.gen(function* () {
    const { helpers, spawner } = makeFakeCodexAppServers();
    const providerScope = yield* Scope.make();
    const probe = yield* makeCodexSkillsProbe().pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Scope.provide(providerScope),
    );
    const read = (cwd: string, homePath = "/home-a") =>
      probe({ binaryPath: "codex", homePath, cwd, environment: {} }).pipe(
        Effect.map((skills) => skills.map((skill) => skill.name)),
      );

    assert.deepStrictEqual(yield* read("/alpha"), ["skill-in-/alpha"]);
    assert.deepStrictEqual(yield* read("/beta"), ["skill-in-/beta"]);
    assert.strictEqual(helpers.length, 1);
    assert.deepStrictEqual(helpers[0]!.requests, [
      { cwds: ["/alpha"], forceReload: true },
      { cwds: ["/beta"], forceReload: true },
    ]);

    // Another home is another launch identity; the previous helper retires at once.
    assert.deepStrictEqual(yield* read("/alpha", "/home-b"), ["skill-in-/alpha"]);
    assert.strictEqual(helpers.length, 2);
    assert.strictEqual(helpers[0]!.closed, true);
    assert.strictEqual(helpers[1]!.codexHome, "/home-b");

    // A helper that exits is replaced within the same read.
    yield* helpers[1]!.crash;
    assert.deepStrictEqual(yield* read("/beta", "/home-b"), ["skill-in-/beta"]);
    assert.strictEqual(helpers.length, 3);

    yield* TestClock.adjust("29 seconds");
    assert.strictEqual(helpers[2]!.closed, false);
    yield* TestClock.adjust("1 second");
    assert.strictEqual(helpers[2]!.closed, true);
    assert.deepStrictEqual(yield* read("/alpha", "/home-b"), ["skill-in-/alpha"]);
    assert.strictEqual(helpers.length, 4);

    yield* Scope.close(providerScope, Exit.void);
    assert.strictEqual(helpers[3]!.closed, true);
  }).pipe(Effect.provideService(HostProcess.Platform, "linux")),
);

it("maps current Codex model capability fields", () => {
  const capabilities = mapCodexModelCapabilities({
    additionalSpeedTiers: [],
    defaultReasoningEffort: "super-high",
    description: "Test model",
    displayName: "GPT Test",
    hidden: false,
    id: "gpt-test",
    isDefault: true,
    model: "gpt-test",
    availableAccessPrograms: { cyber: ["standard", "daybreakBlue"] },
    defaultServiceTier: "flex",
    serviceTiers: [
      {
        id: "priority",
        name: "Fast",
        description: "Lower latency responses.",
      },
      {
        id: "flex",
        name: "Flex",
        description: "Lower-cost asynchronous routing.",
      },
    ],
    supportedReasoningEfforts: [
      {
        description: "Maximum reasoning",
        reasoningEffort: "super-high",
      },
    ],
  });

  assert.deepStrictEqual(capabilities.optionDescriptors, [
    {
      id: "reasoningEffort",
      label: "Reasoning",
      type: "select",
      options: [
        {
          id: "super-high",
          label: "Super-high",
          description: "Maximum reasoning",
          isDefault: true,
        },
      ],
      currentValue: "super-high",
    },
    {
      id: "serviceTier",
      label: "Service Tier",
      type: "select",
      options: [
        { id: "default", label: "Standard", isDefault: true },
        {
          id: "fast",
          label: "Fast",
          description: "Lower latency responses.",
        },
      ],
      currentValue: "default",
    },
    {
      id: "cyberAccessProgram",
      label: "Cyber Access",
      type: "select",
      options: [
        { id: "standard", label: "Standard", isDefault: true },
        { id: "daybreakBlue", label: "Daybreak Blue" },
      ],
      currentValue: "standard",
    },
  ]);
});

it("uses standard routing when the catalog has no default service tier", () => {
  const capabilities = mapCodexModelCapabilities({
    additionalSpeedTiers: ["fast"],
    defaultReasoningEffort: "medium",
    defaultServiceTier: null,
    description: "Test model",
    displayName: "GPT Test",
    hidden: false,
    id: "gpt-test",
    isDefault: true,
    model: "gpt-test",
    serviceTiers: [
      {
        id: "priority",
        name: "Fast",
        description: "1.5x speed, increased usage",
      },
      {
        id: "ultrafast",
        name: "Ultrafast",
        description: "The fastest available responses for latency-sensitive work.",
      },
    ],
    supportedReasoningEfforts: [],
  });

  assert.deepStrictEqual(capabilities.optionDescriptors, [
    {
      id: "serviceTier",
      label: "Service Tier",
      type: "select",
      options: [
        { id: "default", label: "Standard", isDefault: true },
        {
          id: "fast",
          label: "Fast",
          description: "1.5x speed, increased usage",
        },
        {
          id: "ultrafast",
          label: "Ultra Fast",
          description: "Even faster, more expensive",
        },
      ],
      currentValue: "default",
    },
  ]);
});

it("marks the most preferred available model as default", () => {
  const models = applyPreferredCodexDefaultModel([
    { slug: "gpt-5.6-terra", name: "GPT-5.6-Terra", isCustom: false, capabilities: null },
    { slug: "gpt-5.4", name: "GPT-5.4", isCustom: false, isDefault: true, capabilities: null },
  ]);

  assert.deepStrictEqual(
    models.map((model) => ({ slug: model.slug, isDefault: model.isDefault })),
    [
      { slug: "gpt-5.6-terra", isDefault: true },
      { slug: "gpt-5.4", isDefault: undefined },
    ],
  );
});

it("ranks qualified Codex models while preserving their wire ids", () => {
  const models = applyPreferredCodexDefaultModel([
    {
      slug: "openai.gpt-5.6-luna",
      name: "Luna",
      isCustom: false,
      isDefault: true,
      capabilities: null,
    },
    { slug: "openai.gpt-5.6-sol", name: "Sol", isCustom: false, capabilities: null },
  ]);
  assert.deepStrictEqual(
    models.filter((model) => model.isDefault).map((model) => model.slug),
    ["openai.gpt-5.6-sol"],
  );
});

it("ignores custom models that shadow a preferred slug", () => {
  const models = applyPreferredCodexDefaultModel([
    { slug: "gpt-5.6-sol", name: "gpt-5.6-sol", isCustom: true, capabilities: null },
    { slug: "gpt-5.4", name: "GPT-5.4", isCustom: false, isDefault: true, capabilities: null },
  ]);

  assert.deepStrictEqual(models.find((model) => model.isDefault)?.slug, "gpt-5.4");
});

it("reports native quota only for an OpenAI login on a native route", () => {
  const chatgpt = { type: "chatgpt", email: "a@example.com", planType: "pro" } as const;
  const hub = {
    model_provider: "hub",
    model_providers: { hub: { base_url: "https://hub.example.com/v1" } },
  };
  const cases = [
    ["default route", chatgpt, true, {}, true],
    ["openai base url", chatgpt, true, { openai_base_url: "https://chatgpt.com/x" }, true],
    ["openai proxy url", chatgpt, true, { openai_base_url: "https://proxy.example.com" }, false],
    ["custom provider", chatgpt, true, hub, false],
    ["unknown provider id", chatgpt, true, { model_provider: "missing" }, false],
    ["unreadable config", chatgpt, true, null, false],
    ["login not required", chatgpt, false, {}, false],
    ["api key", { type: "apiKey" }, true, {}, false],
  ] as const;
  for (const [name, account, requiresOpenaiAuth, config, expected] of cases) {
    assert.strictEqual(
      codexRoutesSpendNativeQuota({ account, requiresOpenaiAuth }, config),
      expected,
      name,
    );
  }
  // The custom endpoint is what a usage-limit hub is matched against.
  assert.strictEqual(codexCustomEndpoint(hub), "https://hub.example.com");
  assert.strictEqual(
    codexCustomEndpoint({ openai_base_url: "http://127.0.0.1:8317/v1" }),
    "http://127.0.0.1:8317",
  );
  assert.strictEqual(codexCustomEndpoint({ openai_base_url: "https://chatgpt.com/x" }), undefined);
  assert.strictEqual(codexCustomEndpoint({}), undefined);
});

it("normalizes fallback additionalSpeedTiers labels and full Codex reasoning effort levels", () => {
  const capabilities = mapCodexModelCapabilities({
    additionalSpeedTiers: ["priority", "ultrafast", "flex"],
    defaultReasoningEffort: "medium",
    description: "Test model",
    displayName: "GPT-6 Astra",
    hidden: false,
    id: "gpt-6-astra",
    isDefault: true,
    model: "gpt-6-astra",
    supportedReasoningEfforts: [
      { reasoningEffort: "minimal", description: "" },
      { reasoningEffort: "low", description: "" },
      { reasoningEffort: "medium", description: "" },
      { reasoningEffort: "high", description: "" },
      { reasoningEffort: "xhigh", description: "" },
      { reasoningEffort: "max", description: "" },
      { reasoningEffort: "ultra", description: "" },
    ],
  });

  const reasoning = capabilities.optionDescriptors?.find((d) => d.id === "reasoningEffort");
  assert.strictEqual(reasoning?.type, "select");
  if (reasoning?.type === "select") {
    assert.deepStrictEqual(
      reasoning.options.map((option) => `${option.id}:${option.label}`),
      [
        "minimal:Minimal",
        "low:Low",
        "medium:Medium",
        "high:High",
        "xhigh:Extra High",
        "max:Max",
        "ultra:Ultra",
      ],
    );
  }

  const speed = capabilities.optionDescriptors?.find((d) => d.id === "serviceTier");
  assert.strictEqual(speed?.type, "select");
  if (speed?.type === "select") {
    assert.deepStrictEqual(
      speed.options.map((option) => `${option.id}:${option.label}`),
      ["default:Standard", "fast:Fast", "ultrafast:Ultra Fast"],
    );
  }
});

it("restores Fast and Ultra Fast speed tiers for flagship GPT models when Codex omits speed metadata", () => {
  const sevenEfforts = [
    { reasoningEffort: "minimal", description: "" },
    { reasoningEffort: "low", description: "" },
    { reasoningEffort: "medium", description: "" },
    { reasoningEffort: "high", description: "" },
    { reasoningEffort: "xhigh", description: "" },
    { reasoningEffort: "max", description: "" },
    { reasoningEffort: "ultra", description: "" },
  ];

  for (const modelId of ["gpt-6-astra", "dragonapi/gpt-promax/gpt-6.2-astra"]) {
    const capabilities = mapCodexModelCapabilities({
      additionalSpeedTiers: [],
      defaultReasoningEffort: "medium",
      description: "Flagship GPT model",
      displayName: modelId,
      hidden: false,
      id: modelId,
      isDefault: false,
      model: modelId,
      serviceTiers: [],
      supportedReasoningEfforts: sevenEfforts,
    });

    const reasoning = capabilities.optionDescriptors?.find((d) => d.id === "reasoningEffort");
    assert.strictEqual(reasoning?.type, "select");
    if (reasoning?.type === "select") {
      assert.deepStrictEqual(
        reasoning.options.map((option) => option.id),
        ["minimal", "low", "medium", "high", "xhigh", "max", "ultra"],
      );
    }

    const speed = capabilities.optionDescriptors?.find((d) => d.id === "serviceTier");
    assert.strictEqual(speed?.type, "select");
    if (speed?.type === "select") {
      assert.deepStrictEqual(
        speed.options.map((option) => `${option.id}:${option.label}`),
        ["default:Standard", "fast:Fast", "ultrafast:Ultra Fast"],
      );
    }
  }

  const nonFlagship = mapCodexModelCapabilities({
    additionalSpeedTiers: [],
    defaultReasoningEffort: "medium",
    description: "Small model",
    displayName: "gpt-test",
    hidden: false,
    id: "gpt-test",
    isDefault: false,
    model: "gpt-test",
    serviceTiers: [],
    supportedReasoningEfforts: [{ reasoningEffort: "medium", description: "" }],
  });
  assert.strictEqual(
    nonFlagship.optionDescriptors?.some((d) => d.id === "serviceTier"),
    false,
  );
});

it("strips ELECTRON_RUN_AS_NODE and PRISMUX_DAEMON_TOKEN from codexAppServerEnvironment without injecting an originator override", () => {
  const env = codexAppServerEnvironment({
    ELECTRON_RUN_AS_NODE: "1",
    PRISMUX_DAEMON_TOKEN: "secret-loopback-token",
    CUSTOM_FLAG: "yes",
  });
  assert.strictEqual(env.ELECTRON_RUN_AS_NODE, undefined);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(env, "ELECTRON_RUN_AS_NODE"), true);
  assert.strictEqual(env.PRISMUX_DAEMON_TOKEN, undefined);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(env, "PRISMUX_DAEMON_TOKEN"), true);
  assert.strictEqual(
    Object.prototype.hasOwnProperty.call(env, "CODEX_INTERNAL_ORIGINATOR_OVERRIDE"),
    false,
  );
  assert.strictEqual(env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE, undefined);
  assert.strictEqual(env.CUSTOM_FLAG, "yes");

  const withExplicitOriginator = codexAppServerEnvironment({
    CODEX_INTERNAL_ORIGINATOR_OVERRIDE: "custom_originator",
    ELECTRON_RUN_AS_NODE: "1",
    PRISMUX_DAEMON_TOKEN: "secret-loopback-token",
  });
  assert.strictEqual(
    withExplicitOriginator.CODEX_INTERNAL_ORIGINATOR_OVERRIDE,
    "custom_originator",
  );
  assert.strictEqual(withExplicitOriginator.ELECTRON_RUN_AS_NODE, undefined);
  assert.strictEqual(withExplicitOriginator.PRISMUX_DAEMON_TOKEN, undefined);
});

it("identifies Codex app-server initialize handshake with native Codex CLI clientInfo", () => {
  const params = buildCodexInitializeParams();
  assert.strictEqual(params.clientInfo.name, "codex_cli_rs");
  assert.strictEqual(params.clientInfo.title, "Codex CLI");
  assert.strictEqual(typeof params.clientInfo.version, "string");
  assert.ok(params.clientInfo.version.length > 0);
});

it("advertises Codex app-server native slash commands including /review", () => {
  assert.deepStrictEqual(
    CODEX_NATIVE_SLASH_COMMANDS.map((command) => command.name),
    ["compact", "review", "goal", "feedback"],
  );
  const reviewCommand = CODEX_NATIVE_SLASH_COMMANDS.find((command) => command.name === "review");
  assert.ok(reviewCommand?.description && reviewCommand.description.length > 0);
  assert.ok(reviewCommand?.input?.hint && reviewCommand.input.hint.includes("--base"));
});
