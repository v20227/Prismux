import {
  DEFAULT_CLIENT_SETTINGS,
  ProviderDriverKind,
  ProviderInstanceId,
  type ModelSelection,
} from "@prismux/core-contracts";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { __setClientSettingsForTests } from "../../hooks/useSettings";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { ProviderModelPicker } from "./ProviderModelPicker";

it("keeps each registry image when adding a model from another ACP agent", async () => {
  const icons = [
    "https://cdn.agentclientprotocol.com/registry/icons/picker-explicit.svg",
    "https://cdn.agentclientprotocol.com/registry/v1/latest/picker-by-id.svg",
  ];
  const cache = await caches.open("prismux-acp-registry-icons-v1");
  await using _cachedIcons = {
    async [Symbol.asyncDispose]() {
      await Promise.all(icons.map((url) => cache.delete(url)));
    },
  };
  for (const [index, url] of icons.entries()) {
    await cache.put(
      url,
      new Response(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${11 + index * 6}" height="10"><path d="M0 0h10v10H0z"/></svg>`,
        { headers: { "content-type": "image/svg+xml" } },
      ),
    );
  }
  const entries = deriveProviderInstanceEntries(
    ["First", "Second"].map((name) => ({
      instanceId: ProviderInstanceId.make(name.toLowerCase()),
      driver: ProviderDriverKind.make("acpRegistry"),
      displayName: `${name} agent`,
      enabled: true,
      installed: true,
      version: null,
      status: "ready" as const,
      auth: { status: "authenticated" as const },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: [
        { slug: name.toLowerCase(), name: `${name} model`, isCustom: false, capabilities: {} },
      ],
      slashCommands: [],
      skills: [],
    })),
  ).map((entry, index) => ({
    ...entry,
    ...(index === 0 ? { acpRegistryIconUrl: icons[0] } : { acpRegistryAgentId: "picker-by-id" }),
  }));
  const first = { instanceId: entries[0]!.instanceId, model: "first" };
  const options = new Map(entries.map((entry) => [entry.instanceId, entry.models]));

  function Picker() {
    const [selection, setSelection] = useState<ReadonlyArray<ModelSelection>>([first]);
    return (
      <ProviderModelPicker
        environmentId={null}
        activeInstanceId={first.instanceId}
        model={first.model}
        {...(selection.length > 1 ? { selectedModels: selection } : {})}
        lockedProvider={null}
        instanceEntries={entries}
        modelOptionsByInstance={options}
        onToggleModel={(instanceId, model) => setSelection([...selection, { instanceId, model }])}
        onInstanceModelChange={(instanceId, model) => setSelection([{ instanceId, model }])}
      />
    );
  }

  await using screen = await render(<Picker />);
  const imageWidths = () =>
    Array.from(
      screen.container.querySelectorAll<HTMLImageElement>("[data-chat-provider-model-picker] img"),
      (image) => image.naturalWidth,
    );
  await vi.waitFor(() => expect(imageWidths()).toEqual([11]));
  await screen.getByRole("button", { name: "First model", exact: true }).click();
  await page.getByRole("button", { name: "Second agent", exact: true }).click();
  await userEvent.keyboard("{Shift>}");
  try {
    await page.getByRole("option", { name: /Second model/ }).click();
  } finally {
    await userEvent.keyboard("{/Shift}");
  }
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(imageWidths()).toEqual([11, 17]));
});

it("keeps a docked picker open after a pick and hands focus to that model's effort", async () => {
  const instanceId = ProviderInstanceId.make("codex");
  const entries = deriveProviderInstanceEntries([
    {
      instanceId,
      driver: ProviderDriverKind.make("codex"),
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: [],
      slashCommands: [],
      skills: [],
    },
  ]);
  const options = new Map([
    [
      instanceId,
      [
        { slug: "original", name: "Original model" },
        { slug: "second", name: "Second model" },
        { slug: "plain", name: "Plain model" },
      ],
    ],
  ]);
  // The last level is the selected one; "plain" has no effort to pick.
  const levels: Record<string, ReadonlyArray<string>> = {
    original: ["Low", "High"],
    second: ["Medium"],
    plain: [],
  };

  function Picker() {
    const [model, setModel] = useState("original");
    return (
      <ProviderModelPicker
        environmentId={null}
        activeInstanceId={instanceId}
        model={model}
        lockedProvider={null}
        instanceEntries={entries}
        modelOptionsByInstance={options}
        triggerAriaLabel="Choose model"
        onInstanceModelChange={(_, selected) => setModel(selected)}
        effortColumn={(levels[model] ?? []).map((level, index, all) => (
          <button
            key={level}
            type="button"
            role="radio"
            aria-checked={index === all.length - 1}
            data-effort-row
            data-effort-level
          >
            {level}
          </button>
        ))}
      />
    );
  }

  await using screen = await render(<Picker />);
  await screen.getByRole("button", { name: "Choose model" }).click();
  const search = page.getByPlaceholder("Search models...");
  await expect.element(search).toHaveFocus();
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(page.getByRole("radio", { name: "High" })).toHaveFocus();
  await userEvent.keyboard("{ArrowLeft}");
  await expect.element(search).toHaveFocus();

  await page.getByRole("option", { name: /Second model/ }).click();
  await expect.element(page.getByRole("radio", { name: "Medium" })).toHaveFocus();

  await page.getByRole("option", { name: /Plain model/ }).click();
  await page.getByRole("option", { name: /Second model/ }).click();
  await expect.element(page.getByRole("radio", { name: "Medium" })).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(search).not.toBeInTheDocument();
});

it("lists a model reported twice by one provider once with zero shortcut badges", async () => {
  const instanceId = ProviderInstanceId.make("claude");
  const entries = deriveProviderInstanceEntries([
    {
      instanceId,
      driver: ProviderDriverKind.make("claudeAgent"),
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: [],
      slashCommands: [],
      skills: [],
    },
  ]);
  const options = new Map([
    [
      instanceId,
      ["a", "b", "c", "c", "d", "d"].map((slug) => ({
        slug,
        name: `Model ${slug.toUpperCase()}`,
      })),
    ],
  ]);

  await using screen = await render(
    <ProviderModelPicker
      environmentId={null}
      activeInstanceId={instanceId}
      model="a"
      lockedProvider={null}
      instanceEntries={entries}
      modelOptionsByInstance={options}
      triggerAriaLabel="Choose model"
      onInstanceModelChange={() => {}}
    />,
  );
  await screen.getByRole("button", { name: "Choose model" }).click();
  await expect.element(page.getByRole("option", { name: /Model A/ })).toBeVisible();
  await vi.waitFor(() =>
    expect(
      page
        .getByRole("option")
        .elements()
        .map((row) => [row.textContent?.match(/Model [A-Z]/)?.[0], row.querySelector("kbd")]),
    ).toEqual([
      ["Model A", null],
      ["Model B", null],
      ["Model C", null],
      ["Model D", null],
    ]),
  );
});

it("opens on the active provider when every favorite belongs to a disabled provider", async () => {
  const entries = deriveProviderInstanceEntries(
    ["Codex", "Claude"].map((name) => ({
      instanceId: ProviderInstanceId.make(name.toLowerCase()),
      driver: ProviderDriverKind.make(name.toLowerCase()),
      enabled: name === "Codex",
      installed: true,
      version: null,
      status: "ready" as const,
      auth: { status: "authenticated" as const },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: [
        { slug: name.toLowerCase(), name: `${name} model`, isCustom: false, capabilities: {} },
      ],
      slashCommands: [],
      skills: [],
    })),
  );
  const [codex, claude] = entries;
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    favorites: [{ provider: claude!.instanceId, model: "claude" }],
  });
  using _settings = {
    [Symbol.dispose]: () => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS),
  };

  await using screen = await render(
    <ProviderModelPicker
      environmentId={null}
      activeInstanceId={codex!.instanceId}
      model="codex"
      lockedProvider={null}
      instanceEntries={entries}
      modelOptionsByInstance={new Map(entries.map((entry) => [entry.instanceId, entry.models]))}
      triggerAriaLabel="Choose model"
      onInstanceModelChange={() => {}}
    />,
  );
  await screen.getByRole("button", { name: "Choose model" }).click();
  await expect.element(page.getByRole("option", { name: /Codex model/ })).toBeVisible();
});

it("keeps the touch keyboard down while choosing a provider", async () => {
  const entries = deriveProviderInstanceEntries(
    ["Codex", "Claude"].map((name) => ({
      instanceId: ProviderInstanceId.make(name.toLowerCase()),
      driver: ProviderDriverKind.make(name.toLowerCase()),
      enabled: true,
      installed: true,
      version: null,
      status: "ready" as const,
      auth: { status: "authenticated" as const },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: [
        { slug: name.toLowerCase(), name: `${name} model`, isCustom: false, capabilities: {} },
      ],
      slashCommands: [],
      skills: [],
    })),
  );
  const [codex] = entries;
  const matchMedia = window.matchMedia.bind(window);
  using _touch = vi.spyOn(window, "matchMedia").mockImplementation((query) =>
    query === "(pointer: coarse)"
      ? ({
          matches: true,
          media: query,
          onchange: null,
          addEventListener: () => {},
          removeEventListener: () => {},
          addListener: () => {},
          removeListener: () => {},
          dispatchEvent: () => false,
        } as MediaQueryList)
      : matchMedia(query),
  );

  await using screen = await render(
    <ProviderModelPicker
      environmentId={null}
      activeInstanceId={codex!.instanceId}
      model="codex"
      lockedProvider={null}
      instanceEntries={entries}
      modelOptionsByInstance={new Map(entries.map((entry) => [entry.instanceId, entry.models]))}
      triggerAriaLabel="Choose model"
      onInstanceModelChange={() => {}}
    />,
  );
  await screen.getByRole("button", { name: "Choose model" }).click();
  const search = page.getByPlaceholder("Search models...");
  const popup = search.element().closest('[data-slot="popover-popup"]');
  await vi.waitFor(() => expect(document.activeElement).toBe(popup));

  await page.getByRole("button", { name: /^Claude/ }).click();
  await expect.element(page.getByRole("option", { name: /Claude model/ })).toBeVisible();
  await expect.element(search).not.toHaveFocus();
});

it("renders unified cross-harness continuous list with Harness dividers, vendor logos (incl. Orchestrator->Antigravity), bidirectional left rail sync, fixed 5-row height, and zero-whitespace Pi tail anchoring", async () => {
  await page.viewport(1280, 900);
  const codexId = ProviderInstanceId.make("codex");
  const agyId = ProviderInstanceId.make("antigravity");
  const claudeId = ProviderInstanceId.make("claude");
  const piId = ProviderInstanceId.make("pi");
  const entries = deriveProviderInstanceEntries([
    {
      instanceId: codexId,
      driver: ProviderDriverKind.make("codex"),
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: [],
      slashCommands: [],
      skills: [],
    },
    {
      instanceId: agyId,
      driver: ProviderDriverKind.make("antigravity"),
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: [],
      slashCommands: [],
      skills: [],
    },
    {
      instanceId: claudeId,
      driver: ProviderDriverKind.make("claudeAgent"),
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: [],
      slashCommands: [],
      skills: [],
    },
    {
      instanceId: piId,
      driver: ProviderDriverKind.make("pi"),
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: [],
      slashCommands: [],
      skills: [],
    },
  ]);

  const codexModels = Array.from({ length: 6 }, (_, index) => ({
    slug: `gpt-6-${index + 1}`,
    name: `GPT 6.${index + 1}`,
    subProvider: "OpenAI",
  }));
  const agyModels = [
    { slug: "orchestrator-neon", name: "Orchestrator (Neon)" },
    { slug: "gemini-3-pro", name: "Gemini 3 Pro" },
    { slug: "claude-sonnet-4-6", name: "Claude Sonnet 4.6" },
  ];
  const claudeModels = [
    { slug: "claude-opus-5", name: "Claude Opus 5" },
    { slug: "claude-haiku-5", name: "Claude Haiku 5" },
  ];
  const piModels = [
    { slug: "deepseek-v4", name: "DeepSeek V4" },
    { slug: "qwen-3-max", name: "Qwen 3 Max" },
    { slug: "pi-custom", name: "Pi Local" },
  ];
  const options = new Map([
    [codexId, codexModels],
    [agyId, agyModels],
    [claudeId, claudeModels],
    [piId, piModels],
  ]);

  await using screen = await render(
    <ProviderModelPicker
      environmentId={null}
      activeInstanceId={codexId}
      model="gpt-6-1"
      lockedProvider={null}
      instanceEntries={entries}
      modelOptionsByInstance={options}
      triggerAriaLabel="Choose model"
      onInstanceModelChange={() => {}}
      unifiedFooter={
        <div data-testid="dsh-effort-footer">
          <div role="slider" aria-label="Reasoning effort" />
          <button type="button" data-composer-fast-mode-toggle="true">
            Fast
          </button>
        </div>
      }
    />,
  );

  await screen.getByRole("button", { name: "Choose model" }).click();
  await expect.element(page.getByRole("option", { name: /GPT 6\.1\b/ })).toBeVisible();

  // Unified continuous list shows all 4 Harnesses with sleek divider headers
  const dividers = document.querySelectorAll<HTMLElement>("[data-model-picker-harness-divider]");
  expect(dividers.length).toBe(4);
  expect(document.querySelector('[data-model-picker-sidebar="true"]')).not.toBeNull();
  expect(document.querySelector('[data-model-picker-agent-switcher-list="true"]')).not.toBeNull();
  await expect.element(page.getByTestId("dsh-effort-footer")).toBeVisible();

  // Vendor brand logos on every row (Orchestrator -> Antigravity, Gemini -> Gemini, Claude -> Claude)
  const orchestratorRow = page.getByRole("option", { name: /Orchestrator \(Neon\)/ }).element();
  expect(orchestratorRow.querySelector('[data-agent-brand="antigravity"]')).not.toBeNull();
  const geminiRow = page.getByRole("option", { name: /Gemini 3 Pro/ }).element();
  expect(geminiRow.querySelector('[data-agent-brand="gemini"]')).not.toBeNull();
  const claudeRow = page.getByRole("option", { name: /Claude Opus 5/ }).element();
  expect(claudeRow.querySelector('[data-agent-brand="claude-code"]')).not.toBeNull();
  expect(document.querySelectorAll('[data-model-picker-content="true"] kbd').length).toBe(0);

  // Fixed 5-row list viewport height stays invariant across harness switches
  const scrollEl = document.querySelector<HTMLElement>(
    '[data-model-picker-scroll-viewport="true"]',
  );
  expect(scrollEl).not.toBeNull();
  const initialHeight = scrollEl!.getBoundingClientRect().height;
  expect(initialHeight).toBeGreaterThanOrEqual(185);
  expect(initialHeight).toBeLessThanOrEqual(215);

  // Clicking short tail Harness Pi (3 models) clamps to maxScrollTop (zero trailing blank whitespace!)
  await page.getByRole("button", { name: "Pi" }).click();
  await vi.waitFor(() => {
    const maxScrollTop = Math.max(0, scrollEl!.scrollHeight - scrollEl!.clientHeight);
    expect(Math.abs(scrollEl!.scrollTop - maxScrollTop)).toBeLessThanOrEqual(2);
    expect(
      document
        .querySelector<HTMLButtonElement>('[data-model-picker-agent-chip="pi"]')
        ?.getAttribute("aria-pressed"),
    ).toBe("true");
  });
  expect(Math.abs(scrollEl!.getBoundingClientRect().height - initialHeight)).toBeLessThanOrEqual(1);

  // Clicking Antigravity anchors its divider near top and highlights Antigravity on left rail
  await page.getByRole("button", { name: "Antigravity" }).click();
  await vi.waitFor(() => {
    expect(
      document
        .querySelector<HTMLButtonElement>('[data-model-picker-agent-chip="antigravity"]')
        ?.getAttribute("aria-pressed"),
    ).toBe("true");
  });

  // Search works across enabled Harnesses cleanly
  const search = page.getByPlaceholder("Search models...");
  await search.fill("Orchestrator");
  await expect.element(page.getByRole("option", { name: /Orchestrator \(Neon\)/ })).toBeVisible();
  await expect.element(page.getByRole("option", { name: /GPT 6\.1\b/ })).not.toBeInTheDocument();
});

it("aligns a composer-owned model picker popup flush with the composer inner card left edge", async () => {
  await page.viewport(1280, 900);
  const codexId = ProviderInstanceId.make("codex");
  const entries = deriveProviderInstanceEntries([
    {
      instanceId: codexId,
      driver: ProviderDriverKind.make("codex"),
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: [],
      slashCommands: [],
      skills: [],
    },
  ]);
  const options = new Map([[codexId, [{ slug: "gpt-5.4", name: "GPT-5.4" }]]]);

  await using screen = await render(
    <div style={{ paddingLeft: "280px", paddingTop: "420px", width: "1000px" }}>
      <div data-pmx-composer-layout="agy" style={{ padding: "4px", width: "680px" }}>
        <div
          data-pmx-composer-inner-card="1"
          data-chat-composer-surface="true"
          style={{ padding: "8px 10px" }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "4px" }}>
            <button type="button" style={{ width: "32px", height: "28px" }}>
              +
            </button>
            <ProviderModelPicker
              environmentId={null}
              activeInstanceId={codexId}
              model="gpt-5.4"
              lockedProvider={null}
              instanceEntries={entries}
              modelOptionsByInstance={options}
              isComposerOwned
              popupAlign="end"
              triggerAriaLabel="Choose model"
              onInstanceModelChange={() => {}}
              unifiedFooter={<div data-testid="effort-footer">Effort</div>}
            />
          </div>
        </div>
      </div>
    </div>,
  );

  await screen.getByRole("button", { name: "Choose model" }).click();
  await expect.element(page.getByTestId("effort-footer")).toBeVisible();

  const innerCard = screen.container.querySelector<HTMLElement>(
    '[data-pmx-composer-inner-card="1"]',
  );
  const popup = document.querySelector<HTMLElement>('[data-slot="popover-popup"]');
  expect(innerCard).not.toBeNull();
  expect(popup).not.toBeNull();
  expect(popup?.getAttribute("data-align")).toBe("start");
  await vi.waitFor(() => {
    const delta = Math.abs(
      popup!.getBoundingClientRect().left - innerCard!.getBoundingClientRect().left,
    );
    expect(delta).toBeLessThanOrEqual(2);
  });
});
