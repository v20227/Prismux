import { assert, it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";

import {
  KeybindingCommand,
  MODEL_PICKER_JUMP_KEYBINDING_COMMANDS,
  ResolvedKeybindingsConfig,
} from "./keybindings.ts";

const decode = <S extends Schema.Top>(
  schema: S,
  input: unknown,
): Effect.Effect<Schema.Schema.Type<S>, Schema.SchemaError, never> =>
  Schema.decodeUnknownEffect(schema as never)(input) as Effect.Effect<
    Schema.Schema.Type<S>,
    Schema.SchemaError,
    never
  >;

const shortcut = {
  key: "p",
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  modKey: true,
};

it.effect("drops resolved rules with commands this build does not know", () =>
  Effect.gen(function* () {
    const parsed = yield* decode(ResolvedKeybindingsConfig, [
      { command: "terminal.toggle", shortcut },
      { command: "someFuture.toggle", shortcut },
      { command: "filePicker.toggle", shortcut },
    ]);
    assert.deepEqual(
      parsed.map((rule) => rule.command),
      ["terminal.toggle", "filePicker.toggle"],
    );
  }),
);

it.effect("round-trips resolved Space shortcuts", () =>
  Effect.gen(function* () {
    const codec = Schema.fromJsonString(ResolvedKeybindingsConfig);
    const rules = [
      {
        command: "composer.dictation" as const,
        shortcut: { ...shortcut, key: " ", metaKey: true, modKey: false },
      },
    ];
    const encoded = yield* Schema.encodeEffect(codec)(rules);
    const parsed = yield* decode(codec, encoded);
    assert.deepEqual(parsed, rules);
  }),
);

it.effect("drops malformed resolved rule entries", () =>
  Effect.gen(function* () {
    const parsed = yield* decode(ResolvedKeybindingsConfig, [
      "garbage",
      { command: "terminal.toggle", shortcut },
      null,
    ]);
    assert.deepEqual(
      parsed.map((rule) => rule.command),
      ["terminal.toggle"],
    );
  }),
);

it.effect(
  "accepts selection citation, side-ask, sidebar collapse-all, and thread.stop commands",
  () =>
    Effect.gen(function* () {
      for (const command of [
        "chat.citeSelection",
        "chat.sideAskSelection",
        "sidebar.collapseAllProjects",
        "thread.stop",
      ]) {
        const parsed = yield* decode(KeybindingCommand, command);
        assert.strictEqual(parsed, command);
      }
    }),
);

it.effect("removes deprecated modelPicker.jump.* commands from schema and drops legacy rules", () =>
  Effect.gen(function* () {
    assert.strictEqual(MODEL_PICKER_JUMP_KEYBINDING_COMMANDS.length, 0);
    const parsed = yield* decode(ResolvedKeybindingsConfig, [
      { command: "modelPicker.toggle", shortcut },
      { command: "modelPicker.jump.1", shortcut },
      { command: "modelPicker.jump.9", shortcut },
    ]);
    assert.deepEqual(
      parsed.map((rule) => rule.command),
      ["modelPicker.toggle"],
    );
  }),
);
