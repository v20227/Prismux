import { assert, describe, expect, it } from "vite-plus/test";
import type { ResolvedKeybindingsConfig } from "@prismux/core-contracts";
import {
  DEFAULT_RESOLVED_KEYBINDINGS,
  compileResolvedKeybindingsConfig,
  parseKeybindingShortcut,
} from "@prismux/core-shared/keybindings";

import { resolveShortcutCommand } from "../../keybindings";

import {
  buildKeybindingRows,
  buildWhenVariableOptions,
  commandLabel,
  filterKeybindingRows,
  groupKeybindingRows,
  keybindingConflictLabels,
  keybindingFromKeyboardEvent,
  parseWhenExpressionDraft,
  shortcutToKeybindingInput,
  shortcutToKeybindingParts,
  unknownWhenVariables,
  whenAstToExpression,
  whenClausesOverlap,
  withUnboundStaticKeybindingRows,
} from "./KeybindingsSettings.logic";

describe("KeybindingsSettings.logic", () => {
  it("keeps sibling row identities when a saved binding moves to the end", () => {
    const bindings = compileResolvedKeybindingsConfig([
      { command: "chat.new", key: "mod+n" },
      { command: "terminal.toggle", key: "mod+j" },
      { command: "terminal.toggle", key: "mod+k", when: "terminalFocus" },
    ]);
    const before = buildKeybindingRows(bindings);
    const after = buildKeybindingRows([
      ...bindings.slice(1),
      ...compileResolvedKeybindingsConfig([{ command: "chat.new", key: "mod+shift+n" }]),
    ]);

    expect(after.filter((row) => row.command === "terminal.toggle").map((row) => row.id)).toEqual(
      before.filter((row) => row.command === "terminal.toggle").map((row) => row.id),
    );
    expect(after.find((row) => row.command === "chat.new")?.id).not.toBe(
      before.find((row) => row.command === "chat.new")?.id,
    );
  });

  it("shares a stable editor for resolved duplicates but separates commands, shortcuts, and conditions", () => {
    const bindings = compileResolvedKeybindingsConfig([
      { command: "terminal.toggle", key: "mod+esc", when: "terminalFocus" },
      { command: "terminal.toggle", key: "mod+escape", when: "(terminalFocus)" },
      { command: "terminal.toggle", key: "mod+esc", when: "!terminalFocus" },
      { command: "terminal.toggle", key: "mod+j", when: "terminalFocus" },
      { command: "chat.new", key: "mod+esc", when: "terminalFocus" },
    ]);
    const rows = buildKeybindingRows(bindings);
    expect(rows.map(({ command, key, when }) => ({ command, key, when }))).toEqual([
      { command: "chat.new", key: "mod+esc", when: "terminalFocus" },
      { command: "terminal.toggle", key: "mod+esc", when: "terminalFocus" },
      { command: "terminal.toggle", key: "mod+esc", when: "!terminalFocus" },
      { command: "terminal.toggle", key: "mod+j", when: "terminalFocus" },
    ]);
    expect(new Set(rows.map((row) => row.id)).size).toBe(4);
    expect(rows.find((row) => row.command === "chat.new")?.conflicts).toEqual(["Terminal: Toggle"]);
    expect(buildKeybindingRows(bindings.slice(1)).map((row) => row.id)).toEqual(
      rows.map((row) => row.id),
    );
  });

  it("marks only bindings shadowed by later unconditional or matching conditions", () => {
    const bindings = compileResolvedKeybindingsConfig([
      { command: "sidebar.toggle", key: "mod+b" },
      { command: "terminal.toggle", key: "meta+b", when: "true" },
      { command: "chat.new", key: "mod+n", when: "terminalFocus" },
      { command: "terminal.new", key: "mod+n", when: "(terminalFocus)" },
      { command: "chat.new", key: "mod+j" },
      { command: "terminal.toggle", key: "mod+j", when: "terminalFocus" },
      { command: "chat.new", key: "mod+k", when: "!terminalFocus" },
      { command: "terminal.toggle", key: "mod+k", when: "terminalFocus" },
      { command: "chat.new", key: "mod+l", when: "terminalFocus" },
      { command: "terminal.toggle", key: "mod+l" },
    ]);
    const rows = buildKeybindingRows(bindings, "MacIntel");
    expect(rows.filter((row) => row.previewLabels.length === 0).map((row) => row.binding)).toEqual([
      bindings[8],
      bindings[2],
      bindings[0],
    ]);
    expect(rows.filter((row) => row.previewLabels.length > 0)).toHaveLength(7);
    const sendBindings = compileResolvedKeybindingsConfig([
      { command: "composer.sendAlternate", key: "mod+enter" },
      { command: "chat.new", key: "mod+enter" },
    ]);
    for (const sendShortcut of ["enter", "mod-enter", "mod-enter-multiline"] as const) {
      expect(
        buildKeybindingRows(sendBindings, "MacIntel", sendShortcut).find(
          (row) => row.command === "composer.sendAlternate",
        )?.previewLabels.length === 0,
      ).toBe(sendShortcut === "enter");
    }
    for (const command of ["composer.sendAlternate", "composer.sendBackground"] as const) {
      const binding = compileResolvedKeybindingsConfig([{ command, key: "mod+enter" }]);
      const labels = (mode: "enter" | "mod-enter" | "mod-enter-multiline") =>
        buildKeybindingRows(binding, "Win32", mode)[0]?.previewLabels;
      expect(labels("enter")).toEqual(["Ctrl+Enter"]);
      expect(labels("mod-enter")).toEqual(["Ctrl+Shift+Enter"]);
      expect(labels("mod-enter-multiline")).toEqual(["Ctrl+Enter", "Ctrl+Shift+Enter"]);
    }
    const shiftedBindings = compileResolvedKeybindingsConfig([
      { command: "chat.new", key: "mod+shift+enter" },
      { command: "composer.sendAlternate", key: "mod+enter" },
    ]);
    for (const sendShortcut of ["enter", "mod-enter", "mod-enter-multiline"] as const) {
      expect(
        buildKeybindingRows(shiftedBindings, "MacIntel", sendShortcut).find(
          (row) => row.command === "chat.new",
        )?.previewLabels.length === 0,
      ).toBe(sendShortcut === "mod-enter");
    }
    expect(
      buildKeybindingRows(bindings, "Win32").find((row) => row.command === "sidebar.toggle")
        ?.previewLabels.length === 0,
    ).toBe(false);
  });

  it("captures platform-specific mod shortcuts", () => {
    expect(
      keybindingFromKeyboardEvent(
        { key: "K", code: "KeyK", metaKey: true, ctrlKey: false, altKey: false, shiftKey: true },
        "MacIntel",
      ),
    ).toBe("mod+shift+k");
    expect(
      keybindingFromKeyboardEvent(
        { key: "K", code: "KeyK", metaKey: false, ctrlKey: true, altKey: false, shiftKey: true },
        "Win32",
      ),
    ).toBe("mod+shift+k");
  });

  it("waits for a key when only a modifier is pressed", () => {
    expect(
      keybindingFromKeyboardEvent(
        {
          key: "Meta",
          code: "MetaLeft",
          metaKey: true,
          ctrlKey: false,
          altKey: false,
          shiftKey: false,
        },
        "MacIntel",
      ),
    ).toBeNull();
  });

  it.each([
    ["@", "Digit2", "mod+shift+2"],
    ['"', "Digit2", "mod+shift+2"],
    ["@", "Quote", "mod+shift+'"],
  ])("captures %s at %s by physical key", (key, code, expected) => {
    expect(
      keybindingFromKeyboardEvent(
        {
          key,
          code,
          metaKey: true,
          ctrlKey: false,
          altKey: false,
          shiftKey: true,
        },
        "MacIntel",
      ),
    ).toBe(expected);
  });

  it("records layout punctuation while preserving physical Alt shortcuts; saved bindings still trigger", () => {
    for (const { key, code, altKey = false, shiftKey, expected, defaultInput } of [
      { key: "#", code: "Backslash", shiftKey: false, expected: "#", defaultInput: "\\" },
      {
        key: "'",
        code: "Backslash",
        shiftKey: true,
        expected: "shift+'",
        defaultInput: "shift+\\",
      },
      {
        key: "¡",
        code: "Digit1",
        altKey: true,
        shiftKey: false,
        expected: "alt+1",
        defaultInput: "alt+1",
      },
      {
        key: "π",
        code: "KeyP",
        altKey: true,
        shiftKey: false,
        expected: "alt+p",
        defaultInput: "alt+p",
      },
      // Dvorak Option+L and AZERTY Option+A: not the US glyph at its US key.
      {
        key: "¬",
        code: "KeyP",
        altKey: true,
        shiftKey: false,
        expected: "alt+¬",
        defaultInput: "alt+¬",
      },
      {
        key: "æ",
        code: "KeyQ",
        altKey: true,
        shiftKey: false,
        expected: "alt+æ",
        defaultInput: "alt+æ",
      },
    ]) {
      const pressed = {
        key,
        code,
        metaKey: false,
        ctrlKey: false,
        altKey,
        shiftKey,
      };
      expect(keybindingFromKeyboardEvent(pressed, "MacIntel")).toBe(defaultInput);
      const input = keybindingFromKeyboardEvent(pressed, "MacIntel", { layoutCharacter: true });
      expect(input).toBe(expected);
      assert(input);
      const shortcut = parseKeybindingShortcut(input);
      assert(shortcut);
      expect(
        resolveShortcutCommand(pressed, [{ command: "chat.new", shortcut }], {
          platform: "MacIntel",
        }),
      ).toBe("chat.new");
    }
  });

  it("captures Latin layout keys instead of their punctuation position", () => {
    expect(
      keybindingFromKeyboardEvent(
        {
          key: "m",
          code: "Semicolon",
          metaKey: true,
          ctrlKey: false,
          altKey: false,
          shiftKey: false,
        },
        "MacIntel",
      ),
    ).toBe("mod+m");
  });

  it("keeps a literal plus key as its own part", () => {
    expect(shortcutToKeybindingParts(parseKeybindingShortcut("mod++")!)).toEqual(["mod", "+"]);
    expect(shortcutToKeybindingParts(parseKeybindingShortcut("mod+shift++")!)).toEqual([
      "mod",
      "shift",
      "+",
    ]);
  });

  it("serializes shortcuts and when expressions for upserts", () => {
    expect(
      shortcutToKeybindingInput({
        key: " ",
        modKey: true,
        metaKey: false,
        ctrlKey: false,
        altKey: true,
        shiftKey: false,
      }),
    ).toBe("mod+alt+space");

    expect(
      whenAstToExpression({
        type: "and",
        left: { type: "identifier", name: "editorFocus" },
        right: {
          type: "not",
          node: { type: "identifier", name: "terminalFocus" },
        },
      }),
    ).toBe("editorFocus && !terminalFocus");

    expect(parseWhenExpressionDraft("editorFocus && (!terminalFocus || modelPickerOpen)")).toEqual({
      ok: true,
      value: {
        type: "and",
        left: { type: "identifier", name: "editorFocus" },
        right: {
          type: "or",
          left: {
            type: "not",
            node: { type: "identifier", name: "terminalFocus" },
          },
          right: { type: "identifier", name: "modelPickerOpen" },
        },
      },
    });
    const previewOpenDraft = parseWhenExpressionDraft("previewOpen && !previewFocus");
    assert(previewOpenDraft.ok);
    expect(unknownWhenVariables(previewOpenDraft.value)).toEqual([]);
    expect(buildWhenVariableOptions()).toContain("previewOpen");
    expect(parseWhenExpressionDraft("editorFocus &&")).toEqual({
      ok: false,
      message: "Use variables with !, &&, ||, and parentheses.",
    });

    expect(parseWhenExpressionDraft("!(terminalFocus || modelPickerOpen)")).toEqual({
      ok: true,
      value: {
        type: "not",
        node: {
          type: "or",
          left: { type: "identifier", name: "terminalFocus" },
          right: { type: "identifier", name: "modelPickerOpen" },
        },
      },
    });
  });

  it("reports conflicting shortcuts that share an active when context", () => {
    const rows = buildKeybindingRows([
      {
        command: "chat.new",
        shortcut: {
          key: "n",
          modKey: true,
          metaKey: false,
          ctrlKey: false,
          altKey: false,
          shiftKey: false,
        },
        whenAst: {
          type: "not",
          node: { type: "identifier", name: "terminalFocus" },
        },
      },
      {
        command: "chat.newLocal",
        shortcut: {
          key: "n",
          modKey: true,
          metaKey: false,
          ctrlKey: false,
          altKey: false,
          shiftKey: false,
        },
        whenAst: {
          type: "not",
          node: { type: "identifier", name: "terminalFocus" },
        },
      },
    ] satisfies ResolvedKeybindingsConfig);

    expect(rows[0]?.conflicts).toEqual(["Chat: New Local"]);
    const disabledRows = buildKeybindingRows([
      rows[0]!.binding!,
      { ...rows[1]!.binding!, whenAst: { type: "identifier", name: "false" } },
    ]);
    expect(disabledRows.find((row) => row.when === "false")?.previewLabels).toEqual([]);
    expect(disabledRows.map((row) => row.conflicts)).toEqual([[], []]);

    expect(
      keybindingConflictLabels(rows, {
        rowId: rows[0]?.id ?? "",
        key: "mod+n",
        when: "",
      }),
    ).toEqual(["Chat: New Local"]);
  });

  it.each([
    { platform: "Linux x86_64", ctrl: ["Chat: New"], meta: [] },
    { platform: "Win32", ctrl: ["Chat: New"], meta: [] },
    { platform: "MacIntel", ctrl: [], meta: ["Chat: New"] },
  ])("resolves mod to the $platform modifier when reporting conflicts", (expected) => {
    const rows = buildKeybindingRows(
      compileResolvedKeybindingsConfig([
        { command: "chat.new", key: "mod+k" },
        { command: "chat.newLocal", key: "ctrl+k" },
        { command: "thread.copyReference", key: "meta+k" },
      ]),
      expected.platform,
    );
    const conflictsFor = (key: string) => rows.find((row) => row.key === key)?.conflicts;

    expect(conflictsFor("ctrl+k")).toEqual(expected.ctrl);
    expect(conflictsFor("meta+k")).toEqual(expected.meta);
    expect(
      keybindingConflictLabels(rows, { rowId: "new", key: "ctrl+k", when: "" }, expected.platform),
    ).toEqual(["Chat: New Local", ...expected.ctrl].toSorted());
  });

  it("keeps mod and ctrl shortcuts apart when their when contexts differ", () => {
    const rows = buildKeybindingRows(
      compileResolvedKeybindingsConfig([
        { command: "chat.new", key: "mod+k", when: "!terminalFocus" },
        { command: "chat.newLocal", key: "ctrl+k", when: "terminalFocus" },
      ]),
      "Linux x86_64",
    );

    expect(rows.map((row) => row.conflicts)).toEqual([[], []]);
  });

  it("maps each customized or unassigned row of a multi-default command to its own unclaimed default", () => {
    const editedAlt = buildKeybindingRows(
      compileResolvedKeybindingsConfig([
        {
          command: "composer.sendAlternate",
          key: "mod+enter",
          when: "composerFocus && turnRunning",
        },
        {
          command: "composer.sendAlternate",
          key: "alt+s",
          when: "composerFocus && turnRunning",
        },
      ]),
      "Win32",
    );
    expect(editedAlt.find((row) => row.key === "mod+enter")).toMatchObject({
      source: "Default",
      defaultKey: "mod+enter",
      defaultWhen: "composerFocus && turnRunning",
    });
    expect(editedAlt.find((row) => row.key === "alt+s")).toMatchObject({
      source: "Custom",
      defaultKey: "alt+enter",
      defaultWhen: "composerFocus && turnRunning",
    });

    const editedMod = buildKeybindingRows(
      compileResolvedKeybindingsConfig([
        {
          command: "composer.sendAlternate",
          key: "alt+enter",
          when: "composerFocus && turnRunning",
        },
        {
          command: "composer.sendAlternate",
          key: "alt+s",
          when: "composerFocus && turnRunning",
        },
      ]),
      "Win32",
    );
    expect(editedMod.find((row) => row.key === "alt+s")).toMatchObject({
      source: "Custom",
      defaultKey: "mod+enter",
      defaultWhen: "composerFocus && turnRunning",
    });

    const withThirdExtra = buildKeybindingRows(
      compileResolvedKeybindingsConfig([
        {
          command: "composer.sendAlternate",
          key: "alt+enter",
          when: "composerFocus && turnRunning",
        },
        {
          command: "composer.sendAlternate",
          key: "mod+enter",
          when: "composerFocus && turnRunning",
        },
        {
          command: "composer.sendAlternate",
          key: "alt+s",
          when: "composerFocus && turnRunning",
        },
      ]),
      "Win32",
    );
    expect(withThirdExtra.find((row) => row.key === "alt+s")).toMatchObject({
      source: "Custom",
      defaultKey: null,
      defaultWhen: "",
    });
  });

  it("provides explicit labels for selection citation, side-ask, sidebar collapse-all, and thread.stop commands", () => {
    expect(commandLabel("chat.citeSelection")).toBe("Chat: Cite Selection");
    expect(commandLabel("chat.sideAskSelection")).toBe("Chat: Side Ask Selection");
    expect(commandLabel("sidebar.collapseAllProjects")).toBe(
      "Sidebar: Collapse or Expand All Projects",
    );
    expect(commandLabel("thread.stop")).toBe("Thread: Stop");
  });

  it("includes unbound static commands such as thread.stop as searchable unassigned rows until bound", () => {
    const baseRows = buildKeybindingRows(
      compileResolvedKeybindingsConfig([{ command: "sidebar.toggle", key: "mod+b" }]),
      "Win32",
    );
    const catalogRows = withUnboundStaticKeybindingRows(baseRows);
    const stopMatches = filterKeybindingRows(catalogRows, "thread.stop");
    expect(stopMatches).toHaveLength(1);
    expect(stopMatches[0]).toMatchObject({
      command: "thread.stop",
      key: "",
      when: "",
      source: "Default",
      isUnassigned: true,
      defaultKey: null,
      binding: null,
    });

    const boundRows = withUnboundStaticKeybindingRows(
      buildKeybindingRows(
        compileResolvedKeybindingsConfig([{ command: "thread.stop", key: "mod+." }]),
        "Win32",
      ),
    );
    const boundStopRows = boundRows.filter((row) => row.command === "thread.stop");
    expect(boundStopRows).toHaveLength(1);
    expect(boundStopRows[0]).toMatchObject({
      command: "thread.stop",
      key: "mod+.",
      source: "Custom",
      isUnassigned: false,
    });
  });

  it("preserves independent unassigned state for one default row of composer.sendAlternate", () => {
    const rows = buildKeybindingRows(
      compileResolvedKeybindingsConfig([
        {
          command: "composer.sendAlternate",
          key: "mod+enter",
          when: "composerFocus && turnRunning",
        },
        {
          command: "composer.sendAlternate",
          key: "alt+enter",
          when: "false",
        },
      ]),
      "Win32",
    );
    expect(rows.find((row) => row.key === "mod+enter")).toMatchObject({
      source: "Default",
      isUnassigned: false,
      defaultKey: "mod+enter",
    });
    expect(rows.find((row) => row.key === "alt+enter")).toMatchObject({
      source: "Custom",
      isUnassigned: true,
      defaultKey: "alt+enter",
      defaultWhen: "composerFocus && turnRunning",
    });
  });

  it("evaluates overlapping vs mutually-exclusive when clauses via SAT and keeps DEFAULT_KEYBINDINGS conflict-free", () => {
    expect(whenClausesOverlap("!terminalFocus", "!terminalFocus && !previewFocus")).toBe(true);
    expect(whenClausesOverlap("", "!terminalFocus")).toBe(true);
    expect(whenClausesOverlap("terminalFocus", "!terminalFocus")).toBe(false);
    expect(whenClausesOverlap("previewFocus", "!terminalFocus && !previewFocus")).toBe(false);
    expect(
      whenClausesOverlap("composerFocus && turnRunning", "composerFocus && draftThreadRoute"),
    ).toBe(false);
    expect(whenClausesOverlap("false", "")).toBe(false);

    for (const platform of ["Win32", "MacIntel", "Linux x86_64"]) {
      const defaultRows = buildKeybindingRows(DEFAULT_RESOLVED_KEYBINDINGS, platform);
      const conflicting = defaultRows.filter((row) => row.conflicts.length > 0);
      expect(conflicting).toEqual([]);
    }
  });
});
