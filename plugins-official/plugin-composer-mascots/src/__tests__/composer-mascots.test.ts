import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";
import type { PluginContext } from "@prismux/protocol";

import { apply, manifest } from "../index.js";

type RouteHandler = (
  body?: unknown,
  meta?: { readonly query?: Readonly<Record<string, string | undefined>> },
) => unknown;

const ALL_12_MASCOTS: ReadonlyArray<readonly [string, string]> = [
  ["claude", "Claude"],
  ["gemini", "Gemini"],
  ["gpt", "GPT"],
  ["deepseek", "DeepSeek"],
  ["glm", "GLM"],
  ["qwen", "Qwen"],
  ["grok", "Grok"],
  ["minimax", "MiniMax"],
  ["kimi", "Kimi"],
  ["hunyuan", "Hunyuan"],
  ["muse", "Muse"],
  ["mimo", "MiMo"],
];

const EXPECTED_SEASONAL_ROWS: Readonly<Record<string, number>> = {
  walk: 0,
  "season:spring": 1,
  "season:summer": 2,
  "season:autumn": 3,
  "season:winter": 4,
  "festival:spring-festival": 5,
  "festival:lantern-festival": 6,
  "festival:qingming": 7,
  "festival:dragon-boat": 8,
  "festival:qixi": 9,
  "festival:mid-autumn": 10,
  "festival:double-ninth": 11,
  "festival:new-year": 12,
  "festival:valentines": 13,
  "festival:easter": 14,
  "festival:halloween": 15,
  "festival:christmas": 16,
};

function decodePngDimensions(dataUrl: string): { readonly width: number; readonly height: number } {
  const prefix = "data:image/png;base64,";
  NodeAssert.ok(dataUrl.startsWith(prefix), "Atlas dataUrl must be a base64 PNG");
  const buf = Buffer.from(dataUrl.slice(prefix.length), "base64");
  NodeAssert.deepEqual(
    [...buf.subarray(0, 8)],
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    "Atlas payload must carry a valid PNG signature",
  );
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

function createMockContext(dataDir: string) {
  const routes = new Map<string, RouteHandler>();
  const actions: Array<(invocation: { readonly actionId: string }) => void> = [];
  const disposers: Array<() => void> = [];

  const ctx = {
    manifest,
    realm: "daemon" as const,
    distribution: "managed" as const,
    dataDir,
    effect: (fn: () => void) => {
      disposers.push(fn);
    },
    credentials: {
      get: async () => undefined,
      set: async () => undefined,
      delete: async () => undefined,
    },
    logger: {
      info: () => undefined,
      warn: () => undefined,
      error: () => undefined,
      debug: () => undefined,
    },
    registerRoute: (method: "GET" | "POST" | "PUT" | "DELETE", path: string, handler: unknown) => {
      routes.set(`${method} ${path}`, handler as RouteHandler);
    },
    registerDeclarativePanel: (
      _panelId: string,
      _spec: Record<string, unknown>,
      handlers?: { onAction?: (invocation: { readonly actionId: string }) => void },
    ) => {
      if (handlers?.onAction) {
        actions.push(handlers.onAction);
      }
    },
  } as unknown as PluginContext & {
    registerDeclarativePanel: (...args: unknown[]) => void;
  };

  return { ctx, routes, actions, disposers };
}

NodeTest.test(
  "composer-mascots plugin v2.1.0 serves all 12 model-named 6-frame base + 17-row seasonal atlases and normalizes legacy aliases",
  () => {
    const tempDir = NodeFS.mkdtempSync(
      NodePath.join(NodeOS.tmpdir(), "prismux-composer-mascots-test-"),
    );
    try {
      const { ctx, routes, actions, disposers } = createMockContext(tempDir);
      apply(ctx);

      NodeAssert.equal(manifest.id, "composer-mascots");
      NodeAssert.equal(manifest.icon, "assets/icon.png");
      NodeAssert.equal(manifest.modelVisible, false);
      const assetsDir = NodePath.resolve(import.meta.dirname, "..", "..", "assets");
      const iconPath = NodePath.join(assetsDir, "icon.png");
      NodeAssert.equal(
        NodeFS.existsSync(iconPath),
        true,
        "composer-mascots assets/icon.png must exist",
      );
      const iconHeader = NodeFS.readFileSync(iconPath).subarray(0, 8);
      NodeAssert.deepEqual(
        [...iconHeader],
        [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
        "composer-mascots icon must be a valid PNG",
      );

      // Deprecated/legacy agent-named PNGs must not remain bundled.
      for (const stale of [
        "pi.png",
        "llama.png",
        "claude-code.png",
        "antigravity.png",
        "codex.png",
        "dsh.png",
        "zcode.png",
        "qoder.png",
        "grokbuild.png",
      ]) {
        NodeAssert.equal(
          NodeFS.existsSync(NodePath.join(assetsDir, "atlases", stale)),
          false,
          `Legacy atlas file ${stale} should be removed`,
        );
      }

      const status = routes.get("GET /plugins/composer-mascots/status")!() as {
        ok: boolean;
        readyHarnesses: string[];
        pendingHarnesses: string[];
        readySeasonalHarnesses: string[];
        config: { overrideHarnessId: string | null };
      };
      NodeAssert.equal(status.ok, true);
      NodeAssert.equal(status.readyHarnesses.length, 12);
      NodeAssert.deepEqual(status.pendingHarnesses, []);
      NodeAssert.equal(status.readySeasonalHarnesses.length, 12);
      NodeAssert.equal(status.config.overrideHarnessId, null);

      const manifestData = routes.get("GET /plugins/composer-mascots/manifest")!() as {
        ok: boolean;
        schemaVersion: string;
        defaultHarnessId: string;
        atlasSpec: {
          frameWidth: number;
          frameHeight: number;
          cols: number;
          rows: number;
        };
        seasonalAtlasSpec: {
          frameWidth: number;
          frameHeight: number;
          cols: number;
          rows: number;
          rowsByActivity: Record<string, number>;
        };
        mascots: Array<{
          harnessId: string;
          displayName: string;
          hasAtlas: boolean;
          hasSeasonalAtlas: boolean;
        }>;
      };
      NodeAssert.equal(manifestData.ok, true);
      NodeAssert.equal(manifestData.schemaVersion, "2.1.0");
      NodeAssert.equal(manifestData.defaultHarnessId, "claude");
      NodeAssert.equal(manifestData.atlasSpec.cols, 6);
      NodeAssert.equal(manifestData.atlasSpec.rows, 9);
      NodeAssert.deepEqual(manifestData.seasonalAtlasSpec, {
        frameWidth: 80,
        frameHeight: 80,
        cols: 6,
        rows: 17,
        rowsByActivity: EXPECTED_SEASONAL_ROWS,
      });
      NodeAssert.deepEqual(
        manifestData.mascots.map((m) => [m.harnessId, m.displayName]),
        ALL_12_MASCOTS,
      );
      for (const entry of manifestData.mascots) {
        NodeAssert.equal(entry.hasAtlas, true, `Expected base atlas ready for ${entry.harnessId}`);
        NodeAssert.equal(
          entry.hasSeasonalAtlas,
          true,
          `Expected seasonal atlas ready for ${entry.harnessId}`,
        );
      }

      const atlasRoute = routes.get("GET /plugins/composer-mascots/atlas")!;
      for (const [id] of ALL_12_MASCOTS) {
        const baseDefault = atlasRoute(undefined, {
          query: { harnessId: id },
        }) as {
          ok: boolean;
          harnessId: string;
          pack: string;
          mimeType: string;
          bytes: number;
          dataUrl: string;
        };
        NodeAssert.equal(baseDefault.ok, true, `Expected ready base atlas for ${id}`);
        NodeAssert.equal(baseDefault.harnessId, id);
        NodeAssert.equal(baseDefault.pack, "base");
        NodeAssert.equal(baseDefault.mimeType, "image/png");
        NodeAssert.ok(baseDefault.bytes > 10_000, `Expected substantial base PNG for ${id}`);
        NodeAssert.deepEqual(decodePngDimensions(baseDefault.dataUrl), {
          width: 480,
          height: 720,
        });

        const baseExplicit = atlasRoute(undefined, {
          query: { harnessId: id, pack: "base" },
        }) as { ok: boolean; pack: string; dataUrl: string };
        NodeAssert.equal(baseExplicit.ok, true);
        NodeAssert.equal(baseExplicit.pack, "base");
        NodeAssert.equal(baseExplicit.dataUrl, baseDefault.dataUrl);

        const seasonal = atlasRoute(undefined, {
          query: { harnessId: id, pack: "seasonal" },
        }) as {
          ok: boolean;
          harnessId: string;
          pack: string;
          mimeType: string;
          bytes: number;
          dataUrl: string;
        };
        NodeAssert.equal(seasonal.ok, true, `Expected ready seasonal atlas for ${id}`);
        NodeAssert.equal(seasonal.harnessId, id);
        NodeAssert.equal(seasonal.pack, "seasonal");
        NodeAssert.equal(seasonal.mimeType, "image/png");
        NodeAssert.ok(seasonal.bytes > 10_000, `Expected substantial seasonal PNG for ${id}`);
        NodeAssert.notEqual(
          seasonal.dataUrl,
          baseDefault.dataUrl,
          `Base and seasonal atlas cache entries must stay distinct for ${id}`,
        );
        NodeAssert.deepEqual(decodePngDimensions(seasonal.dataUrl), {
          width: 480,
          height: 1360,
        });
      }

      // Legacy agent/harness ID aliases seamlessly resolve to canonical model atlases.
      for (const [legacyId, canonicalId] of [
        ["claude-code", "claude"],
        ["antigravity", "gemini"],
        ["agy", "gemini"],
        ["codex", "gpt"],
        ["openai", "gpt"],
        ["dsh", "deepseek"],
        ["zcode", "glm"],
        ["qoder", "qwen"],
        ["grokbuild", "grok"],
        ["muse-code", "muse"],
        ["llama", "muse"],
      ] as const) {
        const aliasBase = atlasRoute(undefined, {
          query: { harnessId: legacyId },
        }) as { ok: boolean; harnessId: string; pack: string };
        NodeAssert.equal(aliasBase.ok, true, `Expected legacy alias ${legacyId} -> ${canonicalId}`);
        NodeAssert.equal(aliasBase.harnessId, canonicalId);
        NodeAssert.equal(aliasBase.pack, "base");

        const aliasSeasonal = atlasRoute(undefined, {
          query: { harnessId: legacyId, pack: "seasonal" },
        }) as { ok: boolean; harnessId: string; pack: string };
        NodeAssert.equal(aliasSeasonal.ok, true);
        NodeAssert.equal(aliasSeasonal.harnessId, canonicalId);
        NodeAssert.equal(aliasSeasonal.pack, "seasonal");
      }

      const badHarness = atlasRoute(undefined, {
        query: { harnessId: "../etc/passwd" },
      }) as { statusCode: number };
      NodeAssert.equal(badHarness.statusCode, 400);

      const badPack = atlasRoute(undefined, {
        query: { harnessId: "claude", pack: "winter" },
      }) as { statusCode: number };
      NodeAssert.equal(badPack.statusCode, 400);

      const removedPi = atlasRoute(undefined, {
        query: { harnessId: "pi" },
      }) as { statusCode: number };
      NodeAssert.equal(removedPi.statusCode, 404);

      const notFoundBase = atlasRoute(undefined, {
        query: { harnessId: "unknown-harness" },
      }) as { statusCode: number };
      NodeAssert.equal(notFoundBase.statusCode, 404);

      const notFoundSeasonal = atlasRoute(undefined, {
        query: { harnessId: "unknown-harness", pack: "seasonal" },
      }) as { statusCode: number };
      NodeAssert.equal(notFoundSeasonal.statusCode, 404);

      // Legacy override aliases normalize cleanly; removed `pi` or unknown IDs reset to null (Auto).
      const legacyPinned = routes.get("POST /plugins/composer-mascots/config")!({
        overrideHarnessId: "dsh",
        sizePx: 80,
        positionXRatio: 0.99,
      }) as {
        ok: boolean;
        config: { overrideHarnessId: string | null; sizePx: number; positionXRatio: number };
      };
      NodeAssert.equal(legacyPinned.ok, true);
      NodeAssert.equal(legacyPinned.config.overrideHarnessId, "deepseek");
      NodeAssert.equal(legacyPinned.config.sizePx, 80);
      NodeAssert.equal(legacyPinned.config.positionXRatio, 0.84);

      const removedPiOverride = routes.get("POST /plugins/composer-mascots/config")!({
        overrideHarnessId: "pi",
      }) as { ok: boolean; config: { overrideHarnessId: string | null } };
      NodeAssert.equal(removedPiOverride.ok, true);
      NodeAssert.equal(removedPiOverride.config.overrideHarnessId, null);

      const pinned = routes.get("POST /plugins/composer-mascots/config")!({
        overrideHarnessId: "kimi",
      }) as { ok: boolean; config: { overrideHarnessId: string | null } };
      NodeAssert.equal(pinned.ok, true);
      NodeAssert.equal(pinned.config.overrideHarnessId, "kimi");

      // Declarative panel follow_harness action resets override back to Auto (null).
      actions[0]?.({ actionId: "follow_harness" });
      const afterReset = routes.get("GET /plugins/composer-mascots/config")!() as {
        ok: boolean;
        config: { overrideHarnessId: string | null };
      };
      NodeAssert.equal(afterReset.config.overrideHarnessId, null);

      for (const dispose of disposers) dispose();
    } finally {
      NodeFS.rmSync(tempDir, { recursive: true, force: true });
    }
  },
);
