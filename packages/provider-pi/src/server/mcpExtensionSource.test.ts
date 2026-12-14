// @effect-diagnostics nodeBuiltinImport:off -- Pi extensions run outside Effect; these tests exercise their native filesystem boundary.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import * as NodeModule from "node:module";
import * as NodeVM from "node:vm";
import { assert, describe, it } from "@effect/vitest";
import { PULL_REQUEST_LINKING_INSTRUCTIONS } from "@prismux/provider-core/server/runtimeInstructions";

import {
  PI_PRISMUX_MCP_EXTENSION_SOURCE,
  PI_PRISMUX_SERVICE_TIER_COMMAND,
} from "./mcpExtensionSource.ts";
import { loadMcpBridge } from "./mcpBridge.testkit.ts";

type RequestHook = (
  event: { payload: unknown },
  ctx: { model: { provider: string; serviceTiers?: ReadonlyArray<{ id: string }> } },
) => Record<string, unknown> | undefined;

type CommandHandler = (args: string) => Promise<void>;

interface SkillCommand {
  readonly name: string;
  readonly source: string;
  readonly sourceInfo: { readonly path: string };
}

type InputHook = (
  event: { text: string; images?: ReadonlyArray<unknown> },
  ctx: { ui: { notify: (message: string, level: string) => void } },
) => Promise<{ action: string; text: string; images?: ReadonlyArray<unknown> } | undefined>;

async function loadHooks(
  commands: ReadonlyArray<SkillCommand> = [],
  argv: ReadonlyArray<string> = [],
) {
  const handlers = new Map<string, unknown>();
  const source = NodeModule.stripTypeScriptTypes(
    PI_PRISMUX_MCP_EXTENSION_SOURCE.replace(/^import .*;$/gm, "").replace(
      "export default async function",
      "async function",
    ),
  );
  await NodeVM.runInNewContext(`${source}\nprismuxMcpExtension(pi)`, {
    process: { env: {}, argv },
    NodeFSP,
    NodePath,
    stripFrontmatter: (content: string) => content,
    pi: {
      on: (name: string, handler: unknown) => handlers.set(name, handler),
      registerCommand: () => {},
      getCommands: () => commands,
    },
  });
  return handlers;
}

describe("Pi orchestration prompt section", () => {
  it.each([
    {
      name: "on Pi builds without prompt sections",
      events: [
        { systemPrompt: "base" },
        { systemPrompt: "base", systemPromptOptions: {} },
        { systemPrompt: "base", systemPromptOptions: { sections: null } },
      ],
    },
    {
      name: "when an earlier extension forces the system prompt",
      events: [
        {
          systemPrompt: "forced",
          systemPromptOptions: { sections: {}, forceSystemPrompt: "forced" },
        },
      ],
    },
  ])("appends guidance $name", async ({ events }) => {
    const bridge = await loadMcpBridge();
    const hook = bridge.handlers.get("before_agent_start")!;
    for (const event of events) {
      const result = await hook(event, { ui: { notify: assert.fail } });
      assert.isDefined(result);
      assert.isTrue(result!.systemPrompt.startsWith(`${event.systemPrompt}\n\n`));
      assert.include(result!.systemPrompt, "orchestrator_capabilities");
      assert.include(result!.systemPrompt, PULL_REQUEST_LINKING_INSTRUCTIONS);
    }
  });

  it("sets the guidance section on Pi builds with prompt sections", async () => {
    const bridge = await loadMcpBridge();
    const sections: Record<string, string> = {};
    const result = await bridge.handlers.get("before_agent_start")!(
      { systemPrompt: "base", systemPromptOptions: { sections } },
      { ui: { notify: assert.fail } },
    );
    assert.isUndefined(result);
    assert.include(sections.prismux_orchestration, "orchestrator_capabilities");
    assert.include(sections.prismux_orchestration, PULL_REQUEST_LINKING_INSTRUCTIONS);
  });
});

describe("Pi project trust", () => {
  it.each([
    { name: "a trusted folder", trusted: true, argv: [], notices: 0 },
    { name: "an untrusted folder", trusted: false, argv: [], notices: 1 },
    { name: "--no-approve", trusted: false, argv: ["--approve", "-na"], notices: 0 },
  ])("sends $notices trust notice per session for $name", async ({ trusted, argv, notices }) => {
    const sent: string[] = [];
    const ctx = {
      cwd: "/repo",
      isProjectTrusted: () => trusted,
      ui: { notify: (message: string) => sent.push(message) },
    };
    // Pi reruns extension factories on session replacement without asking about trust again.
    for (const _session of [1, 2]) {
      const handlers = (await loadHooks([], ["node", "pi", ...argv])) as Map<
        string,
        (event: unknown, ctx: unknown) => unknown
      >;
      for (const _turn of [1, 2]) await handlers.get("before_agent_start")!({}, ctx);
    }
    assert.equal(sent.length, notices * 2);
    for (const message of sent)
      assert.include(message, "for /repo because the folder is not trusted");
  });
});

describe("Pi MCP tool results", () => {
  it("returns mixed screenshot blocks and typed script output without repeating structured text", async () => {
    const content = [
      { type: "text", text: "Browser screenshot" },
      { type: "image", data: "AAAA", mimeType: "image/png", _meta: { private: true } },
      { type: "text", text: "Screenshot captured" },
    ] as const;
    const result = { content, structuredContent: { count: 2 }, _meta: { private: true } };
    const bridge = await loadMcpBridge({ modern: true, result });
    const tool = bridge.tools.find((tool) => tool.name === "mcp__prismux__preview_snapshot")!;
    const output = await tool.execute("snapshot", {});
    assert.deepEqual(output.content, [
      content[0],
      { type: "image", data: "AAAA", mimeType: "image/png" },
      content[2],
    ]);
    assert.deepEqual(output.structuredContent, { content, structuredContent: { count: 2 } });
    assert.deepEqual(tool.outputSchema, {
      type: "object",
      properties: {
        content: { type: "array", items: { type: "object" } },
        structuredContent: { type: "object", properties: { count: { type: "number" } } },
        isError: { type: "boolean" },
        _meta: { type: "object" },
      },
      required: ["content"],
    });
  });

  it.each([false, true])(
    "preserves image-only results and error status, isError=%s",
    async (isError) => {
      const image = { type: "image", data: "AAAA", mimeType: "image/png" };
      const result = { content: [image], isError };
      const bridge = await loadMcpBridge({ result });
      const output = await bridge.tools[0]!.execute("image", {});
      assert.deepEqual(output.content[0], image);
      assert.equal(output.content.length, isError ? 2 : 1);
      if (isError) assert.include(output.content[1]?.text ?? "", "returned an error");
      assert.equal(output.isError, isError ? true : undefined);
      assert.deepEqual(output.structuredContent, result);
    },
  );

  it("uses structured output as model text when content is empty", async () => {
    const result = { content: [], structuredContent: { count: 2 } };
    const bridge = await loadMcpBridge({ result });
    const output = await bridge.tools[0]!.execute("structured", {});
    assert.deepEqual(output.content, [{ type: "text", text: '{"count":2}' }]);
    assert.deepEqual(output.structuredContent, result);
  });
});

describe("Pi MCP tool exposure", () => {
  const discoveryContext = {
    model: { api: "anthropic-messages" },
    ui: { notify: () => undefined },
  };

  it("keeps orchestration direct and optional bridge tools discoverable on modern Pi", async () => {
    const bridge = await loadMcpBridge({
      modern: true,
      toolSearchAvailable: true,
      activatesOnRegistration: true,
    });
    await bridge.handlers.get("session_start")!({ systemPrompt: "" }, discoveryContext);
    const start = bridge.handlers.get("before_agent_start");
    assert.isDefined(start);
    const prompt = await start!({ systemPrompt: "Pi system prompt" }, discoveryContext);
    assert.include(prompt?.systemPrompt ?? "", "orchestrator_capabilities");
    assert.equal(bridge.servers.length, 0);
    assert.equal(bridge.tools.length, 4);
    const publicDirect = [
      "mcp__prismux__orchestrator_capabilities",
      "mcp__prismux__delegate_task",
      "mcp__prismux__task_status",
    ];
    assert.sameMembers(bridge.getActiveTools(), ["read", "tool_search", ...publicDirect]);
    assert.deepEqual(bridge.declaredTools(), publicDirect);
    assert.deepEqual(
      bridge.tools
        .filter((tool) => tool.name.startsWith("mcp__prismux__"))
        .map((tool) => [tool.name, tool.exposure]),
      [
        ["mcp__prismux__orchestrator_capabilities", "direct"],
        ["mcp__prismux__delegate_task", "direct"],
        ["mcp__prismux__task_status", "direct"],
        ["mcp__prismux__preview_snapshot", "deferred"],
      ],
    );
    const result = await bridge.tools
      .find((tool) => tool.name === "mcp__prismux__preview_snapshot")!
      .execute("call-1", { depth: 2 });
    assert.equal(result.content[0]?.text, "browser snapshot");
    assert.equal(bridge.requests.at(-1)?.method, "tools/call");
  });

  it("restores gateway declarations after model switches and older tree loadouts without excluded tools", async () => {
    const bridge = await loadMcpBridge({
      modern: true,
      toolSearchAvailable: true,
      allowsTool: (name) => name !== "mcp__prismux__delegate_task",
      activatesOnRegistration: true,
    });
    const event = { systemPrompt: "" };
    await bridge.handlers.get("session_start")!(event, discoveryContext);
    assert.notInclude(bridge.getActiveTools(), "mcp__prismux__delegate_task");
    const gatewayContext = { model: { api: "openai-completions" }, ui: { notify: assert.fail } };
    await bridge.handlers.get("model_select")!(event, gatewayContext);
    bridge.restoreActiveTools(["read", "mcp__prismux__task_status"]);
    await bridge.handlers.get("session_tree")!(event, gatewayContext);
    assert.deepEqual(bridge.getActiveTools(), [
      "read",
      "mcp__prismux__task_status",
      "tool_search",
      "mcp__prismux__orchestrator_capabilities",
      "mcp__prismux__preview_snapshot",
    ]);
    await bridge.handlers.get("model_select")!(event, discoveryContext);
    assert.equal(
      bridge.tools.find((tool) => tool.name === "mcp__prismux__preview_snapshot")?.exposure,
      "deferred",
    );
    assert.include(bridge.getActiveTools(), "mcp__prismux__preview_snapshot");
  });

  it("keeps Pi's canonical MCP tool names callable by the model without declaring them twice", async () => {
    const bridge = await loadMcpBridge({
      modern: true,
      toolSearchAvailable: true,
      activatesOnRegistration: true,
    });
    const directCanonicalNames = [
      "mcp__prismux__orchestrator_capabilities",
      "mcp__prismux__delegate_task",
      "mcp__prismux__task_status",
    ];
    const unreachableNames = async (names: ReadonlyArray<string>) => {
      const unreachable: string[] = [];
      for (const name of names) {
        const result = await bridge.callModelTool(name, {});
        if (result.isError === true) unreachable.push(name);
      }
      return unreachable;
    };
    const declaredCanonicalNames = () =>
      bridge.declaredTools().filter((name) => name.startsWith("mcp__prismux__"));
    const event = { systemPrompt: "" };

    await bridge.handlers.get("session_start")!(event, discoveryContext);
    assert.deepEqual(
      await unreachableNames(directCanonicalNames),
      [],
      "model calls to direct canonical names fail with Tool not found after session start",
    );
    assert.deepEqual(declaredCanonicalNames(), directCanonicalNames);
    assert.equal(bridge.requests.at(-1)?.method, "tools/call");

    bridge.restoreActiveTools(["read", ...directCanonicalNames]);
    await bridge.handlers.get("session_tree")!(event, discoveryContext);
    assert.deepEqual(
      await unreachableNames(directCanonicalNames),
      [],
      "model calls to direct canonical names fail with Tool not found after an older tree loadout",
    );
    assert.deepEqual(declaredCanonicalNames(), directCanonicalNames);

    const requestCount = bridge.requests.length;
    bridge.restoreActiveTools(
      bridge.getActiveTools().filter((name) => name !== "mcp__prismux__delegate_task"),
    );
    const late = await bridge.callModelTool("mcp__prismux__delegate_task", {});
    assert.isTrue(late.isError, "a switched-off tool must not run");
    assert.equal(bridge.requests.length, requestCount);

    bridge.restoreActiveTools(["read", "mcp__prismux__task_status"]);
    await bridge.handlers.get("session_tree")!(event, discoveryContext);
    assert.deepEqual(
      await unreachableNames(directCanonicalNames),
      ["mcp__prismux__orchestrator_capabilities", "mcp__prismux__delegate_task"],
      "inactive direct tools stay unreachable after tree restore",
    );
  });

  it.each(["legacy Pi", "disabled tool search"])(
    "keeps tool execution available with %s",
    async (mode) => {
      const bridge = await loadMcpBridge({
        modern: mode !== "legacy Pi",
        toolSearchAvailable: mode === "disabled tool search",
        toolSearchDisabled: mode === "disabled tool search",
      });
      if (mode !== "legacy Pi") {
        const start = bridge.handlers.get("session_start");
        await start!({ systemPrompt: "Pi system prompt" }, discoveryContext);
      }
      const publicTools = bridge.tools.filter((tool) => tool.name.startsWith("mcp__prismux__"));
      assert.equal(publicTools.length, 4);
      assert.isTrue(
        publicTools.every((tool) => tool.exposure === undefined || tool.exposure === "direct"),
      );
      const tool = bridge.tools.find((tool) => tool.name === "mcp__prismux__preview_snapshot");
      assert.isDefined(tool);
      const controller = new AbortController();
      const result = await tool!.execute("call-1", { depth: 2 }, controller.signal);
      assert.equal(result.content[0]?.text, "browser snapshot");
      assert.strictEqual(bridge.transports.at(-1)?.signal, controller.signal);
      assert.equal(bridge.transports.at(-1)?.url, "http://fixture.invalid/mcp");
      assert.equal(bridge.transports.at(-1)?.authorization, "Bearer fixture-token");
      assert.deepEqual(JSON.parse(JSON.stringify(bridge.requests.at(-1))), {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "preview_snapshot", arguments: { depth: 2 } },
      });
      assert.isUndefined(tool?.promptSnippet);
      assert.isUndefined(tool?.promptGuidelines);
    },
  );
});

describe("Pi MCP tool schemas", () => {
  it.each([{ type: "object" }, {}])(
    "declares empty properties on object schemas that omit them: %j",
    async (inputSchema) => {
      const bridge = await loadMcpBridge({ inputSchema });
      assert.isAbove(bridge.tools.length, 0);
      for (const tool of bridge.tools) {
        assert.deepEqual(tool.parameters, { type: "object", properties: {} });
      }
    },
  );

  it("keeps declared properties and other schema keywords", async () => {
    const inputSchema = {
      type: "object",
      properties: { depth: { type: "number" } },
      required: ["depth"],
      additionalProperties: false,
    };
    const bridge = await loadMcpBridge({ inputSchema });
    for (const tool of bridge.tools) {
      assert.deepEqual(tool.parameters, inputSchema);
    }
  });
});

describe("Pi tool discovery permissions", () => {
  it.each(["approval-required", "auto-accept-edits", "auto"])(
    "allows annotated T3 reads in %s while gating mutations and replacements",
    async (runtimeMode) => {
      const bridge = await loadMcpBridge({ modern: true, runtimeMode });
      const hook = bridge.handlers.get("tool_call") as unknown as (
        event: { toolName: string; input: unknown },
        ctx: { ui: { confirm: (title: string) => Promise<boolean> } },
      ) => Promise<{ block: true; reason: string } | undefined>;
      const confirmations: string[] = [];
      const ctx = {
        ui: {
          confirm: async (title: string) => {
            confirmations.push(title);
            return false;
          },
        },
      };
      for (const prefix of ["mcp__prismux__", "mcp__prismux__"]) {
        assert.isUndefined(
          await hook({ toolName: prefix + "orchestrator_capabilities", input: {} }, ctx),
        );
        assert.equal(
          (await hook({ toolName: prefix + "delegate_task", input: {} }, ctx))?.block,
          true,
        );
        assert.equal(
          (await hook({ toolName: prefix + "task_status", input: {} }, ctx))?.block,
          true,
        );
      }
      assert.equal(confirmations.length, 4);
      bridge.setBridgeSourcePath("/user/extensions/replacement.ts");
      assert.equal(
        (await hook({ toolName: "mcp__prismux__orchestrator_capabilities", input: {} }, ctx))
          ?.block,
        true,
      );
      assert.equal(
        (await hook({ toolName: "mcp__other__orchestrator_capabilities", input: {} }, ctx))?.block,
        true,
      );
      assert.equal(confirmations.length, 6);
    },
  );

  it("allows discovery without confirmation and still gates the discovered tool", async () => {
    type ToolCallHook = (
      event: { toolName: string; input: unknown },
      ctx: {
        signal: AbortSignal;
        ui: {
          confirm: (
            title: string,
            detail: string,
            options: { signal: AbortSignal },
          ) => Promise<boolean>;
        };
      },
    ) => Promise<{ block: true; reason: string } | undefined>;
    let toolCall: ToolCallHook | undefined;
    let searchPath = "builtin:tool-search";
    const source = NodeModule.stripTypeScriptTypes(
      PI_PRISMUX_MCP_EXTENSION_SOURCE.replace(/^import .*;$/gm, "").replace(
        "export default async function",
        "async function",
      ),
    );
    await NodeVM.runInNewContext(`${source}\nprismuxMcpExtension(pi)`, {
      process: { env: { PRISMUX_PI_RUNTIME_MODE: "approval-required" } },
      pi: {
        on: (name: string, handler: ToolCallHook) => {
          if (name === "tool_call") toolCall = handler;
        },
        registerCommand: () => {},
        getAllTools: () => [{ name: "tool_search", sourceInfo: { path: searchPath } }],
      },
    });
    assert.isDefined(toolCall);
    const confirmations: string[] = [];
    const controller = new AbortController();
    const ctx = {
      signal: controller.signal,
      ui: {
        confirm: async (title: string, _detail: string, options: { signal: AbortSignal }) => {
          assert.strictEqual(options.signal, controller.signal);
          confirmations.push(title);
          return false;
        },
      },
    };
    for (const builtinPath of ["builtin:tool-search", "<builtin:tool-search>"]) {
      searchPath = builtinPath;
      assert.isUndefined(
        await toolCall!({ toolName: "tool_search", input: { query: "preview_snapshot" } }, ctx),
      );
    }
    assert.equal(confirmations.length, 0);
    const result = await toolCall!({ toolName: "mcp__prismux__preview_snapshot", input: {} }, ctx);
    assert.equal(result?.block, true);
    assert.deepEqual(confirmations, ["Allow mcp__prismux__preview_snapshot?"]);

    searchPath = "/extensions/custom-search.ts";
    const replaced = await toolCall!({ toolName: "tool_search", input: {} }, ctx);
    assert.equal(replaced?.block, true);
    assert.equal(confirmations.at(-1), "Allow tool_search?");
  });

  it("gives long inputs that differ past the shown text different confirmation details", async () => {
    const bridge = await loadMcpBridge({ runtimeMode: "approval-required" });
    const hook = bridge.handlers.get("tool_call") as unknown as (
      event: { toolName: string; input: unknown },
      ctx: { ui: { confirm: (title: string, detail: string) => Promise<boolean> } },
    ) => Promise<{ block: true; reason: string } | undefined>;
    const details: string[] = [];
    const ctx = {
      ui: {
        confirm: async (_title: string, detail: string) => {
          details.push(detail);
          return true;
        },
      },
    };
    const filler = "a".repeat(4_100);
    await hook({ toolName: "bash", input: { command: filler + "\necho one" } }, ctx);
    await hook({ toolName: "bash", input: { command: filler + "\necho two" } }, ctx);
    await hook({ toolName: "bash", input: { command: "ls" } }, ctx);
    const [first, second, short] = details;
    assert.equal(first!.slice(0, 4_000), second!.slice(0, 4_000));
    assert.notEqual(first, second);
    assert.match(first!, /\n\.\.\. \d+ more characters not shown \(sha256 [0-9a-f]{64}\)$/);
    assert.equal(short, JSON.stringify({ command: "ls" }, null, 2));
  });
});

async function loadRequestHook() {
  const handlers = new Map<string, RequestHook>();
  const commands = new Map<string, CommandHandler>();
  const source = NodeModule.stripTypeScriptTypes(
    PI_PRISMUX_MCP_EXTENSION_SOURCE.replace(/^import .*;$/gm, "").replace(
      "export default async function",
      "async function",
    ),
  );
  await NodeVM.runInNewContext(`${source}\nprismuxMcpExtension(pi)`, {
    process: { env: {} },
    pi: {
      on: (name: string, handler: RequestHook) => handlers.set(name, handler),
      registerCommand: (name: string, options: { handler: CommandHandler }) =>
        commands.set(name, options.handler),
    },
  });
  const hook = handlers.get("before_provider_request");
  const setServiceTier = commands.get(PI_PRISMUX_SERVICE_TIER_COMMAND);
  assert.isDefined(hook);
  assert.isDefined(setServiceTier);
  return Object.assign(hook!, { setServiceTier: setServiceTier! });
}

describe("Pi service tier", () => {
  it("sends only a tier the active model advertises, until Standard clears it", async () => {
    const hook = await loadRequestHook();
    const sol = {
      provider: "columbia-codex",
      serviceTiers: [{ id: "priority" }, { id: "ultrafast" }],
    };
    const payload = { model: "gpt-6.1-sol", reasoning: { effort: "high" } };
    assert.isUndefined(hook({ payload }, { model: sol }));

    await hook.setServiceTier("priority");
    assert.deepEqual(hook({ payload }, { model: sol }), { ...payload, service_tier: "priority" });

    await hook.setServiceTier("ultrafast");
    assert.equal(hook({ payload }, { model: sol })?.service_tier, "ultrafast");
    const fastOnly = { provider: "columbia-codex", serviceTiers: [{ id: "priority" }] };
    assert.isUndefined(hook({ payload }, { model: fastOnly }));
    assert.isUndefined(hook({ payload }, { model: { provider: "anthropic" } }));

    await hook.setServiceTier("");
    assert.isUndefined(hook({ payload }, { model: sol }));
  });
});

describe("Pi upstream output-budget workaround", () => {
  it.each(["max_tokens", "max_completion_tokens"])(
    "caps %s without changing the conversation or tools",
    async (key) => {
      const hook = await loadRequestHook();
      const payload = {
        model: "moonshotai/kimi-k2.6",
        messages: [{ role: "user", content: "hello" }],
        tools: [{ type: "function", function: { name: "read" } }],
        [key]: 231_969,
      };
      const result = hook({ payload }, { model: { provider: "openrouter" } });
      assert.equal(result?.[key], 32_768);
      assert.strictEqual(result?.messages, payload.messages);
      assert.strictEqual(result?.tools, payload.tools);
      assert.equal(result?.model, payload.model);
      assert.equal(payload[key], 231_969);
    },
  );

  it("preserves smaller budgets and other providers' payloads", async () => {
    const hook = await loadRequestHook();
    for (const payload of [{ max_tokens: 8192 }, { max_completion_tokens: 32_768 }, {}, null]) {
      assert.isUndefined(hook({ payload }, { model: { provider: "openrouter" } }));
    }
    assert.isUndefined(
      hook({ payload: { max_tokens: 231_969 } }, { model: { provider: "anthropic" } }),
    );
  });
});

async function loadInputHook(commands: ReadonlyArray<SkillCommand>) {
  const handlers = await loadHooks(commands);
  const hook = handlers.get("input");
  assert.isDefined(hook);
  return hook as InputHook;
}

describe("Pi skill references", () => {
  it("loads every selected skill once while preserving inline prose, whitespace, and images", async () => {
    const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pi-skill-mentions-"));
    try {
      const alpha = NodePath.join(directory, "alpha.md");
      const beta = NodePath.join(directory, "beta.md");
      await NodeFSP.writeFile(alpha, "ALPHA_INSTRUCTIONS");
      await NodeFSP.writeFile(beta, "BETA_INSTRUCTIONS");
      const hook = await loadInputHook([
        { name: "skill:alpha", source: "skill", sourceInfo: { path: alpha } },
        { name: "skill:beta", source: "skill", sourceInfo: { path: beta } },
      ]);
      const text =
        "Please use the $alpha philosophy, then $beta and $alpha\n```ts\n  const x = 1;\n```";
      const images = [{ type: "image", data: "fixture" }];
      const result = await hook({ text, images }, { ui: { notify: assert.fail } });
      assert.equal(result?.action, "transform");
      assert.isTrue(result?.text.startsWith(text + "\n\n"));
      assert.equal(result?.text.split("ALPHA_INSTRUCTIONS").length, 2);
      assert.equal(result?.text.split("BETA_INSTRUCTIONS").length, 2);
      assert.include(result?.text ?? "", `References are relative to ${directory}.`);
      assert.strictEqual(result?.images, images);
    } finally {
      await NodeFSP.rm(directory, { recursive: true });
    }
  });

  it("leaves unknown references and native skill commands for Pi", async () => {
    const hook = await loadInputHook([
      { name: "skill:alpha", source: "skill", sourceInfo: { path: "/unused" } },
    ]);
    for (const text of [
      "Explain $HOME",
      "/skill:alpha use $alpha",
      "Hello",
      "$missing",
      "Use $alpha, then continue",
      "Use ($alpha)",
    ]) {
      assert.isUndefined(await hook({ text }, { ui: { notify: assert.fail } }));
    }
  });

  it("loads additional chips without duplicating a leading native skill", async () => {
    const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pi-skill-mentions-"));
    try {
      const path = NodePath.join(directory, "beta.md");
      await NodeFSP.writeFile(path, "BETA_INSTRUCTIONS");
      const hook = await loadInputHook([
        { name: "skill:alpha", source: "skill", sourceInfo: { path: "/unused" } },
        { name: "skill:beta", source: "skill", sourceInfo: { path } },
      ]);
      const text = "/skill:alpha use $alpha and $beta";
      const result = await hook({ text }, { ui: { notify: assert.fail } });
      assert.isTrue(result?.text.startsWith(text + "\n\n"));
      assert.notInclude(result?.text ?? "", '<skill name="alpha"');
      assert.include(result?.text ?? "", "BETA_INSTRUCTIONS");
    } finally {
      await NodeFSP.rm(directory, { recursive: true });
    }
  });

  it("reports an unreadable skill without deleting its reference or other selected instructions", async () => {
    const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pi-skill-mentions-"));
    try {
      const path = NodePath.join(directory, "readable.md");
      await NodeFSP.writeFile(path, "READABLE_INSTRUCTIONS");
      const hook = await loadInputHook([
        {
          name: "skill:missing",
          source: "skill",
          sourceInfo: { path: NodePath.join(directory, "missing.md") },
        },
        { name: "skill:readable", source: "skill", sourceInfo: { path } },
      ]);
      const notices: string[] = [];
      const text = "Use $missing and $readable";
      const result = await hook(
        { text },
        {
          ui: {
            notify: (message) => {
              notices.push(message);
            },
          },
        },
      );
      assert.isTrue(result?.text.startsWith(text + "\n\n"));
      assert.include(result?.text ?? "", "READABLE_INSTRUCTIONS");
      assert.equal(notices.length, 1);
      assert.include(notices[0] ?? "", "Could not load skill missing");
    } finally {
      await NodeFSP.rm(directory, { recursive: true });
    }
  });
});

describe("Pi latency optimization: historical image pruning and oversized image downscaling", () => {
  type ContextHook = (
    event: {
      messages: Array<{
        role: string;
        content:
          | string
          | Array<{
              type: string;
              text?: string;
              data?: string;
              mimeType?: string;
            }>;
      }>;
    },
    ctx: unknown,
  ) =>
    | Promise<{ messages: Array<Record<string, unknown>> } | undefined>
    | { messages: Array<Record<string, unknown>> }
    | undefined;

  type ToolResultHook = (
    event: {
      toolName?: string;
      content?: Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
      structuredContent?: unknown;
    },
    ctx: unknown,
  ) => Promise<
    { content?: Array<Record<string, unknown>>; structuredContent?: unknown } | undefined
  >;

  async function loadLatencyHooks(
    resizer?: (
      bytes: Uint8Array,
      mimeType: string,
      options?: Record<string, unknown>,
    ) => Promise<{ data: string; mimeType: string; wasResized: boolean } | null>,
  ) {
    const handlers = new Map<string, unknown>();
    const source = NodeModule.stripTypeScriptTypes(
      PI_PRISMUX_MCP_EXTENSION_SOURCE.replace(/^import .*;$/gm, "").replace(
        "export default async function",
        "async function",
      ),
    );
    await NodeVM.runInNewContext(`${source}\nprismuxMcpExtension(pi)`, {
      Buffer,
      Uint8Array,
      process: { env: {}, argv: [] },
      NodeFSP,
      NodePath,
      stripFrontmatter: (content: string) => content,
      ...(resizer ? { __prismuxPiResizeImage: resizer } : {}),
      pi: {
        on: (name: string, handler: unknown) => handlers.set(name, handler),
        registerCommand: () => {},
        getCommands: () => [],
      },
    });
    return handlers;
  }

  it("prunes historical images older than the last 2 user turns once cumulative image payload exceeds 1.6MB while keeping recent images and small sessions untouched", async () => {
    const handlers = await loadLatencyHooks();
    const contextHook = handlers.get("context") as ContextHook | undefined;
    assert.isDefined(
      contextHook,
      "Extension must register a 'context' hook to prune ancient image replays",
    );

    // 1. Small session (< 1.6MB total images) is untouched for 100% prompt cache preservation.
    const smallMessages = [
      {
        role: "user",
        content: [
          { type: "text", text: "Turn 1" },
          { type: "image", data: "A".repeat(200_000), mimeType: "image/png" },
        ],
      },
      { role: "assistant", content: [{ type: "text", text: "Ack 1" }] },
      { role: "user", content: [{ type: "text", text: "Turn 2" }] },
      { role: "assistant", content: [{ type: "text", text: "Ack 2" }] },
      { role: "user", content: [{ type: "text", text: "Turn 3" }] },
    ];
    assert.isUndefined(await contextHook!({ messages: smallMessages }, {}));

    // 2. Heavy session (e.g., multi-MB old user & toolResult screenshots) prunes older turns
    //    deterministically while preserving the latest 2 user turns' images.
    const bigOldImg = "O".repeat(1_200_000);
    const bigToolImg = "T".repeat(1_200_000);
    const recentImg = "R".repeat(300_000);
    const heavyMessages = [
      {
        role: "user",
        content: [
          { type: "text", text: "Old turn 1 with screenshot" },
          { type: "image", data: bigOldImg, mimeType: "image/png" },
        ],
      },
      {
        role: "toolResult",
        content: [
          { type: "text", text: "Read screenshot.png" },
          { type: "image", data: bigToolImg, mimeType: "image/png" },
        ],
      },
      { role: "assistant", content: [{ type: "text", text: "Saw old image" }] },
      {
        role: "user",
        content: [
          { type: "text", text: "Recent turn 2 with fresh image" },
          { type: "image", data: recentImg, mimeType: "image/jpeg" },
        ],
      },
      { role: "assistant", content: [{ type: "text", text: "Ack 2" }] },
      { role: "user", content: [{ type: "text", text: "Latest turn 3 text" }] },
    ];

    const pruned = await contextHook!({ messages: heavyMessages }, {});
    assert.isDefined(pruned);
    const out = pruned!.messages as Array<{
      role: string;
      content: Array<{ type: string; text?: string; data?: string }>;
    }>;
    assert.equal(out.length, heavyMessages.length);
    // Old user image & old toolResult image replaced by deterministic text placeholder
    assert.equal(out[0]!.content[1]!.type, "text");
    assert.include(out[0]!.content[1]!.text ?? "", "Earlier image omitted");
    assert.equal(out[1]!.content[1]!.type, "text");
    assert.include(out[1]!.content[1]!.text ?? "", "Earlier image omitted");
    // Recent user turn (within last 2 user turns) keeps its image intact!
    assert.equal(out[3]!.content[1]!.type, "image");
    assert.equal(out[3]!.content[1]!.data, recentImg);

    // 3. Sticky watermark stability: appending follow-up text-only turns MUST NOT shift the
    //    watermark forward or alter out[3]'s preserved image, keeping the KV cache append-only.
    const followUpMessages = [
      ...heavyMessages,
      { role: "assistant", content: [{ type: "text", text: "Ack 3" }] },
      { role: "user", content: [{ type: "text", text: "Follow-up text turn 4" }] },
      { role: "assistant", content: [{ type: "text", text: "Ack 4" }] },
      { role: "user", content: [{ type: "text", text: "Follow-up text turn 5" }] },
    ];
    const followUpPruned = await contextHook!({ messages: followUpMessages }, {});
    assert.isDefined(followUpPruned);
    const followUpOut = followUpPruned!.messages as Array<{
      role: string;
      content: Array<{ type: string; text?: string; data?: string }>;
    }>;
    assert.equal(followUpOut[0]!.content[1]!.type, "text");
    assert.equal(followUpOut[1]!.content[1]!.type, "text");
    // Turn 2's image MUST stay untouched even though it is now 3+ user turns back!
    assert.equal(followUpOut[3]!.content[1]!.type, "image");
    assert.equal(followUpOut[3]!.content[1]!.data, recentImg);

    // 4. Branch / compaction reset: switching to a fresh session with small images resets
    //    the sticky watermark so new session images are never falsely pruned.
    const freshSmallSession = [
      {
        role: "user",
        content: [
          { type: "text", text: "New branched session turn 1" },
          { type: "image", data: recentImg, mimeType: "image/jpeg" },
        ],
      },
      { role: "assistant", content: [{ type: "text", text: "Hello new branch" }] },
    ];
    const freshRes = await contextHook!({ messages: freshSmallSession }, {});
    assert.isUndefined(freshRes);
  });

  it("downscales oversized newly attached input images and tool_result images via Pi's resizer while preserving structuredContent", async () => {
    let resizeCalls = 0;
    const handlers = await loadLatencyHooks(async (_bytes, _mimeType, opts) => {
      resizeCalls += 1;
      assert.equal(opts?.maxWidth, 1568);
      assert.equal(opts?.maxBytes, 400_000);
      return { data: "COMPRESSED_SMALL_JPEG", mimeType: "image/jpeg", wasResized: true };
    });

    const inputHook = handlers.get("input") as InputHook;
    const oversizedBase64 = "X".repeat(700_000);
    const inputRes = await inputHook(
      {
        text: "看看这张4K截图",
        images: [{ type: "image", data: oversizedBase64, mimeType: "image/png" }],
      },
      { ui: { notify: assert.fail } },
    );
    assert.equal(inputRes?.action, "transform");
    assert.equal(inputRes?.text, "看看这张4K截图");
    assert.deepEqual(inputRes?.images, [
      { type: "image", data: "COMPRESSED_SMALL_JPEG", mimeType: "image/jpeg" },
    ]);

    const toolResultHook = handlers.get("tool_result") as ToolResultHook | undefined;
    assert.isDefined(
      toolResultHook,
      "Extension must register a 'tool_result' hook for oversized tool images",
    );
    const structured = { meta: "preserve-me" };
    const toolRes = await toolResultHook!(
      {
        toolName: "read",
        content: [
          { type: "text", text: "Read photo.png" },
          { type: "image", data: oversizedBase64, mimeType: "image/png" },
        ],
        structuredContent: structured,
      },
      {},
    );
    assert.isDefined(toolRes);
    assert.deepEqual(toolRes?.content, [
      { type: "text", text: "Read photo.png" },
      { type: "image", data: "COMPRESSED_SMALL_JPEG", mimeType: "image/jpeg" },
    ]);
    assert.strictEqual(toolRes?.structuredContent, structured);
    assert.equal(resizeCalls, 2);
  });
});
