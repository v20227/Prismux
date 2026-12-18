/**
 * Zero-dependency timezone-aware 24 Solar Terms, 1900-2100 Chinese Lunar calendar,
 * Gregorian Easter, and Hemisphere-adaptive seasonal snapshot resolver.
 */

import {
  DEFAULT_SEASONAL_ATMOSPHERE_CONFIG,
  FESTIVALS_CATALOG,
  SEASONS_CATALOG,
  SOLAR_TERMS,
  normalizeSeasonalAtmosphereConfig,
  type FestivalDescriptor,
  type FestivalId,
  type PetAccessoryKind,
  type SeasonDescriptor,
  type SeasonId,
  type SeasonalAccumulationKind,
  type SeasonalAtmosphereConfig,
  type SeasonalFestivalScope,
  type SeasonalParticleKind,
  type SeasonalPropKind,
  type SolarTermDescriptor,
  type SolarTermId,
} from "./seasonalCatalog.js";

export interface LocalCalendarDate {
  readonly year: number;
  readonly month: number; // 1..12
  readonly day: number; // 1..31
  readonly hour: number; // 0..23
  readonly timeZone: string;
}

export interface LunarCalendarDate {
  readonly year: number;
  readonly month: number; // 1..12
  readonly day: number; // 1..30
  readonly isLeapMonth: boolean;
  readonly isLunarNewYearEve: boolean;
  readonly labelZh: string;
}

export interface SeasonalSceneSnapshot {
  readonly enabled: boolean;
  readonly active: boolean;
  readonly isPreview: boolean;
  readonly timeZone: string;
  readonly hemisphere: "north" | "south";
  readonly localDate: LocalCalendarDate;
  readonly lunarDate: LunarCalendarDate | null;
  readonly season: SeasonDescriptor;
  readonly solarTerm: SolarTermDescriptor;
  readonly isSolarTermDay: boolean;
  readonly festival: FestivalDescriptor | null;
  readonly accentHex: string;
  readonly secondaryHex: string;
  readonly particleKind: SeasonalParticleKind;
  readonly accumulationKind: SeasonalAccumulationKind;
  readonly propKind: SeasonalPropKind;
  readonly propNameZh: string;
  readonly propNameEn: string;
  readonly propHintZh: string;
  readonly propHintEn: string;
  readonly petAccessory: PetAccessoryKind;
  readonly badgeZh: string;
  readonly badgeEn: string;
  readonly greetingZh: string;
  readonly greetingEn: string;
  readonly clickMessagesZh: readonly string[];
  readonly petMessagesZh: readonly string[];
}

/**
 * Standard compressed Chinese Lunar table for years 1900..2100 (201 entries).
 * Bit layout per entry:
 * - bits 0..3: leap month number (0 if none, 1..12)
 * - bits 4..15: month sizes for lunar months 12..1 (1 = 30 days, 0 = 29 days)
 * - bit 16: leap month size (1 = 30 days, 0 = 29 days)
 */
const LUNAR_INFO_1900_2100: readonly number[] = [
  0x04bd8, 0x04ae0, 0x0a570, 0x054d5, 0x0d260, 0x0d950, 0x16554, 0x056a0, 0x09ad0, 0x055d2, 0x04ae0,
  0x0a5b6, 0x0a4d0, 0x0d250, 0x1d255, 0x0b540, 0x0d6a0, 0x0ada2, 0x095b0, 0x14977, 0x04970, 0x0a4b0,
  0x0b4b5, 0x06a50, 0x06d40, 0x1ab54, 0x02b60, 0x09570, 0x052f2, 0x04970, 0x06566, 0x0d4a0, 0x0ea50,
  0x06e95, 0x05ad0, 0x02b60, 0x186e3, 0x092e0, 0x1c8d7, 0x0c950, 0x0d4a0, 0x1d8a6, 0x0b550, 0x056a0,
  0x1a5b4, 0x025d0, 0x092d0, 0x0d2b2, 0x0a950, 0x0b557, 0x06ca0, 0x0b550, 0x15355, 0x04da0, 0x0a5b0,
  0x14573, 0x052b0, 0x0a9a8, 0x0e950, 0x06aa0, 0x0aea6, 0x0ab50, 0x04b60, 0x0aae4, 0x0a570, 0x05260,
  0x0f263, 0x0d950, 0x05b57, 0x056a0, 0x096d0, 0x04dd5, 0x04ad0, 0x0a4d0, 0x0d4d4, 0x0d250, 0x0d558,
  0x0b540, 0x0b6a0, 0x195a6, 0x095b0, 0x049b0, 0x0a974, 0x0a4b0, 0x0b27a, 0x06a50, 0x06d40, 0x0af46,
  0x0ab60, 0x09570, 0x04af5, 0x04970, 0x064b0, 0x074a3, 0x0ea50, 0x06b58, 0x05ac0, 0x0ab60, 0x096d5,
  0x092e0, 0x0c960, 0x0d954, 0x0d4a0, 0x0da50, 0x07552, 0x056a0, 0x0abb7, 0x025d0, 0x092d0, 0x0cab5,
  0x0a950, 0x0b4a0, 0x0baa4, 0x0ad50, 0x055d9, 0x04ba0, 0x0a5b0, 0x15176, 0x052b0, 0x0a930, 0x07954,
  0x06aa0, 0x0ad50, 0x05b52, 0x04b60, 0x0a6e6, 0x0a4e0, 0x0d260, 0x0ea65, 0x0d530, 0x05aa0, 0x076a3,
  0x096d0, 0x04afb, 0x04ad0, 0x0a4d0, 0x1d0b6, 0x0d250, 0x0d520, 0x0dd45, 0x0b5a0, 0x056d0, 0x055b2,
  0x049b0, 0x0a577, 0x0a4b0, 0x0aa50, 0x1b255, 0x06d20, 0x0ada0, 0x14b63, 0x09370, 0x049f8, 0x04970,
  0x064b0, 0x168a6, 0x0ea50, 0x06b20, 0x1a6c4, 0x0aae0, 0x0a2e0, 0x0d2e3, 0x0c960, 0x0d557, 0x0d4a0,
  0x0da50, 0x05d55, 0x056a0, 0x0a6d0, 0x055d4, 0x052d0, 0x0a9b8, 0x0a950, 0x0b4a0, 0x0b6a6, 0x0ad50,
  0x055a0, 0x0aba4, 0x0a5b0, 0x052b0, 0x0b273, 0x06930, 0x07337, 0x06aa0, 0x0ad50, 0x14b55, 0x04b60,
  0x0a570, 0x054e4, 0x0d160, 0x0e968, 0x0d520, 0x0daa0, 0x16aa6, 0x056d0, 0x04ae0, 0x0a9d4, 0x0a2d0,
  0x0d150, 0x0f252, 0x0d520,
];

const LUNAR_MONTH_NAMES_ZH = [
  "",
  "正月",
  "二月",
  "三月",
  "四月",
  "五月",
  "六月",
  "七月",
  "八月",
  "九月",
  "十月",
  "冬月",
  "腊月",
] as const;

const LUNAR_DAY_NAMES_ZH = [
  "",
  "初一",
  "初二",
  "初三",
  "初四",
  "初五",
  "初六",
  "初七",
  "初八",
  "初九",
  "初十",
  "十一",
  "十二",
  "十三",
  "十四",
  "十五",
  "十六",
  "十七",
  "十八",
  "十九",
  "二十",
  "廿一",
  "廿二",
  "廿三",
  "廿四",
  "廿五",
  "廿六",
  "廿七",
  "廿八",
  "廿九",
  "三十",
] as const;

const SOUTHERN_TIMEZONE_PREFIXES = ["Australia/", "Antarctica/", "America/Argentina/"] as const;

const SOUTHERN_TIMEZONE_EXACT = new Set<string>([
  // South America (south of equator)
  "America/Buenos_Aires",
  "America/Catamarca",
  "America/Cordoba",
  "America/Jujuy",
  "America/Mendoza",
  "America/Rosario",
  "America/Santiago",
  "America/Punta_Arenas",
  "America/Coyhaique",
  "America/Sao_Paulo",
  "America/Bahia",
  "America/Fortaleza",
  "America/Recife",
  "America/Maceio",
  "America/Belem",
  "America/Araguaina",
  "America/Santarem",
  "America/Cuiaba",
  "America/Campo_Grande",
  "America/Porto_Velho",
  "America/Manaus",
  "America/Rio_Branco",
  "America/Eirunepe",
  "America/Noronha",
  "America/Montevideo",
  "America/Asuncion",
  "America/La_Paz",
  "America/Lima",
  "America/Guayaquil",
  "Brazil/Acre",
  "Brazil/DeNoronha",
  "Brazil/East",
  "Brazil/West",
  "Chile/Continental",
  "Chile/EasterIsland",
  // Maritime Southeast Asia & Timor (south of equator)
  "Asia/Jakarta",
  "Asia/Makassar",
  "Asia/Jayapura",
  "Asia/Dili",
  "Asia/Ujung_Pandang",
  // Southern & East/Central Africa (south of equator)
  "Africa/Johannesburg",
  "Africa/Harare",
  "Africa/Maputo",
  "Africa/Windhoek",
  "Africa/Lusaka",
  "Africa/Nairobi",
  "Africa/Dar_es_Salaam",
  "Africa/Kigali",
  "Africa/Bujumbura",
  "Africa/Lubumbashi",
  "Africa/Kinshasa",
  "Africa/Luanda",
  "Africa/Gaborone",
  "Africa/Maseru",
  "Africa/Mbabane",
  "Africa/Blantyre",
  "Africa/Brazzaville",
  // Indian Ocean (south of equator)
  "Indian/Antananarivo",
  "Indian/Mauritius",
  "Indian/Reunion",
  "Indian/Comoro",
  "Indian/Mayotte",
  "Indian/Cocos",
  "Indian/Christmas",
  "Indian/Kerguelen",
  "Indian/Mahe",
  "Indian/Chagos",
  // Oceania & South Pacific
  "Pacific/Auckland",
  "Pacific/Chatham",
  "Pacific/Fiji",
  "Pacific/Tongatapu",
  "Pacific/Apia",
  "Pacific/Tahiti",
  "Pacific/Noumea",
  "Pacific/Easter",
  "Pacific/Galapagos",
  "Pacific/Port_Moresby",
  "Pacific/Bougainville",
  "Pacific/Guadalcanal",
  "Pacific/Efate",
  "Pacific/Pago_Pago",
  "Pacific/Samoa",
  "Pacific/Rarotonga",
  "Pacific/Niue",
  "Pacific/Pitcairn",
  "Pacific/Gambier",
  "Pacific/Marquesas",
  "Pacific/Wallis",
  "Pacific/Funafuti",
  "Pacific/Norfolk",
  "Pacific/Fakaofo",
  "Pacific/Kanton",
  "Pacific/Enderbury",
  "NZ",
  "NZ-CHAT",
  // South Atlantic
  "Atlantic/Stanley",
  "Atlantic/St_Helena",
  "Atlantic/South_Georgia",
]);

export function resolveHostTimeZone(override?: string | null): string {
  if (typeof override === "string" && override.trim().length > 0) {
    return override.trim();
  }
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

export function detectHemisphereFromTimeZone(timeZone: string): "north" | "south" {
  const normalized = timeZone.trim();
  if (SOUTHERN_TIMEZONE_EXACT.has(normalized)) {
    return "south";
  }
  for (const prefix of SOUTHERN_TIMEZONE_PREFIXES) {
    if (normalized.startsWith(prefix)) {
      return "south";
    }
  }
  return "north";
}

export function flipSeasonForSouthernHemisphere(season: SeasonId): SeasonId {
  switch (season) {
    case "spring":
      return "autumn";
    case "summer":
      return "winter";
    case "autumn":
      return "spring";
    case "winter":
      return "summer";
  }
}

export function resolveLocalCalendarDate(now: Date, timeZone?: string | null): LocalCalendarDate {
  const tz = resolveHostTimeZone(timeZone);
  try {
    const formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      hour12: false,
    });
    const parts = formatter.formatToParts(now);
    const getNum = (type: string, fallback: number): number => {
      const hit = parts.find((p) => p.type === type)?.value;
      const parsed = hit ? Number.parseInt(hit, 10) : Number.NaN;
      return Number.isFinite(parsed) ? parsed : fallback;
    };
    const rawHour = getNum("hour", now.getHours());
    return {
      year: getNum("year", now.getFullYear()),
      month: getNum("month", now.getMonth() + 1),
      day: getNum("day", now.getDate()),
      hour: rawHour === 24 ? 0 : rawHour,
      timeZone: tz,
    };
  } catch {
    return {
      year: now.getFullYear(),
      month: now.getMonth() + 1,
      day: now.getDate(),
      hour: now.getHours(),
      timeZone: "UTC",
    };
  }
}

/**
 * Compute apparent ecliptic solar longitude in degrees [0, 360) for a UTC timestamp
 * (Meeus low-precision formula, accurate to ~0.01° / < 15 minutes for all 24 solar terms).
 */
export function computeSolarLongitudeDeg(date: Date): number {
  const jd = date.getTime() / 86_400_000 + 2_440_587.5;
  const n = jd - 2_451_545.0; // days since J2000.0
  const L = (((280.46 + 0.9856474 * n) % 360) + 360) % 360;
  const gDeg = (((357.528 + 0.9856003 * n) % 360) + 360) % 360;
  const g = (gDeg * Math.PI) / 180;
  const lambda = L + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g);
  return ((lambda % 360) + 360) % 360;
}

const WALL_CLOCK_FORMATTER_CACHE = new Map<string, Intl.DateTimeFormat>();

function getWallClockFormatter(timeZone: string): Intl.DateTimeFormat | null {
  const cached = WALL_CLOCK_FORMATTER_CACHE.get(timeZone);
  if (cached) return cached;
  try {
    const formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    if (WALL_CLOCK_FORMATTER_CACHE.size > 64) {
      WALL_CLOCK_FORMATTER_CACHE.clear();
    }
    WALL_CLOCK_FORMATTER_CACHE.set(timeZone, formatter);
    return formatter;
  } catch {
    return null;
  }
}

function readWallClockAsUtcMs(utcMs: number, formatter: Intl.DateTimeFormat): number {
  const parts = formatter.formatToParts(new Date(utcMs));
  const getNum = (type: string): number => {
    const hit = parts.find((p) => p.type === type)?.value;
    return hit ? Number.parseInt(hit, 10) : 0;
  };
  const hour = getNum("hour");
  return Date.UTC(
    getNum("year"),
    getNum("month") - 1,
    getNum("day"),
    hour === 24 ? 0 : hour,
    getNum("minute"),
    getNum("second"),
  );
}

/**
 * Convert a local wall-clock timestamp in `timeZone` to its exact UTC Date,
 * accurately handling fractional-hour offsets (e.g. +05:30, +05:45, +12:45)
 * and 23h/25h DST transition days.
 */
export function localWallToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  timeZone: string,
): Date {
  const targetWallMs = Date.UTC(year, month - 1, day, hour, minute, second);
  const formatter = getWallClockFormatter(timeZone);
  if (!formatter) {
    return new Date(targetWallMs);
  }
  let guessMs = targetWallMs;
  for (let i = 0; i < 4; i += 1) {
    const observedWallMs = readWallClockAsUtcMs(guessMs, formatter);
    const diff = targetWallMs - observedWallMs;
    if (diff === 0) break;
    guessMs += diff;
  }
  return new Date(guessMs);
}

/**
 * Resolve the active 24 Solar Term at the given timestamp, plus whether the local calendar day
 * crosses that term's exact 15° boundary.
 */
export function resolveSolarTerm(
  now: Date,
  timeZone?: string | null,
): {
  readonly term: SolarTermDescriptor;
  readonly isExactDay: boolean;
  readonly longitudeDeg: number;
} {
  const local = resolveLocalCalendarDate(now, timeZone);
  const localStartUtc = localWallToUtc(local.year, local.month, local.day, 0, 0, 0, local.timeZone);
  const localMidUtc = localWallToUtc(local.year, local.month, local.day, 12, 0, 0, local.timeZone);
  const localEndUtc = localWallToUtc(
    local.year,
    local.month,
    local.day,
    23,
    59,
    59,
    local.timeZone,
  );

  const lonStart = computeSolarLongitudeDeg(localStartUtc);
  const lonEnd = computeSolarLongitudeDeg(localEndUtc);
  const lonMid = computeSolarLongitudeDeg(localMidUtc);

  const bucketOf = (deg: number) => Math.floor(((((deg - 285) % 360) + 360) % 360) / 15) % 24;
  const startBucket = bucketOf(lonStart);
  const endBucket = bucketOf(lonEnd);
  const isExactDay = startBucket !== endBucket;
  const activeBucket = isExactDay ? endBucket : bucketOf(lonMid);
  return {
    term: SOLAR_TERMS[activeBucket] ?? SOLAR_TERMS[0]!,
    isExactDay,
    longitudeDeg: lonMid,
  };
}

function lunarLeapMonth(year: number): number {
  return (LUNAR_INFO_1900_2100[year - 1900] ?? 0) & 0xf;
}

function lunarLeapMonthDays(year: number): number {
  if (lunarLeapMonth(year) === 0) return 0;
  return ((LUNAR_INFO_1900_2100[year - 1900] ?? 0) & 0x10000) !== 0 ? 30 : 29;
}

function lunarMonthDays(year: number, month: number): number {
  return ((LUNAR_INFO_1900_2100[year - 1900] ?? 0) & (0x10000 >> month)) !== 0 ? 30 : 29;
}

function lunarYearDays(year: number): number {
  const info = LUNAR_INFO_1900_2100[year - 1900] ?? 0;
  let sum = 348; // 12 * 29
  for (let bit = 0x8000; bit > 0x8; bit >>= 1) {
    if ((info & bit) !== 0) sum += 1;
  }
  return sum + lunarLeapMonthDays(year);
}

function formatLunarDate(
  lunarYear: number,
  lunarMonth: number,
  lunarDay: number,
  isLeapMonth: boolean,
  isLunarNewYearEve: boolean,
): LunarCalendarDate {
  const monthLabel = `${isLeapMonth ? "闰" : ""}${LUNAR_MONTH_NAMES_ZH[lunarMonth] ?? `${lunarMonth}月`}`;
  const dayLabel = LUNAR_DAY_NAMES_ZH[lunarDay] ?? `${lunarDay}`;
  return {
    year: lunarYear,
    month: lunarMonth,
    day: lunarDay,
    isLeapMonth,
    isLunarNewYearEve,
    labelZh: `${monthLabel}${dayLabel}`,
  };
}

let cachedChineseLunarFormatter: Intl.DateTimeFormat | null | undefined;

function getChineseLunarFormatter(): Intl.DateTimeFormat | null {
  if (cachedChineseLunarFormatter !== undefined) return cachedChineseLunarFormatter;
  try {
    const formatter = new Intl.DateTimeFormat("en-u-ca-chinese", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "numeric",
      day: "numeric",
    });
    const resolvedCalendar = formatter.resolvedOptions().calendar;
    cachedChineseLunarFormatter = resolvedCalendar === "chinese" ? formatter : null;
  } catch {
    cachedChineseLunarFormatter = null;
  }
  return cachedChineseLunarFormatter;
}

function parseIntlChineseLunarParts(
  formatter: Intl.DateTimeFormat,
  utcNoonDate: Date,
): {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly isLeapMonth: boolean;
} | null {
  const parts = formatter.formatToParts(utcNoonDate);
  const rawYear =
    parts.find((p) => (p.type as string) === "relatedYear")?.value ??
    parts.find((p) => p.type === "year")?.value ??
    "";
  const rawMonth = parts.find((p) => p.type === "month")?.value ?? "";
  const rawDay = parts.find((p) => p.type === "day")?.value ?? "";

  const yearMatch = rawYear.match(/\d{4}/);
  const monthMatch = rawMonth.match(/^(\d{1,2})(bis)?$/i);
  const dayMatch = rawDay.match(/^(\d{1,2})$/);
  if (!yearMatch || !monthMatch || !dayMatch) return null;

  const year = Number.parseInt(yearMatch[0], 10);
  const month = Number.parseInt(monthMatch[1]!, 10);
  const day = Number.parseInt(dayMatch[1]!, 10);
  const isLeapMonth = Boolean(monthMatch[2]);
  if (!Number.isFinite(year) || month < 1 || month > 12 || day < 1 || day > 30) {
    return null;
  }
  return { year, month, day, isLeapMonth };
}

/**
 * Table-based fallback Chinese Lunar converter (1900-01-31 through 2100-12-31).
 * Builds an explicit ordered month list per lunar year (including any leap month)
 * so leap-month transitions and leap-month day 1 never drift or skip.
 */
export function solarToLunarFromTable(
  year: number,
  month: number,
  day: number,
): LunarCalendarDate | null {
  if (year < 1900 || year > 2100) return null;
  const baseUtc = Date.UTC(1900, 0, 31);
  const targetUtc = Date.UTC(year, month - 1, day);
  let offset = Math.round((targetUtc - baseUtc) / 86_400_000);
  if (offset < 0) return null;

  let lunarYear = 1900;
  for (; lunarYear <= 2100; lunarYear += 1) {
    const daysInYear = lunarYearDays(lunarYear);
    if (offset < daysInYear) break;
    offset -= daysInYear;
  }
  if (lunarYear > 2100) return null;

  const leap = lunarLeapMonth(lunarYear);
  const orderedMonths: Array<{
    readonly month: number;
    readonly isLeapMonth: boolean;
    readonly days: number;
  }> = [];
  for (let m = 1; m <= 12; m += 1) {
    orderedMonths.push({ month: m, isLeapMonth: false, days: lunarMonthDays(lunarYear, m) });
    if (m === leap) {
      orderedMonths.push({ month: m, isLeapMonth: true, days: lunarLeapMonthDays(lunarYear) });
    }
  }

  for (const entry of orderedMonths) {
    if (offset < entry.days) {
      const lunarDay = offset + 1;
      const twelfthMonthDays = lunarMonthDays(lunarYear, 12);
      const isLunarNewYearEve =
        !entry.isLeapMonth && entry.month === 12 && lunarDay === twelfthMonthDays;
      return formatLunarDate(
        lunarYear,
        entry.month,
        lunarDay,
        entry.isLeapMonth,
        isLunarNewYearEve,
      );
    }
    offset -= entry.days;
  }
  return null;
}

/**
 * Convert a Gregorian calendar date (1900-01-31 through 2100-12-31) to Chinese Lunar date.
 * Prefers ICU/Purple Mountain Observatory `Intl.DateTimeFormat("en-u-ca-chinese")` with
 * exact next-day New Year's Eve detection, falling back to `solarToLunarFromTable`.
 */
export function solarToLunar(year: number, month: number, day: number): LunarCalendarDate | null {
  if (year < 1900 || year > 2100) return null;
  if (year === 1900 && month === 1 && day < 31) return null;

  const formatter = getChineseLunarFormatter();
  if (formatter) {
    const todayNoon = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
    const parsed = parseIntlChineseLunarParts(formatter, todayNoon);
    if (parsed) {
      const tomorrowNoon = new Date(Date.UTC(year, month - 1, day + 1, 12, 0, 0));
      const tomorrowParsed = parseIntlChineseLunarParts(formatter, tomorrowNoon);
      const isLunarNewYearEve =
        tomorrowParsed !== null
          ? !tomorrowParsed.isLeapMonth && tomorrowParsed.month === 1 && tomorrowParsed.day === 1
          : !parsed.isLeapMonth &&
            parsed.month === 12 &&
            parsed.day === lunarMonthDays(parsed.year, 12);
      return formatLunarDate(
        parsed.year,
        parsed.month,
        parsed.day,
        parsed.isLeapMonth,
        isLunarNewYearEve,
      );
    }
  }

  return solarToLunarFromTable(year, month, day);
}

/** Anonymous Gregorian Meeus/Jones/Butcher Easter algorithm. */
export function resolveEasterMonthDay(year: number): {
  readonly month: number;
  readonly day: number;
} {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return { month, day };
}

export function resolveFestivalForDate(input: {
  readonly localDate: LocalCalendarDate;
  readonly lunarDate: LunarCalendarDate | null;
  readonly solarTermId: SolarTermId;
  readonly isSolarTermDay: boolean;
  readonly scope: SeasonalFestivalScope;
}): FestivalDescriptor | null {
  if (input.scope === "solar-only") return null;
  const allowChinese = input.scope === "all" || input.scope === "chinese";
  const allowWestern = input.scope === "all" || input.scope === "western";
  const { year, month, day } = input.localDate;
  const lunar = input.lunarDate;

  // 0. Global New Year (新年快乐 / Happy New Year):
  // Included in "all", "chinese" (Chinese + New Year), and "western" (Western + New Year);
  // excluded only under "solar-only".
  if (month === 1 && day === 1) {
    return FESTIVALS_CATALOG["new-year"];
  }

  // 1. Chinese traditional festivals (lunar + Qingming)
  if (allowChinese) {
    if (
      lunar &&
      (lunar.isLunarNewYearEve ||
        (!lunar.isLeapMonth && lunar.month === 1 && lunar.day >= 1 && lunar.day <= 7))
    ) {
      return FESTIVALS_CATALOG["spring-festival"];
    }
    if (lunar && !lunar.isLeapMonth && lunar.month === 1 && lunar.day === 15) {
      return FESTIVALS_CATALOG["lantern-festival"];
    }
    if (input.solarTermId === "qingming" && input.isSolarTermDay) {
      return FESTIVALS_CATALOG.qingming;
    }
    if (lunar && !lunar.isLeapMonth && lunar.month === 5 && lunar.day === 5) {
      return FESTIVALS_CATALOG["dragon-boat"];
    }
    if (lunar && !lunar.isLeapMonth && lunar.month === 7 && lunar.day === 7) {
      return FESTIVALS_CATALOG.qixi;
    }
    if (lunar && !lunar.isLeapMonth && lunar.month === 8 && lunar.day === 15) {
      return FESTIVALS_CATALOG["mid-autumn"];
    }
    if (lunar && !lunar.isLeapMonth && lunar.month === 9 && lunar.day === 9) {
      return FESTIVALS_CATALOG["double-ninth"];
    }
  }

  // 2. Western festivals (4 items: Valentine's, Easter, Halloween, Christmas)
  if (allowWestern) {
    if (month === 2 && day === 14) {
      return FESTIVALS_CATALOG.valentines;
    }
    const easter = resolveEasterMonthDay(year);
    if (month === easter.month && (day === easter.day || day === easter.day - 1)) {
      return FESTIVALS_CATALOG.easter;
    }
    if ((month === 10 && (day === 30 || day === 31)) || (month === 11 && day === 1)) {
      return FESTIVALS_CATALOG.halloween;
    }
    if (month === 12 && day >= 23 && day <= 26) {
      return FESTIVALS_CATALOG.christmas;
    }
  }

  return null;
}

const PREVIEW_FESTIVAL_BASE_SEASON: Readonly<
  Record<FestivalId, { season: SeasonId; solarTermId: SolarTermId }>
> = {
  "spring-festival": { season: "winter", solarTermId: "lichun" },
  "lantern-festival": { season: "spring", solarTermId: "yushui" },
  qingming: { season: "spring", solarTermId: "qingming" },
  "dragon-boat": { season: "summer", solarTermId: "mangzhong" },
  qixi: { season: "summer", solarTermId: "liqiu" },
  "mid-autumn": { season: "autumn", solarTermId: "qiufen" },
  "double-ninth": { season: "autumn", solarTermId: "hanlu" },
  "new-year": { season: "winter", solarTermId: "xiaohan" },
  valentines: { season: "spring", solarTermId: "lichun" },
  easter: { season: "spring", solarTermId: "chunfen" },
  halloween: { season: "autumn", solarTermId: "shuangjiang" },
  christmas: { season: "winter", solarTermId: "dongzhi" },
};

const PREVIEW_SEASON_SOLAR_TERM: Readonly<Record<SeasonId, SolarTermId>> = {
  spring: "chunfen",
  summer: "xiazhi",
  autumn: "qiufen",
  winter: "daxue",
};

function findSolarTermById(id: SolarTermId): SolarTermDescriptor {
  return SOLAR_TERMS.find((item) => item.id === id) ?? SOLAR_TERMS[0]!;
}

/**
 * Resolve the complete seasonal + solar term + festival scene snapshot for Prismux UI & pet plugins.
 */
export function resolveSeasonalSnapshot(
  input: {
    readonly now?: Date;
    readonly timeZone?: string | null;
    readonly config?: Partial<SeasonalAtmosphereConfig> | null;
  } = {},
): SeasonalSceneSnapshot {
  const now = input.now ?? new Date();
  const cfg = normalizeSeasonalAtmosphereConfig(input.config, DEFAULT_SEASONAL_ATMOSPHERE_CONFIG);
  const localDate = resolveLocalCalendarDate(now, input.timeZone);
  const hemisphere: "north" | "south" =
    cfg.hemisphere === "auto" ? detectHemisphereFromTimeZone(localDate.timeZone) : cfg.hemisphere;
  const lunarDate = solarToLunar(localDate.year, localDate.month, localDate.day);
  const liveSolar = resolveSolarTerm(now, localDate.timeZone);

  let seasonId: SeasonId =
    hemisphere === "south"
      ? flipSeasonForSouthernHemisphere(liveSolar.term.seasonNorth)
      : liveSolar.term.seasonNorth;
  let solarTerm = liveSolar.term;
  let isSolarTermDay = liveSolar.isExactDay;
  let festival: FestivalDescriptor | null = null;
  let isPreview = false;

  if (cfg.previewOverride !== null) {
    isPreview = true;
    if (cfg.previewOverride.startsWith("season:")) {
      const forcedSeason = cfg.previewOverride.slice("season:".length) as SeasonId;
      seasonId = forcedSeason in SEASONS_CATALOG ? forcedSeason : seasonId;
      solarTerm = findSolarTermById(PREVIEW_SEASON_SOLAR_TERM[seasonId]);
      isSolarTermDay = false;
      festival = null;
    } else if (cfg.previewOverride.startsWith("solar-term:")) {
      const forcedTermId = cfg.previewOverride.slice("solar-term:".length) as SolarTermId;
      const foundTerm = SOLAR_TERMS.find((item) => item.id === forcedTermId);
      if (foundTerm) {
        solarTerm = foundTerm;
        seasonId =
          hemisphere === "south"
            ? flipSeasonForSouthernHemisphere(foundTerm.seasonNorth)
            : foundTerm.seasonNorth;
        isSolarTermDay = true;
        festival = null;
      }
    } else if (cfg.previewOverride.startsWith("festival:")) {
      const forcedFestivalId = cfg.previewOverride.slice("festival:".length) as FestivalId;
      const forcedFestival = FESTIVALS_CATALOG[forcedFestivalId] ?? null;
      if (forcedFestival) {
        festival = forcedFestival;
        const base = PREVIEW_FESTIVAL_BASE_SEASON[forcedFestivalId];
        seasonId = base.season;
        solarTerm = findSolarTermById(base.solarTermId);
        isSolarTermDay = false;
      }
    }
  } else {
    festival = resolveFestivalForDate({
      localDate,
      lunarDate,
      solarTermId: solarTerm.id,
      isSolarTermDay,
      scope: cfg.festivalScope,
    });
  }

  const season = SEASONS_CATALOG[seasonId];
  const active = cfg.enabled;

  if (festival) {
    return {
      enabled: cfg.enabled,
      active,
      isPreview,
      timeZone: localDate.timeZone,
      hemisphere,
      localDate,
      lunarDate,
      season,
      solarTerm,
      isSolarTermDay,
      festival,
      accentHex: festival.accentHex,
      secondaryHex: festival.secondaryHex,
      particleKind: festival.particleKind,
      accumulationKind: season.accumulationKind,
      propKind: festival.propKind,
      propNameZh: festival.propNameZh,
      propNameEn: festival.propNameEn,
      propHintZh: festival.propHintZh,
      propHintEn: festival.propHintEn,
      petAccessory: festival.petAccessory,
      badgeZh: festival.badgeZh,
      badgeEn: festival.badgeEn,
      greetingZh: festival.greetingZh,
      greetingEn: festival.greetingEn,
      clickMessagesZh: festival.clickSurprisesZh,
      petMessagesZh: festival.petInteractionsZh,
    };
  }

  return {
    enabled: cfg.enabled,
    active,
    isPreview,
    timeZone: localDate.timeZone,
    hemisphere,
    localDate,
    lunarDate,
    season,
    solarTerm,
    isSolarTermDay,
    festival: null,
    accentHex: season.accentHex,
    secondaryHex: season.accentHex,
    particleKind: season.particleKind,
    accumulationKind: season.accumulationKind,
    propKind: season.propKind,
    propNameZh: season.propNameZh,
    propNameEn: season.propNameEn,
    propHintZh: `${season.propNameZh} · 点击互动`,
    propHintEn: `${season.propNameEn} · Tap to interact`,
    petAccessory: season.petAccessory,
    badgeZh: `${season.nameZh} · ${solarTerm.nameZh}`,
    badgeEn: `${season.nameEn} · ${solarTerm.nameEn}`,
    greetingZh: solarTerm.poeticZh,
    greetingEn: solarTerm.poeticEn,
    clickMessagesZh: season.clickMessagesZh,
    petMessagesZh: season.petMessagesZh,
  };
}
