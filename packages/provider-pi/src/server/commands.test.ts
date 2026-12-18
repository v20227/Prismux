import { expect, it } from "@effect/vitest";

import {
  parsePiCompactCommand,
  parsePiDiscoveredCommands,
  withPiBuiltinSlashCommands,
} from "./commands.ts";

it("maps current Pi skill metadata to T3's user and project skill scopes", () => {
  expect(
    parsePiDiscoveredCommands({
      commands: [
        {
          name: "skill:global-review",
          description: "Review changes.",
          source: "skill",
          sourceInfo: {
            path: "/home/test/.agents/skills/global-review/SKILL.md",
            scope: "user",
          },
        },
        {
          name: "skill:project-deploy",
          description: "Deploy this project.",
          source: "skill",
          sourceInfo: {
            path: "/workspace/.agents/skills/project-deploy/SKILL.md",
            scope: "project",
          },
        },
        { name: "hello", description: "Say hello.", source: "extension" },
      ],
    }),
  ).toEqual({
    skills: [
      {
        name: "global-review",
        description: "Review changes.",
        path: "/home/test/.agents/skills/global-review/SKILL.md",
        scope: "user",
        enabled: true,
      },
      {
        name: "project-deploy",
        description: "Deploy this project.",
        path: "/workspace/.agents/skills/project-deploy/SKILL.md",
        scope: "project",
        enabled: true,
      },
    ],
    slashCommands: [{ name: "hello", description: "Say hello." }],
  });
});

it("parses Pi /compact command case-insensitively and preserves custom instructions", () => {
  expect(parsePiCompactCommand("/compact")).toEqual({});
  expect(parsePiCompactCommand("  /COMPACT   focus on auth flow  ")).toEqual({
    customInstructions: "focus on auth flow",
  });
  expect(parsePiCompactCommand("/compactness")).toBeNull();
  expect(
    withPiBuiltinSlashCommands([
      { name: "Compact", description: "Duplicate" },
      { name: "hello", description: "Say hello." },
    ]).map((command) => command.name),
  ).toEqual(["compact", "hello"]);
});

it("filters out internal Prismux bridge commands from Pi slash command discovery", () => {
  const parsed = parsePiDiscoveredCommands({
    commands: [
      { name: "prismux-service-tier", description: "internal" },
      { name: "prismux-interaction-mode", description: "internal" },
      { name: "hello", description: "Say hello." },
    ],
  });
  expect(parsed.slashCommands).toEqual([{ name: "hello", description: "Say hello." }]);
});
