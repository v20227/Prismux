import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  DEFAULT_SEASONAL_ATMOSPHERE_CONFIG,
  FESTIVALS_CATALOG,
  SEASONAL_PREVIEW_PRESETS,
  SEASONS_CATALOG,
  SOLAR_TERMS,
  SeasonalAtmosphereCard,
  detectHemisphereFromTimeZone,
  exportWbThemeSnapshot,
  importWbThemeSnapshot,
  normalizeAppearanceConfig,
  resolveEasterMonthDay,
  resolveSeasonalSnapshot,
  solarToLunar,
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
      }),
    );
    assert.ok(cardHtml.includes('data-pmx-seasonal-section="1"'));
    assert.ok(cardHtml.includes("圣诞节 · 星光圣诞树"));
    assert.ok(cardHtml.includes("春节 · 鎏金灯笼"));
  });

  it("supports all 24 solar-term preview presets and enforces culturally appropriate welcome slogans across all 12 festivals", () => {
    for (const term of SOLAR_TERMS) {
      const snap = resolveSeasonalSnapshot({
        timeZone: "Asia/Shanghai",
        config: { enabled: true, previewOverride: `solar-term:${term.id}` },
      });
      assert.equal(snap.isPreview, true);
      assert.equal(snap.solarTerm.id, term.id);
      assert.equal(snap.season.id, term.seasonNorth);
      assert.equal(snap.festival, null);
    }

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
});
