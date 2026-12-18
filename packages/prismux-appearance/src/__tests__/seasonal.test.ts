import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  CANONICAL_PET_MASCOT_IDS,
  ComposerMascotCard,
  DEFAULT_SEASONAL_ATMOSPHERE_CONFIG,
  FESTIVALS_CATALOG,
  NEUTRAL_FESTIVAL_QUOTES,
  NEUTRAL_SOLAR_TERM_QUOTES,
  PET_FESTIVAL_QUOTES,
  PET_PERSONA_PROFILES,
  PET_SEASONAL_COVERAGE_INVENTORY,
  PET_SOLAR_TERM_QUOTES,
  SEASONAL_PREVIEW_PRESETS,
  SEASONS_CATALOG,
  SOLAR_TERMS,
  SeasonalAtmosphereCard,
  detectHemisphereFromTimeZone,
  exportWbThemeSnapshot,
  importWbThemeSnapshot,
  normalizeAppearanceConfig,
  normalizePetMascotId,
  resolveEasterMonthDay,
  resolveSeasonalInteractionCopy,
  resolveSeasonalSnapshot,
  solarToLunar,
  solarToLunarFromTable,
} from "../index.js";

const { describe, it } = NodeTest;
const assert: typeof NodeAssert = NodeAssert;

describe("Prismux native timezone solar terms, Chinese lunar & Western festivals engine", () => {
  it("resolves accurate 2025-2027 Chinese lunar dates including 29-day New Year Eve", () => {
    // 2025-01-28 is 腊月廿九 (2024 lunar 12th month has 29 days -> New Year's Eve!)
    const eve2025 = solarToLunar(2025, 1, 28);
    assert.ok(eve2025);
    assert.equal(eve2025.month, 12);
    assert.equal(eve2025.day, 29);
    assert.equal(eve2025.isLunarNewYearEve, true);

    // 2025-01-29 is Spring Festival (正月初一)
    const cny2025 = solarToLunar(2025, 1, 29);
    assert.ok(cny2025);
    assert.equal(cny2025.month, 1);
    assert.equal(cny2025.day, 1);
    assert.equal(cny2025.isLeapMonth, false);

    // 2026-02-17 is Spring Festival (2026 正月初一)
    const cny2026 = solarToLunar(2026, 2, 17);
    assert.ok(cny2026);
    assert.equal(cny2026.month, 1);
    assert.equal(cny2026.day, 1);

    // 2026-03-03 is Lantern Festival (正月十五)
    const lantern2026 = solarToLunar(2026, 3, 3);
    assert.ok(lantern2026);
    assert.equal(lantern2026.month, 1);
    assert.equal(lantern2026.day, 15);

    // 2026-06-19 is Dragon Boat Festival (五月初五)
    const dragonBoat2026 = solarToLunar(2026, 6, 19);
    assert.ok(dragonBoat2026);
    assert.equal(dragonBoat2026.month, 5);
    assert.equal(dragonBoat2026.day, 5);

    // 2026-08-19 is Qixi Festival (七月初七)
    const qixi2026 = solarToLunar(2026, 8, 19);
    assert.ok(qixi2026);
    assert.equal(qixi2026.month, 7);
    assert.equal(qixi2026.day, 7);

    // 2026-09-25 is Mid-Autumn Festival (八月十五)
    const midAutumn2026 = solarToLunar(2026, 9, 25);
    assert.ok(midAutumn2026);
    assert.equal(midAutumn2026.month, 8);
    assert.equal(midAutumn2026.day, 15);

    // 2026-10-18 is Double Ninth Festival (九月初九)
    const doubleNinth2026 = solarToLunar(2026, 10, 18);
    assert.ok(doubleNinth2026);
    assert.equal(doubleNinth2026.month, 9);
    assert.equal(doubleNinth2026.day, 9);
  });

  it("resolves Gregorian Easter, Western festivals, and 24 solar terms with hemisphere awareness", () => {
    assert.deepEqual(resolveEasterMonthDay(2025), { month: 4, day: 20 });
    assert.deepEqual(resolveEasterMonthDay(2026), { month: 4, day: 5 });
    assert.deepEqual(resolveEasterMonthDay(2027), { month: 3, day: 28 });

    assert.equal(detectHemisphereFromTimeZone("Asia/Shanghai"), "north");
    assert.equal(detectHemisphereFromTimeZone("Australia/Sydney"), "south");
    assert.equal(detectHemisphereFromTimeZone("Pacific/Auckland"), "south");

    // 2026-12-25 in Asia/Shanghai -> winter + Christmas + christmas-tree prop + santa-hat
    const xmasNorth = resolveSeasonalSnapshot({
      now: new Date("2026-12-25T04:00:00Z"),
      timeZone: "Asia/Shanghai",
    });
    assert.equal(xmasNorth.season.id, "winter");
    assert.equal(xmasNorth.festival?.id, "christmas");
    assert.equal(xmasNorth.propKind, "christmas-tree");
    assert.equal(xmasNorth.petAccessory, "santa-hat");

    // 2026-12-14 in Australia/Sydney -> summer (southern hemisphere inversion!) & Daxue solar term
    const sydneyDec = resolveSeasonalSnapshot({
      now: new Date("2026-12-14T04:00:00Z"),
      timeZone: "Australia/Sydney",
    });
    assert.equal(sydneyDec.hemisphere, "south");
    assert.equal(sydneyDec.season.id, "summer");
    assert.equal(sydneyDec.festival, null);

    // 2026-12-14 in Asia/Shanghai -> winter + Daxue
    const shanghaiDec = resolveSeasonalSnapshot({
      now: new Date("2026-12-14T04:00:00Z"),
      timeZone: "Asia/Shanghai",
    });
    assert.equal(shanghaiDec.season.id, "winter");
    assert.equal(shanghaiDec.solarTerm.id, "daxue");
    assert.equal(shanghaiDec.accumulationKind, "winter-snow");

    // Scope filter: solar-only suppresses Christmas
    const xmasSolarOnly = resolveSeasonalSnapshot({
      now: new Date("2026-12-25T04:00:00Z"),
      timeZone: "Asia/Shanghai",
      config: { festivalScope: "solar-only" },
    });
    assert.equal(xmasSolarOnly.festival, null);
    assert.equal(xmasSolarOnly.propKind, "winter-snowman");

    // Qingming 2026-04-05 (coincides with Easter 2026; chinese-only hits Qingming, western-only hits Easter)
    const qingming2026 = resolveSeasonalSnapshot({
      now: new Date("2026-04-05T04:00:00Z"),
      timeZone: "Asia/Shanghai",
      config: { festivalScope: "chinese" },
    });
    assert.equal(qingming2026.festival?.id, "qingming");

    const easter2026 = resolveSeasonalSnapshot({
      now: new Date("2026-04-05T04:00:00Z"),
      timeZone: "America/New_York",
      config: { festivalScope: "western" },
    });
    assert.equal(easter2026.festival?.id, "easter");
  });

  it("supports all 16 preview presets (4 seasons + 12 festivals), persistence roundtrip, and settings card SSR", () => {
    assert.equal(SOLAR_TERMS.length, 24);
    assert.equal(Object.keys(SEASONS_CATALOG).length, 4);
    assert.equal(Object.keys(FESTIVALS_CATALOG).length, 12);
    assert.equal(SEASONAL_PREVIEW_PRESETS.length, 16);

    for (const preset of SEASONAL_PREVIEW_PRESETS) {
      const snap = resolveSeasonalSnapshot({
        config: { enabled: true, previewOverride: preset.id },
      });
      assert.equal(snap.isPreview, true);
      assert.equal(snap.active, true);
      if (preset.id.startsWith("festival:")) {
        assert.equal(snap.festival?.id, preset.id.slice("festival:".length));
      } else {
        assert.equal(snap.festival, null);
        assert.equal(snap.season.id, preset.id.slice("season:".length));
      }
    }

    const cfg = normalizeAppearanceConfig({
      seasonalAtmosphere: {
        enabled: true,
        intensity: "props-only",
        festivalScope: "chinese",
        previewOverride: "festival:christmas",
      },
    });
    assert.deepEqual(cfg.seasonalAtmosphere, {
      ...DEFAULT_SEASONAL_ATMOSPHERE_CONFIG,
      enabled: true,
      intensity: "props-only",
      festivalScope: "chinese",
      previewOverride: "festival:christmas",
    });

    const exported = exportWbThemeSnapshot(cfg, { name: "Winter Glow" });
    const reimported = importWbThemeSnapshot(JSON.stringify(exported));
    assert.equal(reimported.ok, true);
    if (reimported.ok) {
      assert.deepEqual(reimported.snapshot.appearance.seasonalAtmosphere, cfg.seasonalAtmosphere);
    }

    const cardHtml = renderToStaticMarkup(
      createElement(SeasonalAtmosphereCard, {
        config: cfg,
        onChange: () => {},
        liveBridge: {
          contextPercent: 42,
          previewContextPercent: null,
          onPreviewContextPercentChange: () => {},
          onRefreshSlogan: () => {},
          onSimulateCompaction: () => {},
          onTriggerRoofProp: () => {},
        },
      }),
    );
    assert.ok(cardHtml.includes('data-pmx-seasonal-section="1"'));
    assert.ok(cardHtml.includes("pmx-seasonal-header"));
    assert.ok(cardHtml.includes("pmx-seasonal-toolbar"));
    assert.ok(cardHtml.includes("pmx-seasonal-seg"));
    assert.ok(cardHtml.includes('data-pmx-seasonal-grid="seasons"'));
    assert.ok(cardHtml.includes('data-pmx-seasonal-grid="chinese"'));
    assert.ok(cardHtml.includes('data-pmx-seasonal-grid="western"'));
    assert.ok(cardHtml.includes('data-pmx-seasonal-grid="global"'));
    assert.ok(cardHtml.includes('data-pmx-seasonal-newyear="1"'));
    assert.ok(cardHtml.includes("新年快乐"));
    assert.ok(cardHtml.includes("Happy New Year"));
    assert.ok(!cardHtml.includes("元旦"));
    assert.ok(!cardHtml.includes("Ctrl+Alt+S"));
    assert.ok(cardHtml.includes("圣诞节"));
    assert.ok(cardHtml.includes("星光圣诞树"));
    assert.ok(cardHtml.includes("春节"));
    assert.ok(cardHtml.includes("鎏金灯笼"));
    assert.ok(cardHtml.includes('data-pmx-seasonal-live-tools="1"'));

    // Compact sidebar view keeps full parity (toolbar, standalone New Year, scope, live tools)
    const compactCardHtml = renderToStaticMarkup(
      createElement(SeasonalAtmosphereCard, {
        config: cfg,
        onChange: () => {},
        compact: true,
        liveBridge: {
          contextPercent: 42,
          previewContextPercent: null,
        },
      }),
    );
    assert.ok(compactCardHtml.includes('data-pmx-seasonal-surface="sidebar"'));
    assert.ok(compactCardHtml.includes('data-pmx-seasonal-newyear="1"'));
    assert.ok(compactCardHtml.includes('data-pmx-seasonal-live-tools="1"'));
    assert.ok(compactCardHtml.includes('data-pmx-seasonal-scope="solar-only"'));
  });

  it("fixes PR #569 leap-month lunar calendar, southern hemisphere IANA zones, fractional UTC offsets, and 4-tier New Year scope", () => {
    // 1. 2025 has a leap 6th lunar month (闰六月): verify both Intl and table fallback match exact dates
    const leapChecks: ReadonlyArray<{
      readonly y: number;
      readonly m: number;
      readonly d: number;
      readonly lunarMonth: number;
      readonly lunarDay: number;
      readonly isLeap: boolean;
      readonly isEve?: boolean;
    }> = [
      { y: 2024, m: 2, d: 9, lunarMonth: 12, lunarDay: 30, isLeap: false, isEve: true },
      { y: 2025, m: 1, d: 28, lunarMonth: 12, lunarDay: 29, isLeap: false, isEve: true },
      { y: 2025, m: 7, d: 25, lunarMonth: 6, lunarDay: 1, isLeap: true },
      { y: 2025, m: 10, d: 6, lunarMonth: 8, lunarDay: 15, isLeap: false }, // 2025 中秋
      { y: 2025, m: 10, d: 29, lunarMonth: 9, lunarDay: 9, isLeap: false }, // 2025 重阳
      { y: 2026, m: 2, d: 16, lunarMonth: 12, lunarDay: 29, isLeap: false, isEve: true },
    ];
    for (const item of leapChecks) {
      for (const lunar of [
        solarToLunar(item.y, item.m, item.d),
        solarToLunarFromTable(item.y, item.m, item.d),
      ]) {
        assert.ok(lunar, `Expected lunar result for ${item.y}-${item.m}-${item.d}`);
        assert.equal(
          lunar.month,
          item.lunarMonth,
          `month mismatch on ${item.y}-${item.m}-${item.d}`,
        );
        assert.equal(lunar.day, item.lunarDay, `day mismatch on ${item.y}-${item.m}-${item.d}`);
        assert.equal(
          lunar.isLeapMonth,
          item.isLeap,
          `leap mismatch on ${item.y}-${item.m}-${item.d}`,
        );
        if (item.isEve !== undefined) {
          assert.equal(
            lunar.isLunarNewYearEve,
            item.isEve,
            `eve mismatch on ${item.y}-${item.m}-${item.d}`,
          );
        }
      }
    }

    // 2025 Mid-Autumn & Double Ninth resolve via snapshot in Asia/Shanghai
    assert.equal(
      resolveSeasonalSnapshot({
        now: new Date("2025-10-06T04:00:00Z"),
        timeZone: "Asia/Shanghai",
      }).festival?.id,
      "mid-autumn",
    );
    assert.equal(
      resolveSeasonalSnapshot({
        now: new Date("2025-10-29T04:00:00Z"),
        timeZone: "Asia/Shanghai",
      }).festival?.id,
      "double-ninth",
    );

    // 2. Comprehensive southern-hemisphere IANA timezone classification (keeping northern Bahia_Banderas north)
    for (const southZone of [
      "America/Bahia",
      "America/Punta_Arenas",
      "America/Montevideo",
      "Asia/Jayapura",
      "Asia/Dili",
      "Africa/Nairobi",
      "Africa/Johannesburg",
      "Pacific/Easter",
      "Indian/Mauritius",
    ]) {
      assert.equal(
        detectHemisphereFromTimeZone(southZone),
        "south",
        `Expected ${southZone} to be classified as southern hemisphere`,
      );
    }
    assert.equal(detectHemisphereFromTimeZone("America/Bahia_Banderas"), "north");
    assert.equal(detectHemisphereFromTimeZone("America/Mexico_City"), "north");

    // 3. Fractional UTC offset (Asia/Kolkata UTC+5:30): 2028-10-07 Hanlu exact local day
    const kolkataHanlu = resolveSeasonalSnapshot({
      now: new Date("2028-10-07T06:30:00Z"),
      timeZone: "Asia/Kolkata",
    });
    assert.equal(kolkataHanlu.solarTerm.id, "hanlu");
    assert.equal(kolkataHanlu.isSolarTermDay, true);

    // 4. Standalone bilingual New Year & 4-tier festival scope matrix
    assert.equal(FESTIVALS_CATALOG["new-year"].culture, "global");
    assert.equal(FESTIVALS_CATALOG["new-year"].badgeZh, "新年快乐 · Happy New Year");
    assert.equal(FESTIVALS_CATALOG["new-year"].badgeEn, "新年快乐 · Happy New Year");
    assert.equal(SEASONAL_PREVIEW_PRESETS.filter((p) => p.group === "western").length, 4);
    assert.equal(SEASONAL_PREVIEW_PRESETS.filter((p) => p.group === "global").length, 1);
    assert.ok(!JSON.stringify(FESTIVALS_CATALOG["new-year"]).includes("元旦"));

    const jan1Utc = new Date("2026-01-01T04:00:00Z");
    assert.equal(
      resolveSeasonalSnapshot({
        now: jan1Utc,
        timeZone: "Asia/Shanghai",
        config: { festivalScope: "all" },
      }).festival?.id,
      "new-year",
    );
    assert.equal(
      resolveSeasonalSnapshot({
        now: jan1Utc,
        timeZone: "Asia/Shanghai",
        config: { festivalScope: "chinese" },
      }).festival?.id,
      "new-year",
    );
    assert.equal(
      resolveSeasonalSnapshot({
        now: jan1Utc,
        timeZone: "Asia/Shanghai",
        config: { festivalScope: "western" },
      }).festival?.id,
      "new-year",
    );
    assert.equal(
      resolveSeasonalSnapshot({
        now: jan1Utc,
        timeZone: "Asia/Shanghai",
        config: { festivalScope: "solar-only" },
      }).festival,
      null,
    );

    // 5. ComposerMascotCard strictly omits rendering when plugin is not installed or inactive
    const defaultMascotCfg = {
      enabled: true,
      mode: "peek-first" as const,
      sizePx: 64 as const,
      positionXRatio: 0.14,
      overrideHarnessId: null,
      seasonalInteractionEnabled: true,
    };
    const sampleCatalog = [
      { harnessId: "claude", displayName: "Claude", status: "ready" as const, hasAtlas: true },
      { harnessId: "gemini", displayName: "Gemini", status: "ready" as const, hasAtlas: true },
    ];
    for (const hiddenState of ["not-installed", "disabled", "loading", "offline"] as const) {
      const hiddenHtml = renderToStaticMarkup(
        createElement(ComposerMascotCard, {
          installState: hiddenState,
          config: defaultMascotCfg,
          catalog: sampleCatalog,
          onPatchConfig: () => {},
        }),
      );
      assert.equal(hiddenHtml, "", `Expected ComposerMascotCard to render null for ${hiddenState}`);
    }

    const activeMascotHtml = renderToStaticMarkup(
      createElement(ComposerMascotCard, {
        installState: "active",
        config: defaultMascotCfg,
        catalog: sampleCatalog,
        detectedHarnessId: "gemini",
        detectedHarnessLabel: "Gemini",
        seasonalActive: true,
        seasonalBadgeLabel: "冬 · 大雪",
        seasonalPropLabel: "像素小雪人",
        canPlayWithSeasonalProp: true,
        onPlayWithSeasonalProp: () => {},
        onPatchConfig: () => {},
      }),
    );
    assert.ok(activeMascotHtml.includes('data-pmx-mascot-settings-card="1"'));
    assert.ok(activeMascotHtml.includes("自动 · 跟随模型"));
    assert.ok(activeMascotHtml.includes("探头优先"));
    assert.ok(activeMascotHtml.includes("常驻站立"));
    assert.ok(activeMascotHtml.includes("派去玩「像素小雪人」"));
    assert.ok(activeMascotHtml.includes("重置位置"));
    assert.ok(activeMascotHtml.includes("去休息"));
  });

  it("supports all 24 solar-term preview presets and enforces culturally appropriate welcome slogans across all 12 festivals and 24 solar terms", () => {
    for (const term of SOLAR_TERMS) {
      const snap = resolveSeasonalSnapshot({
        timeZone: "Asia/Shanghai",
        config: { enabled: true, previewOverride: `solar-term:${term.id}` },
      });
      assert.equal(snap.isPreview, true);
      assert.equal(snap.isSolarTermDay, true);
      assert.equal(snap.solarTerm.id, term.id);
      assert.equal(snap.season.id, term.seasonNorth);
      assert.equal(snap.festival, null);
      assert.equal(
        term.welcomeSlogansZh.length,
        5,
        `solar term ${term.id} should have 5 zh welcome slogans`,
      );
      assert.equal(
        term.welcomeSlogansEn.length,
        5,
        `solar term ${term.id} should have 5 en welcome slogans`,
      );
      if (term.id === "qingming") {
        for (const line of term.welcomeSlogansZh) {
          assert.ok(
            !/快乐|欢庆|恭喜|欢迎|狂欢/.test(line),
            `Qingming solar term zh line must stay solemn: ${line}`,
          );
        }
        for (const line of term.welcomeSlogansEn) {
          assert.ok(
            !/happy|merry|cheers|welcome|celebrat/i.test(line),
            `Qingming solar term en line must stay solemn: ${line}`,
          );
        }
      }
    }

    // Pure season preview does NOT mark isSolarTermDay so solar-term slogans only activate on solar terms
    const pureWinter = resolveSeasonalSnapshot({
      timeZone: "Asia/Shanghai",
      config: { enabled: true, previewOverride: "season:winter" },
    });
    assert.equal(pureWinter.isSolarTermDay, false);
    assert.equal(pureWinter.festival, null);

    for (const festival of Object.values(FESTIVALS_CATALOG)) {
      assert.equal(
        festival.welcomeSlogansZh.length,
        5,
        `${festival.id} should have 5 zh welcome slogans`,
      );
      assert.equal(
        festival.welcomeSlogansEn.length,
        5,
        `${festival.id} should have 5 en welcome slogans`,
      );
    }

    const qingming = FESTIVALS_CATALOG.qingming;
    assert.equal(qingming.tone, "solemn");
    for (const line of qingming.welcomeSlogansZh) {
      assert.ok(
        !/快乐|欢庆|恭喜|欢迎|狂欢/.test(line),
        `Qingming zh line must stay solemn: ${line}`,
      );
    }
    for (const line of qingming.welcomeSlogansEn) {
      assert.ok(
        !/happy|merry|cheers|welcome|celebrat/i.test(line),
        `Qingming en line must stay solemn: ${line}`,
      );
    }

    const dragonBoat = FESTIVALS_CATALOG["dragon-boat"];
    assert.equal(dragonBoat.tone, "warm");
    for (const line of dragonBoat.welcomeSlogansZh) {
      assert.ok(!line.includes("快乐"), `Dragon Boat zh line should use 安康 not 快乐: ${line}`);
    }
  });

  it("provides dedicated persona-authentic quotes across all 12 pets x 24 solar terms & 12 festivals with strict species/solemn hygiene", () => {
    assert.equal(CANONICAL_PET_MASCOT_IDS.length, 12);
    assert.equal(PET_SEASONAL_COVERAGE_INVENTORY.solarTermDedicatedCount, 12 * 24);
    assert.equal(PET_SEASONAL_COVERAGE_INVENTORY.festivalDedicatedCount, 12 * 12);

    // Alias normalization covers legacy harness/agent IDs and falls back cleanly to null
    assert.equal(normalizePetMascotId("claude-code"), "claude");
    assert.equal(normalizePetMascotId("antigravity"), "gemini");
    assert.equal(normalizePetMascotId("agy"), "gemini");
    assert.equal(normalizePetMascotId("codex"), "gpt");
    assert.equal(normalizePetMascotId("dsh"), "deepseek");
    assert.equal(normalizePetMascotId("zcode"), "glm");
    assert.equal(normalizePetMascotId("qoder"), "qwen");
    assert.equal(normalizePetMascotId("grokbuild"), "grok");
    assert.equal(normalizePetMascotId("muse-spark"), "muse");
    assert.equal(normalizePetMascotId("  GLM  "), "glm");
    assert.equal(normalizePetMascotId("unknown-pet"), null);
    assert.equal(normalizePetMascotId(null), null);

    // Default season/festival fallback pools must be strictly neutral (zero catgirl/species leak)
    const speciesLeakPattern =
      /本喵|喵呜|喵！|喵～|小鱼干|猫耳|黑猫尾|小螃蟹|小鲸鱼|白龙翼|龙角|小战斧|场记板|羊驼|小企鹅|长兔耳|小白兔/;
    for (const season of Object.values(SEASONS_CATALOG)) {
      for (const line of season.petMessagesZh) {
        assert.ok(
          !speciesLeakPattern.test(line),
          `Season fallback ${season.id} leaked species marker: ${line}`,
        );
      }
    }
    for (const festival of Object.values(FESTIVALS_CATALOG)) {
      for (const line of festival.petInteractionsZh) {
        assert.ok(
          !speciesLeakPattern.test(line),
          `Festival fallback ${festival.id} leaked species marker: ${line}`,
        );
      }
    }
    for (const term of SOLAR_TERMS) {
      const neutral = NEUTRAL_SOLAR_TERM_QUOTES[term.id];
      assert.ok(neutral.messagesZh.length >= 2 && neutral.messagesEn.length >= 2);
      for (const line of neutral.messagesZh) {
        assert.ok(
          !speciesLeakPattern.test(line),
          `Neutral solar term ${term.id} leaked species marker: ${line}`,
        );
      }
    }
    for (const festivalId of Object.keys(FESTIVALS_CATALOG) as Array<
      keyof typeof FESTIVALS_CATALOG
    >) {
      const neutral = NEUTRAL_FESTIVAL_QUOTES[festivalId];
      assert.ok(neutral.messagesZh.length >= 2 && neutral.messagesEn.length >= 2);
      for (const line of neutral.messagesZh) {
        assert.ok(
          !speciesLeakPattern.test(line),
          `Neutral festival ${festivalId} leaked species marker: ${line}`,
        );
      }
    }

    // All 12 pets x 24 solar terms & 12 festivals: dedicated, distinct, species-hygienic, solemn on Qingming
    const catOnlyPattern = /本喵|喵呜|喵！|喵～|猫耳|小鱼干/;
    const tailOnlyPattern = /尾巴|甩尾|摇尾/;
    const qingmingForbiddenZh = /快乐|开心|欢呼|嘻嘻|狂欢|派对|冲呀|耶！|哈哈哈|闹腾/;
    const qingmingForbiddenEn = /happy|merry|cheers|party|hooray|haha|celebrat/i;

    // GLM is explicitly a fox-girl maid (小狐娘), NOT a catgirl
    assert.equal(PET_PERSONA_PROFILES.glm.isCat, false);
    assert.equal(PET_PERSONA_PROFILES.glm.hasTail, true);
    assert.ok(PET_PERSONA_PROFILES.glm.archetypeZh.includes("小狐娘"));
    const allGlmZh = [
      ...SOLAR_TERMS.flatMap((t) => PET_SOLAR_TERM_QUOTES.glm[t.id].messagesZh),
      ...(Object.keys(FESTIVALS_CATALOG) as Array<keyof typeof FESTIVALS_CATALOG>).flatMap(
        (fid) => PET_FESTIVAL_QUOTES.glm[fid].messagesZh,
      ),
    ];
    assert.ok(
      allGlmZh.some((line) => /狐耳|狐尾|小狐狸/.test(line)),
      "GLM quotes must reflect her fox-girl persona",
    );

    for (const petId of CANONICAL_PET_MASCOT_IDS) {
      const profile = PET_PERSONA_PROFILES[petId];
      assert.ok(profile, `Missing persona profile for ${petId}`);

      for (const term of SOLAR_TERMS) {
        const quoteSet = PET_SOLAR_TERM_QUOTES[petId][term.id];
        assert.ok(quoteSet.messagesZh.length >= 2, `${petId}:${term.id} needs >=2 zh quotes`);
        assert.ok(quoteSet.messagesEn.length >= 2, `${petId}:${term.id} needs >=2 en quotes`);
        assert.ok(quoteSet.actionLabelZh.trim().length > 0);
        assert.ok(quoteSet.actionLabelEn.trim().length > 0);

        for (const line of quoteSet.messagesZh) {
          if (!profile.isCat) {
            assert.ok(
              !catOnlyPattern.test(line),
              `Non-cat ${petId} on ${term.id} used cat copy: ${line}`,
            );
          }
          if (!profile.hasTail) {
            assert.ok(
              !tailOnlyPattern.test(line),
              `Tailless ${petId} on ${term.id} mentioned tail: ${line}`,
            );
          }
          if (term.id === "qingming") {
            assert.ok(
              !qingmingForbiddenZh.test(line),
              `Qingming ${petId} zh must stay solemn: ${line}`,
            );
          }
        }
        if (term.id === "qingming") {
          for (const line of quoteSet.messagesEn) {
            assert.ok(
              !qingmingForbiddenEn.test(line),
              `Qingming ${petId} en must stay solemn: ${line}`,
            );
          }
        }
      }

      for (const festivalId of Object.keys(FESTIVALS_CATALOG) as Array<
        keyof typeof FESTIVALS_CATALOG
      >) {
        const quoteSet = PET_FESTIVAL_QUOTES[petId][festivalId];
        assert.ok(quoteSet.messagesZh.length >= 2, `${petId}:${festivalId} needs >=2 zh quotes`);
        assert.ok(quoteSet.messagesEn.length >= 2, `${petId}:${festivalId} needs >=2 en quotes`);
        assert.ok(quoteSet.actionLabelZh.trim().length > 0);
        assert.ok(quoteSet.actionLabelEn.trim().length > 0);

        for (const line of quoteSet.messagesZh) {
          if (!profile.isCat) {
            assert.ok(
              !catOnlyPattern.test(line),
              `Non-cat ${petId} on ${festivalId} used cat copy: ${line}`,
            );
          }
          if (!profile.hasTail) {
            assert.ok(
              !tailOnlyPattern.test(line),
              `Tailless ${petId} on ${festivalId} mentioned tail: ${line}`,
            );
          }
          if (festivalId === "qingming") {
            assert.ok(
              !qingmingForbiddenZh.test(line),
              `Qingming festival ${petId} zh must stay solemn: ${line}`,
            );
          }
        }
        if (festivalId === "qingming") {
          for (const line of quoteSet.messagesEn) {
            assert.ok(
              !qingmingForbiddenEn.test(line),
              `Qingming festival ${petId} en must stay solemn: ${line}`,
            );
          }
        }
      }
    }

    // Cross-character differentiation check on every solar term (all 12 pets have distinct first quotes)
    for (const term of SOLAR_TERMS) {
      const snapshot = resolveSeasonalSnapshot({
        timeZone: "Asia/Shanghai",
        config: { enabled: true, previewOverride: `solar-term:${term.id}` },
      });
      const firstLines = new Set(
        CANONICAL_PET_MASCOT_IDS.map(
          (petId) =>
            resolveSeasonalInteractionCopy({
              snapshot,
              actor: "pet",
              petHarnessId: petId,
              cursor: 0,
            }).messageZh,
        ),
      );
      assert.equal(
        firstLines.size,
        12,
        `All 12 pets must have distinct quotes on solar term ${term.id}`,
      );
    }

    // Unknown pet falls back naturally without crashing or leaking species words
    const lichunSnap = resolveSeasonalSnapshot({
      timeZone: "Asia/Shanghai",
      config: { enabled: true, previewOverride: "solar-term:lichun" },
    });
    const fallback = resolveSeasonalInteractionCopy({
      snapshot: lichunSnap,
      actor: "pet",
      petHarnessId: "future-mystery-agent",
      cursor: 0,
    });
    assert.equal(fallback.isDedicated, false);
    assert.equal(fallback.resolvedPetId, null);
    assert.ok(!speciesLeakPattern.test(fallback.messageZh));
    assert.ok(fallback.messageEn.length > 5);
  });
});
