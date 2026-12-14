/**
 * Catalog of Prismux native seasons, 24 Chinese solar terms, and 12 Chinese & Western
 * festival easter eggs with rich interactive prop metadata and optional pet-plugin hooks.
 */

export type SeasonId = "spring" | "summer" | "autumn" | "winter";

export type SolarTermId =
  | "xiaohan"
  | "dahan"
  | "lichun"
  | "yushui"
  | "jingzhe"
  | "chunfen"
  | "qingming"
  | "guyu"
  | "lixia"
  | "xiaoman"
  | "mangzhong"
  | "xiazhi"
  | "xiaoshu"
  | "dashu"
  | "liqiu"
  | "chushu"
  | "bailu"
  | "qiufen"
  | "hanlu"
  | "shuangjiang"
  | "lidong"
  | "xiaoxue"
  | "daxue"
  | "dongzhi";

export type FestivalCulture = "chinese" | "western";

/**
 * Emotional & cultural tone for festival welcome greetings and UI atmosphere:
 * - `festive`: joyful, celebratory (Spring Festival, Lantern, Mid-Autumn, New Year, Easter, Christmas)
 * - `warm`: gentle, respectful, or romantic (Dragon Boat「安康」, Qixi, Double Ninth「安康」, Valentine's)
 * - `solemn`: quiet, contemplative, remembrance-respectful (Qingming — NEVER uses "Happy" / "快乐" / celebratory copy!)
 * - `playful`: whimsical & mischievous (Halloween)
 */
export type FestivalAtmosphereTone = "festive" | "warm" | "solemn" | "playful";

export type FestivalId =
  | "spring-festival"
  | "lantern-festival"
  | "qingming"
  | "dragon-boat"
  | "qixi"
  | "mid-autumn"
  | "double-ninth"
  | "new-year"
  | "valentines"
  | "easter"
  | "halloween"
  | "christmas";

export type SeasonalAtmosphereIntensity = "full" | "props-only" | "badge-only";
export type SeasonalFestivalScope = "all" | "chinese" | "western" | "solar-only";
export type SeasonalHemisphere = "auto" | "north" | "south";

export type SeasonalPreviewPresetId =
  | `season:${SeasonId}`
  | `solar-term:${SolarTermId}`
  | `festival:${FestivalId}`;

export type SeasonalAccumulationKind =
  | "sakura-petals"
  | "summer-dew"
  | "autumn-leaves"
  | "winter-snow";

export type SeasonalParticleKind =
  | "sakura"
  | "fireflies"
  | "maple-leaves"
  | "snow"
  | "fireworks"
  | "lantern-sparks"
  | "willow-rain"
  | "river-petals"
  | "starlight"
  | "osmanthus"
  | "chrysanthemum"
  | "confetti"
  | "hearts"
  | "pastel-sparkles"
  | "spooky-bats";

export type SeasonalPropKind =
  | "spring-chime"
  | "summer-watermelon"
  | "autumn-leaves-pile"
  | "winter-snowman"
  | "spring-lantern"
  | "riddle-lantern"
  | "qingming-kite"
  | "dragon-boat"
  | "qixi-bridge"
  | "mid-autumn-moon"
  | "chongyang-chrysanthemum"
  | "new-year-popper"
  | "valentine-letter"
  | "easter-basket"
  | "halloween-pumpkin"
  | "christmas-tree";

export type PetAccessoryKind =
  | "none"
  | "sakura-clip"
  | "sunglasses"
  | "maple-leaf"
  | "winter-scarf"
  | "fu-hat"
  | "mini-lantern"
  | "willow-wreath"
  | "dragon-headband"
  | "star-ribbon"
  | "jade-rabbit-ears"
  | "chrysanthemum-pin"
  | "party-cone"
  | "rose-bow"
  | "easter-ears"
  | "witch-hat"
  | "santa-hat";

export interface SeasonalAtmosphereConfig {
  readonly enabled: boolean;
  readonly intensity: SeasonalAtmosphereIntensity;
  readonly festivalScope: SeasonalFestivalScope;
  readonly hemisphere: SeasonalHemisphere;
  /** Optional force-preview override for exploring all seasons & festivals anytime (`null` = live timezone clock). */
  readonly previewOverride: SeasonalPreviewPresetId | null;
}

export const DEFAULT_SEASONAL_ATMOSPHERE_CONFIG: Readonly<SeasonalAtmosphereConfig> = {
  enabled: true,
  intensity: "full",
  festivalScope: "all",
  hemisphere: "auto",
  previewOverride: null,
};

export interface SolarTermDescriptor {
  readonly id: SolarTermId;
  /** Target apparent solar longitude in degrees (0° = 春分, 285° = 小寒, 315° = 立春...). */
  readonly longitudeDeg: number;
  readonly seasonNorth: SeasonId;
  readonly nameZh: string;
  readonly nameEn: string;
  readonly poeticZh: string;
  readonly poeticEn: string;
}

export interface SeasonDescriptor {
  readonly id: SeasonId;
  readonly nameZh: string;
  readonly nameEn: string;
  readonly accentHex: string;
  readonly softGlowRgba: string;
  readonly accumulationKind: SeasonalAccumulationKind;
  readonly accumulationLabelZh: string;
  readonly accumulationLabelEn: string;
  readonly particleKind: SeasonalParticleKind;
  readonly propKind: SeasonalPropKind;
  readonly propNameZh: string;
  readonly propNameEn: string;
  readonly petAccessory: PetAccessoryKind;
  readonly greetingZh: string;
  readonly greetingEn: string;
  readonly clickMessagesZh: readonly string[];
  readonly petMessagesZh: readonly string[];
}

export interface FestivalDescriptor {
  readonly id: FestivalId;
  readonly culture: FestivalCulture;
  readonly tone: FestivalAtmosphereTone;
  readonly nameZh: string;
  readonly nameEn: string;
  readonly badgeZh: string;
  readonly badgeEn: string;
  readonly accentHex: string;
  readonly secondaryHex: string;
  readonly particleKind: SeasonalParticleKind;
  readonly propKind: SeasonalPropKind;
  readonly propNameZh: string;
  readonly propNameEn: string;
  readonly propHintZh: string;
  readonly propHintEn: string;
  readonly petAccessory: PetAccessoryKind;
  readonly petActionLabelZh: string;
  readonly greetingZh: string;
  readonly greetingEn: string;
  /** 5 curated full-day welcome slogans (supporting `{name}` interpolation) matching `tone`. */
  readonly welcomeSlogansZh: readonly string[];
  readonly welcomeSlogansEn: readonly string[];
  readonly clickSurprisesZh: readonly string[];
  readonly petInteractionsZh: readonly string[];
}

export const SOLAR_TERMS: readonly SolarTermDescriptor[] = [
  {
    id: "xiaohan",
    longitudeDeg: 285,
    seasonNorth: "winter",
    nameZh: "小寒",
    nameEn: "Minor Cold",
    poeticZh: "雁北乡，鹊始巢，岁暮寒意渐深",
    poeticEn: "Frost deepens as winter nears its peak",
  },
  {
    id: "dahan",
    longitudeDeg: 300,
    seasonNorth: "winter",
    nameZh: "大寒",
    nameEn: "Major Cold",
    poeticZh: "岁末大寒，静待春归",
    poeticEn: "Deepest chill before spring returns",
  },
  {
    id: "lichun",
    longitudeDeg: 315,
    seasonNorth: "spring",
    nameZh: "立春",
    nameEn: "Start of Spring",
    poeticZh: "东风解冻，万物复苏",
    poeticEn: "East wind melts the frost; spring begins",
  },
  {
    id: "yushui",
    longitudeDeg: 330,
    seasonNorth: "spring",
    nameZh: "雨水",
    nameEn: "Rain Water",
    poeticZh: "好雨知时节，草木萌动",
    poeticEn: "Gentle rains awaken the shoots",
  },
  {
    id: "jingzhe",
    longitudeDeg: 345,
    seasonNorth: "spring",
    nameZh: "惊蛰",
    nameEn: "Awakening of Insects",
    poeticZh: "桃始华，春雷轻响",
    poeticEn: "Peach blossoms open to spring thunder",
  },
  {
    id: "chunfen",
    longitudeDeg: 0,
    seasonNorth: "spring",
    nameZh: "春分",
    nameEn: "Spring Equinox",
    poeticZh: "昼夜均而寒暑平，纸鸢乘风",
    poeticEn: "Day and night stand in gentle balance",
  },
  {
    id: "qingming",
    longitudeDeg: 15,
    seasonNorth: "spring",
    nameZh: "清明",
    nameEn: "Pure Brightness",
    poeticZh: "气清景明，细雨拂柳",
    poeticEn: "Clear skies and soft willow breezes",
  },
  {
    id: "guyu",
    longitudeDeg: 30,
    seasonNorth: "spring",
    nameZh: "谷雨",
    nameEn: "Grain Rain",
    poeticZh: "雨生百谷，暮春茶香",
    poeticEn: "Nourishing rain closes late spring",
  },
  {
    id: "lixia",
    longitudeDeg: 45,
    seasonNorth: "summer",
    nameZh: "立夏",
    nameEn: "Start of Summer",
    poeticZh: "槐序初临，晴昼渐长",
    poeticEn: "Bright days lengthen as summer begins",
  },
  {
    id: "xiaoman",
    longitudeDeg: 60,
    seasonNorth: "summer",
    nameZh: "小满",
    nameEn: "Grain Buds",
    poeticZh: "小得盈满，麦穗微黄",
    poeticEn: "Golden grains fill under warm sun",
  },
  {
    id: "mangzhong",
    longitudeDeg: 75,
    seasonNorth: "summer",
    nameZh: "芒种",
    nameEn: "Grain in Ear",
    poeticZh: "仲夏忙碌，风吹麦浪",
    poeticEn: "Midsummer breeze sweeps ripening fields",
  },
  {
    id: "xiazhi",
    longitudeDeg: 90,
    seasonNorth: "summer",
    nameZh: "夏至",
    nameEn: "Summer Solstice",
    poeticZh: "白昼最长，萤火微明",
    poeticEn: "Longest day gives way to firefly nights",
  },
  {
    id: "xiaoshu",
    longitudeDeg: 105,
    seasonNorth: "summer",
    nameZh: "小暑",
    nameEn: "Minor Heat",
    poeticZh: "温风至，蝉鸣清夏",
    poeticEn: "Warm breezes and cicada songs",
  },
  {
    id: "dashu",
    longitudeDeg: 120,
    seasonNorth: "summer",
    nameZh: "大暑",
    nameEn: "Major Heat",
    poeticZh: "腐草为萤，冰瓜消暑",
    poeticEn: "Height of summer; fireflies glow at dusk",
  },
  {
    id: "liqiu",
    longitudeDeg: 135,
    seasonNorth: "autumn",
    nameZh: "立秋",
    nameEn: "Start of Autumn",
    poeticZh: "凉风至，一叶知秋",
    poeticEn: "First cool breeze heralds autumn",
  },
  {
    id: "chushu",
    longitudeDeg: 150,
    seasonNorth: "autumn",
    nameZh: "处暑",
    nameEn: "End of Heat",
    poeticZh: "暑气渐消，天高云淡",
    poeticEn: "Summer heat fades beneath crisp clouds",
  },
  {
    id: "bailu",
    longitudeDeg: 165,
    seasonNorth: "autumn",
    nameZh: "白露",
    nameEn: "White Dew",
    poeticZh: "露凝而白，秋意初浓",
    poeticEn: "Cool nights bead crystal morning dew",
  },
  {
    id: "qiufen",
    longitudeDeg: 180,
    seasonNorth: "autumn",
    nameZh: "秋分",
    nameEn: "Autumn Equinox",
    poeticZh: "金风送爽，丹桂飘香",
    poeticEn: "Golden autumn air carries osmanthus scent",
  },
  {
    id: "hanlu",
    longitudeDeg: 195,
    seasonNorth: "autumn",
    nameZh: "寒露",
    nameEn: "Cold Dew",
    poeticZh: "菊有黄华，枫叶渐赤",
    poeticEn: "Maple leaves blush crimson in crisp air",
  },
  {
    id: "shuangjiang",
    longitudeDeg: 210,
    seasonNorth: "autumn",
    nameZh: "霜降",
    nameEn: "Frost's Descent",
    poeticZh: "草木黄落，晚秋微霜",
    poeticEn: "Late autumn frost paints the eaves",
  },
  {
    id: "lidong",
    longitudeDeg: 225,
    seasonNorth: "winter",
    nameZh: "立冬",
    nameEn: "Start of Winter",
    poeticZh: "水始冰，万物收藏",
    poeticEn: "Winter settles softly into quiet focus",
  },
  {
    id: "xiaoxue",
    longitudeDeg: 240,
    seasonNorth: "winter",
    nameZh: "小雪",
    nameEn: "Minor Snow",
    poeticZh: "虹藏不见，微雪初落",
    poeticEn: "First light snow drifts across the sky",
  },
  {
    id: "daxue",
    longitudeDeg: 255,
    seasonNorth: "winter",
    nameZh: "大雪",
    nameEn: "Major Snow",
    poeticZh: "仲冬瑞雪，屋檐渐白",
    poeticEn: "Quiet snowfall blankets the workspace",
  },
  {
    id: "dongzhi",
    longitudeDeg: 270,
    seasonNorth: "winter",
    nameZh: "冬至",
    nameEn: "Winter Solstice",
    poeticZh: "数九寒天，一阳来复",
    poeticEn: "Longest night turns gently back to light",
  },
];

export const SEASONS_CATALOG: Readonly<Record<SeasonId, SeasonDescriptor>> = {
  spring: {
    id: "spring",
    nameZh: "春",
    nameEn: "Spring",
    accentHex: "#f48fb1",
    softGlowRgba: "rgba(244, 143, 177, 0.24)",
    accumulationKind: "sakura-petals",
    accumulationLabelZh: "落樱花瓣",
    accumulationLabelEn: "Sakura petals",
    particleKind: "sakura",
    propKind: "spring-chime",
    propNameZh: "樱风铃",
    propNameEn: "Sakura Wind Chime",
    petAccessory: "sakura-clip",
    greetingZh: "春风拂檐，花瓣轻落",
    greetingEn: "Soft spring petals drift across the eaves",
    clickMessagesZh: [
      "叮铃～春风摇响了樱花风铃！",
      "一片粉樱落在了输入框屋檐上～",
      "春意正好，代码也像嫩芽一样发芽啦！",
    ],
    petMessagesZh: ["喵呜～扑到一片软绵绵的樱花瓣！", "叮铃铃～本喵摇响樱花风铃给主人听！"],
  },
  summer: {
    id: "summer",
    nameZh: "夏",
    nameEn: "Summer",
    accentHex: "#38bdf8",
    softGlowRgba: "rgba(56, 189, 248, 0.24)",
    accumulationKind: "summer-dew",
    accumulationLabelZh: "夏夜萤火与清露",
    accumulationLabelEn: "Dew & fireflies",
    particleKind: "fireflies",
    propKind: "summer-watermelon",
    propNameZh: "冰镇西瓜",
    propNameEn: "Chilled Watermelon",
    petAccessory: "sunglasses",
    greetingZh: "夏昼微风，星萤点点",
    greetingEn: "Cool breeze and gentle fireflies",
    clickMessagesZh: [
      "咔嚓！冰镇西瓜超清凉解暑～",
      "萤火虫提着小灯笼路过屋檐！",
      "喝口冰汽水，灵感立刻降温提速！",
    ],
    petMessagesZh: ["咔哧咔哧～偷啃一口冰镇西瓜！", "戴上墨镜追夏夜萤火虫去啦～"],
  },
  autumn: {
    id: "autumn",
    nameZh: "秋",
    nameEn: "Autumn",
    accentHex: "#f59e0b",
    softGlowRgba: "rgba(245, 158, 11, 0.24)",
    accumulationKind: "autumn-leaves",
    accumulationLabelZh: "金秋落叶堆",
    accumulationLabelEn: "Autumn leaf drift",
    particleKind: "maple-leaves",
    propKind: "autumn-leaves-pile",
    propNameZh: "红枫落叶堆",
    propNameEn: "Maple Leaf Pile",
    petAccessory: "maple-leaf",
    greetingZh: "金风染叶，一檐秋色",
    greetingEn: "Warm amber maple leaves gather on the sill",
    clickMessagesZh: [
      "沙沙～拨开落叶堆飞起一片红枫！",
      "秋风清朗，正是静心写代码的好时节～",
      "捡到一枚脉络完美的金色银杏叶！",
    ],
    petMessagesZh: ["啪嗒！一头扎进沙沙响的红枫叶堆里！", "头顶一片金秋银杏叶，主人看好看嘛～"],
  },
  winter: {
    id: "winter",
    nameZh: "冬",
    nameEn: "Winter",
    accentHex: "#93c5fd",
    softGlowRgba: "rgba(147, 197, 253, 0.26)",
    accumulationKind: "winter-snow",
    accumulationLabelZh: "输入框屋檐积雪",
    accumulationLabelEn: "Snowdrift buildup",
    particleKind: "snow",
    propKind: "winter-snowman",
    propNameZh: "迷你小雪人",
    propNameEn: "Mini Snowman",
    petAccessory: "winter-scarf",
    greetingZh: "细雪轻落，静谧暖冬",
    greetingEn: "Quiet snowfall gathers softly as context grows",
    clickMessagesZh: [
      "给小雪人戴好红围巾，暖洋洋哒～",
      "上下文越满，输入框屋檐上的雪就堆得越厚哟！",
      "轻轻一抖，簌簌飘起晶莹雪粒～",
    ],
    petMessagesZh: ["蹭蹭小雪人！雪花抖落了一身～", "本喵用上下文积雪堆了个迷你雪人！"],
  },
};

export const FESTIVALS_CATALOG: Readonly<Record<FestivalId, FestivalDescriptor>> = {
  "spring-festival": {
    id: "spring-festival",
    culture: "chinese",
    tone: "festive",
    nameZh: "春节",
    nameEn: "Spring Festival",
    badgeZh: "新春快乐",
    badgeEn: "Lunar New Year",
    accentHex: "#ef4444",
    secondaryHex: "#fbbf24",
    particleKind: "fireworks",
    propKind: "spring-lantern",
    propNameZh: "鎏金福字红灯笼",
    propNameEn: "Gilded Red Lantern",
    propHintZh: "点亮灯笼 · 绽放新春烟花与吉签",
    propHintEn: "Tap lantern for fireworks & lucky fortune",
    petAccessory: "fu-hat",
    petActionLabelZh: "摇灯笼放烟花",
    greetingZh: "爆竹声中一岁除，万事顺遂迎新春",
    greetingEn: "Wishing you joy and good fortune in the Lunar New Year",
    welcomeSlogansZh: [
      "新春快乐，{name}！愿新岁万事胜意，代码零 Bug。",
      "爆竹辞旧岁，{name}，祝你新年红红火火、灵感常驻！",
      "过年好，{name}！愿今年每次提交都顺风顺水、满载好运。",
      "灯笼映新岁，{name}，祝你新春喜乐，所愿皆成真！",
      "春风入屠苏，{name}，新的一年也一起写出漂亮的作品吧！",
    ],
    welcomeSlogansEn: [
      "Happy Lunar New Year, {name}! Wishing you clean builds and boundless inspiration.",
      "Lanterns are glowing, {name} — may the new year bring joy, fortune, and smooth shipping!",
      "Warm New Year wishes, {name}! Here's to a bright, bug-free year ahead.",
      "Cheers to fresh beginnings, {name}! Happy Spring Festival!",
      "Good fortune and joyful code this Lunar New Year, {name}!",
    ],
    clickSurprisesZh: [
      "🧧 新春吉签【上上签】：今年零 Bug，构建次次秒过！",
      "🎆 噼里啪啦！屋檐绽放一朵鎏金新春烟花！",
      "🧧 收到一枚虚拟压岁红包：灵感 +999，算力满满！",
      "🏮 福字灯笼轻轻摇曳：岁岁常欢愉，万事皆胜意！",
    ],
    petInteractionsZh: [
      "🧨 戴好福字帽啦！本喵帮主人点亮红灯笼放烟花～",
      "🧧 主人新年好！恭喜发财，小鱼干红包拿来～",
    ],
  },
  "lantern-festival": {
    id: "lantern-festival",
    culture: "chinese",
    tone: "festive",
    nameZh: "元宵节",
    nameEn: "Lantern Festival",
    badgeZh: "元宵灯会",
    badgeEn: "Lantern Festival",
    accentHex: "#fb923c",
    secondaryHex: "#fde047",
    particleKind: "lantern-sparks",
    propKind: "riddle-lantern",
    propNameZh: "彩绘灯谜花灯",
    propNameEn: "Riddle Lantern",
    propHintZh: "点击花灯 · 抽一则趣味元宵灯谜",
    propHintEn: "Tap lantern for a Lantern Festival riddle",
    petAccessory: "mini-lantern",
    petActionLabelZh: "提花灯猜灯谜",
    greetingZh: "火树银花合，花灯映汤圆",
    greetingEn: "Glowing lanterns and warm sweet tangyuan",
    welcomeSlogansZh: [
      "元宵快乐，{name}！花灯映月圆，记得吃碗热汤圆呀。",
      "火树银花合，{name}，愿今夜满城灯火与你温柔相伴。",
      "正月十五灯如昼，{name}，祝你团圆顺遂、诸事圆满！",
      "花灯摇曳猜灯谜，{name}，今晚要不要也解一道难题？",
      "月圆人安，{name}，愿每一份热爱都像元宵一样甜润饱满。",
    ],
    welcomeSlogansEn: [
      "Happy Lantern Festival, {name}! Wishing you glowing lanterns and sweet tangyuan.",
      "Under the first full moon of the year, {name} — may everything come full circle!",
      "Warm Lantern Festival wishes, {name}! Ready to solve a riddle or two?",
      "Lanterns aglow tonight, {name} — wishing you warmth and bright ideas.",
      "May your evening shine as warmly as festival lanterns, {name}!",
    ],
    clickSurprisesZh: [
      "🏮 灯谜「一口咬掉牛尾巴（打一字）」→ 谜底：告！",
      "🍡 端上一碗热气腾腾的黑芝麻流心汤圆～",
      "🏮 灯谜「小时四条腿，大时两条腿，老时三条腿」→ 谜底：人！",
      "🏮 灯谜「看不见摸不着，有它代码全跑通（打一物）」→ 谜底：灵感！",
    ],
    petInteractionsZh: [
      "🏮 提着迷你走马灯转圈圈～主人快猜猜这个灯谜！",
      "🍡 吹吹热汤圆～芝麻馅甜滋滋的喵！",
    ],
  },
  qingming: {
    id: "qingming",
    culture: "chinese",
    tone: "solemn",
    nameZh: "清明节",
    nameEn: "Qingming Festival",
    badgeZh: "清明时节",
    badgeEn: "Qingming",
    accentHex: "#34d399",
    secondaryHex: "#6ee7b7",
    particleKind: "willow-rain",
    propKind: "qingming-kite",
    propNameZh: "青柳燕子纸鸢",
    propNameEn: "Swallow Kite",
    propHintZh: "轻拉风筝线 · 放飞燕子纸鸢",
    propHintEn: "Tug the string to fly the swallow kite",
    petAccessory: "willow-wreath",
    petActionLabelZh: "拉风筝线放纸鸢",
    greetingZh: "细雨轻风拂嫩柳，气清景明心自安",
    greetingEn: "Soft willow breezes and quiet stillness under clear spring skies",
    welcomeSlogansZh: [
      "细雨润新泥，{name}，愿此刻静心安然。",
      "梨花风起正清明，寄一缕清思，亦惜眼前春光。",
      "清明时节，愿远方的念想皆有回响，身畔步履从容。",
      "春雨微寒，{name}，沏一杯清茶，慢慢写下今日所思。",
      "万物生长此时，皆清洁而明净，{name}，今日宜静心沉潜。",
    ],
    welcomeSlogansEn: [
      "Soft rain and clear skies on Qingming, {name}. Wishing you a quiet, peaceful day.",
      "A gentle moment of remembrance and calm this Qingming, {name}.",
      "Spring rain settles the dust, {name} — take a calm breath and move at your own pace.",
      "Clear and bright is the season, {name}. May peace stay with you today.",
      "In the stillness of Qingming, {name}, cherish quiet thoughts and steady steps.",
    ],
    clickSurprisesZh: [
      "🪁 轻拉风筝线，彩绘燕子纸鸢乘风扬起。",
      "🌿 折一枝清明嫩柳，风清景明心自安。",
      "🍡 清香软糯的艾草青团，配一盏微温春茶。",
    ],
    petInteractionsZh: [
      "🪁 轻轻拉起风筝线，纸鸢乘着清明微风徐徐升起。",
      "🌿 戴上嫩柳小花环，安静陪主人度过清朗春日。",
    ],
  },
  "dragon-boat": {
    id: "dragon-boat",
    culture: "chinese",
    tone: "warm",
    nameZh: "端午节",
    nameEn: "Dragon Boat Festival",
    badgeZh: "端午安康",
    badgeEn: "Dragon Boat",
    accentHex: "#10b981",
    secondaryHex: "#fbbf24",
    particleKind: "river-petals",
    propKind: "dragon-boat",
    propNameZh: "屋檐小龙舟与青粽",
    propNameEn: "Mini Dragon Boat & Zongzi",
    propHintZh: "击鼓划龙舟 · 剥开随机口味粽子",
    propHintEn: "Beat the drum & unwrap a surprise zongzi",
    petAccessory: "dragon-headband",
    petActionLabelZh: "敲龙舟小鼓剥粽子",
    greetingZh: "粽叶飘香，龙舟竞渡，端午安康",
    greetingEn: "Fragrant bamboo zongzi and racing dragon boats",
    welcomeSlogansZh: [
      "端午安康，{name}！粽叶飘香，愿岁岁平安顺遂。",
      "龙舟竞渡鼓声起，{name}，祝你端午安康、万事无忧。",
      "青艾挂门楣，{name}，今天吃甜粽还是咸粽呢？",
      "五月端阳清风起，{name}，愿你身安体健、神清气爽。",
      "糯香漫屋檐，{name}，祝你端午安康，写码也如龙舟破浪！",
    ],
    welcomeSlogansEn: [
      "Wishing you peace and good health this Dragon Boat Festival, {name}.",
      "Fragrant bamboo leaves and racing drums — stay well this Dragon Boat Festival, {name}!",
      "Sweet or savory zongzi today, {name}? Wishing you a calm, healthy holiday.",
      "May mugwort breeze bring serenity and strength today, {name}.",
      "Steady paddles and smooth waters ahead — Dragon Boat greetings, {name}.",
    ],
    clickSurprisesZh: [
      "🥁 咚咚锵！小龙舟奋力向前激起一串水花！",
      "🍙 剥开竹叶：哇是流油咸蛋黄五花肉粽！",
      "🍙 剥开竹叶：软糯清甜的红枣蜜枣水晶粽！",
      "🌿 挂上艾草香囊，百毒不侵、代码平安！",
    ],
    petInteractionsZh: [
      "🥁 戴上小龙头巾狂敲龙舟鼓：冲呀冲呀！",
      "🍙 剥开一颗热腾腾的竹叶粽递给主人～",
    ],
  },
  qixi: {
    id: "qixi",
    culture: "chinese",
    tone: "warm",
    nameZh: "七夕节",
    nameEn: "Qixi Festival",
    badgeZh: "七夕星河",
    badgeEn: "Qixi Starlight",
    accentHex: "#a78bfa",
    secondaryHex: "#f472b6",
    particleKind: "starlight",
    propKind: "qixi-bridge",
    propNameZh: "银河鹊桥星灯",
    propNameEn: "Magpie Starlight Bridge",
    propHintZh: "点亮银河 · 划过一颗七夕流星",
    propHintEn: "Tap the starlight bridge for a shooting star",
    petAccessory: "star-ribbon",
    petActionLabelZh: "仰望鹊桥接流星",
    greetingZh: "银汉迢迢暗度，星光落在屋檐",
    greetingEn: "Starlight arcs gently across the silver river",
    welcomeSlogansZh: [
      "七夕快乐，{name}！愿星河灿烂，美好如约而至。",
      "银汉迢迢星光落，{name}，今晚抬头看看屋檐银河吧。",
      "金风玉露一相逢，{name}，愿你与所爱皆被时光温柔以待。",
      "鹊桥星灯已点亮，{name}，愿心之所向皆有回音。",
      "乞巧良宵，{name}，愿你手巧心明、浪漫与灵感兼得！",
    ],
    welcomeSlogansEn: [
      "Happy Qixi Festival, {name}! May starlight and warmth surround you tonight.",
      "The silver river glows bright tonight, {name} — make a wish under the stars.",
      "Wishing you gentle moments and bright inspiration this Qixi, {name}.",
      "Across the magpie bridge, {name} — may everything you cherish draw close.",
      "Starlight on the roof, {name}. Wishing you a lovely Qixi evening!",
    ],
    clickSurprisesZh: [
      "🌠 一颗璀璨流星划过屋檐银河，快许个愿吧！",
      "🕊️ 两只小喜鹊在星桥中央轻轻碰了碰翅膀～",
      "✨ 愿得一心人，写码不掉发，事事皆温柔～",
    ],
    petInteractionsZh: [
      "🌠 踮起脚尖接住一颗从鹊桥滑落的小星星！",
      "💜 戴着星光缎带陪主人看今晚最亮的银河～",
    ],
  },
  "mid-autumn": {
    id: "mid-autumn",
    culture: "chinese",
    tone: "festive",
    nameZh: "中秋节",
    nameEn: "Mid-Autumn Festival",
    badgeZh: "中秋团圆",
    badgeEn: "Mid-Autumn",
    accentHex: "#f59e0b",
    secondaryHex: "#fde68a",
    particleKind: "osmanthus",
    propKind: "mid-autumn-moon",
    propNameZh: "桂花满月与月饼碟",
    propNameEn: "Full Moon & Mooncakes",
    propHintZh: "切开月饼 · 解锁随机口味与桂花雨",
    propHintEn: "Tap to sample a mooncake flavor under the full moon",
    petAccessory: "jade-rabbit-ears",
    petActionLabelZh: "赏满月吃月饼",
    greetingZh: "明月逐人来，丹桂落满檐",
    greetingEn: "Full harvest moon and golden osmanthus blossoms",
    welcomeSlogansZh: [
      "中秋快乐，{name}！明月照清宵，愿人月两团圆。",
      "丹桂飘香满庭院，{name}，切块月饼配茶，慢慢赏月吧。",
      "但愿人长久，千里共婵娟，{name}，祝你中秋阖家安康！",
      "一轮满月悬屋檐，{name}，愿此刻所有的努力都有圆满回响。",
      "秋夜月色正好，{name}，祝你中秋喜乐、清风伴明月！",
    ],
    welcomeSlogansEn: [
      "Happy Mid-Autumn Festival, {name}! Wishing you a bright moon and warm reunion.",
      "Golden osmanthus and mooncakes await, {name} — enjoy the harvest moon tonight!",
      "Under the same full moon, {name}, wishing you warmth, peace, and joy.",
      "May your Mid-Autumn be as full and bright as tonight's moon, {name}!",
      "Brew a warm cup of tea and enjoy the moonlight, {name}. Happy Mid-Autumn!",
    ],
    clickSurprisesZh: [
      "🥮 切开月饼：是金沙流心奶黄味！满口留香～",
      "🥮 切开月饼：双黄白莲蓉！团圆美满～",
      "🌕 满月微晃，屋檐飘落一阵金色丹桂花雨！",
      "🐇 月亮里的小玉兔朝主人招了招耳朵～",
    ],
    petInteractionsZh: [
      "🐇 戴上玉兔耳朵抱着大月饼，和主人一起赏满月！",
      "🥮 啊呜一口流心奶黄月饼，分主人一半～",
    ],
  },
  "double-ninth": {
    id: "double-ninth",
    culture: "chinese",
    tone: "warm",
    nameZh: "重阳节",
    nameEn: "Double Ninth Festival",
    badgeZh: "重阳安康",
    badgeEn: "Double Ninth",
    accentHex: "#eab308",
    secondaryHex: "#fb923c",
    particleKind: "chrysanthemum",
    propKind: "chongyang-chrysanthemum",
    propNameZh: "金丝秋菊与茱萸",
    propNameEn: "Autumn Chrysanthemum",
    propHintZh: "轻拂秋菊 · 飘散金瓣与登高寄语",
    propHintEn: "Tap the chrysanthemum for golden autumn petals",
    petAccessory: "chrysanthemum-pin",
    petActionLabelZh: "赏秋菊嗅花香",
    greetingZh: "秋高气爽，金菊满檐，岁岁安康",
    greetingEn: "Crisp autumn heights and golden chrysanthemums",
    welcomeSlogansZh: [
      "重阳安康，{name}！秋高气爽，宜登高望远、赏菊品茶。",
      "岁岁重阳，今又重阳，{name}，愿你与家人皆平安顺遂。",
      "金丝秋菊满屋檐，{name}，愿清朗秋意抚平一身疲惫。",
      "登高望远视野开，{name}，今天也适合站高一点看全局架构呢。",
      "秋风送爽菊花香，{name}，祝重阳康宁、岁月悠长。",
    ],
    welcomeSlogansEn: [
      "Warm Double Ninth wishes, {name} — crisp autumn air and good health to you and yours.",
      "Golden chrysanthemums bloom today, {name}. Wishing you clarity and peace.",
      "A fine day to look far from high ground, {name} — wishing you serenity this Double Ninth.",
      "May the clear autumn breeze bring steady health and calm focus, {name}.",
      "Steep some chrysanthemum tea and savor the season, {name}.",
    ],
    clickSurprisesZh: [
      "🌼 金丝秋菊迎风舒展，清雅花香拂面而来～",
      "🍵 斟一杯温热菊花茶，愿主人身安体健、登高望远！",
      "🍁 远空一排小归雁掠过秋日屋檐～",
    ],
    petInteractionsZh: [
      "🌼 凑过去嗅嗅金丝秋菊，尾巴摇得像小风扇～",
      "🍵 帮主人端来一杯暖呼呼的重阳菊花茶！",
    ],
  },
  "new-year": {
    id: "new-year",
    culture: "western",
    tone: "festive",
    nameZh: "元旦",
    nameEn: "New Year's Day",
    badgeZh: "新年快乐",
    badgeEn: "Happy New Year",
    accentHex: "#facc15",
    secondaryHex: "#38bdf8",
    particleKind: "confetti",
    propKind: "new-year-popper",
    propNameZh: "香槟金礼花筒",
    propNameEn: "Champagne Party Popper",
    propHintZh: "拉响礼花筒 · 喷洒香槟金彩带",
    propHintEn: "Pop the confetti cannon for New Year wishes",
    petAccessory: "party-cone",
    petActionLabelZh: "拉响新年礼花",
    greetingZh: "新岁启封，万象更新，新年快乐",
    greetingEn: "A fresh year begins — cheers to what you will build!",
    welcomeSlogansZh: [
      "元旦快乐，{name}！新岁启封，愿今年每一步都闪闪发光！",
      "新年好，{name}！翻开全新的一页，打算先点亮哪个想法？",
      "香槟礼花已就位，{name}，祝你新年顺遂、灵感爆棚！",
      "辞别旧年奔赴新程，{name}，愿 365 天都满载热爱与收获。",
      "元旦喜乐，{name}！已为你充能一整年的好运 Buff～",
    ],
    welcomeSlogansEn: [
      "Happy New Year, {name}! Here's to bold ideas and clean launches all year long.",
      "A brand-new chapter starts today, {name} — what shall we build first?",
      "Cheers to the New Year, {name}! Wishing you joy, momentum, and great code.",
      "Fresh calendar, fresh energy, {name}. Happy New Year's Day!",
      "May this new year bring clarity, breakthroughs, and delight, {name}!",
    ],
    clickSurprisesZh: [
      "🎉 砰！香槟金彩带与星屑漫天飞舞！",
      "🥂 新年第一愿：愿每一行代码都通向星辰大海！",
      "✨ 已为今年注入 100% 好运 Buff！",
    ],
    petInteractionsZh: [
      "🎉 戴上小礼帽拉响新年礼炮：主人元旦快乐！",
      "✨ 举着小仙女棒绕着屋檐欢呼转圈～",
    ],
  },
  valentines: {
    id: "valentines",
    culture: "western",
    tone: "warm",
    nameZh: "情人节",
    nameEn: "Valentine's Day",
    badgeZh: "浪漫礼遇",
    badgeEn: "Valentine's",
    accentHex: "#fb7185",
    secondaryHex: "#f43f5e",
    particleKind: "hearts",
    propKind: "valentine-letter",
    propNameZh: "火漆玫瑰情书",
    propNameEn: "Wax-Sealed Love Letter",
    propHintZh: "拆开火漆信封 · 放飞玫瑰小爱心",
    propHintEn: "Open the wax seal for floating hearts",
    petAccessory: "rose-bow",
    petActionLabelZh: "拆情书送小玫瑰",
    greetingZh: "火漆封缄，玫瑰微醺，今日宜温柔",
    greetingEn: "Rose petals and warm wishes sealed with care",
    welcomeSlogansZh: [
      "情人节快乐，{name}！火漆玫瑰已寄出，愿今日被温柔包围。",
      "玫瑰微醺，{name}，别忘了把温柔也分给认真生活的自己。",
      "今日宜心动与偏爱，{name}，祝你情人节甜蜜顺心！",
      "一封写满好心情的情书送达，{name}，今天想打造点什么浪漫小玩意？",
      "星河温柔、玫瑰常开，{name}，愿所爱之人与所爱之事皆在身旁。",
    ],
    welcomeSlogansEn: [
      "Happy Valentine's Day, {name}! Wishing you warmth, kindness, and sweet moments.",
      "Sealed with a wax rose, {name} — may today feel extra gentle and bright.",
      "Love what you build and cherish who you love, {name}. Happy Valentine's!",
      "A little chocolate, a little code, and lots of warmth today, {name}.",
      "Sending warm Valentine's wishes your way, {name}!",
    ],
    clickSurprisesZh: [
      "💌 拆开红丝绒火漆信封，飞出一串软萌粉红小爱心！",
      "🌹 递上一支晨露未干的小红玫瑰～",
      "🍫 藏在信封里的黑巧松露：微苦回甘，刚好提神！",
    ],
    petInteractionsZh: [
      "💌 抱着火漆情书红着脸蹭蹭主人：给、给你的啦！",
      "🌹 别上玫瑰蝴蝶结，今天要加倍黏着主人～",
    ],
  },
  easter: {
    id: "easter",
    culture: "western",
    tone: "festive",
    nameZh: "复活节",
    nameEn: "Easter",
    badgeZh: "彩蛋寻宝",
    badgeEn: "Easter Eggs",
    accentHex: "#c084fc",
    secondaryHex: "#34d399",
    particleKind: "pastel-sparkles",
    propKind: "easter-basket",
    propNameZh: "手绘彩蛋藤篮",
    propNameEn: "Painted Easter Basket",
    propHintZh: "轻敲彩蛋 · 蹦出隐藏惊喜彩蛋",
    propHintEn: "Tap the basket to crack open a surprise egg",
    petAccessory: "easter-ears",
    petActionLabelZh: "翻彩蛋篮找惊喜",
    greetingZh: "春日花园藏彩蛋，敲开今日小确幸",
    greetingEn: "Pastel painted eggs hide tiny spring surprises",
    welcomeSlogansZh: [
      "复活节快乐，{name}！春日彩蛋已藏在屋檐上，快去敲开看看吧！",
      "春光正好万物生，{name}，愿你今天发现意想不到的惊喜彩蛋。",
      "手绘彩蛋藤篮上线，{name}，祝你灵感像春日嫩芽一样破土而出！",
      "复活节愉快，{name}！愿所有重启与新生都通向更棒的结果。",
      "兔耳轻晃、彩蛋叮当，{name}，今天一起来寻宝写代码吧！",
    ],
    welcomeSlogansEn: [
      "Happy Easter, {name}! Spring blooms and painted eggs are waiting on the roof.",
      "Fresh starts and hidden surprises today, {name} — Happy Easter!",
      "May your day be bright with pastel sparks and clever breakthroughs, {name}!",
      "Tap the Easter basket for a surprise, {name} — wishing you a joyful spring day.",
      "Renewal, sunshine, and happy hunting this Easter, {name}!",
    ],
    clickSurprisesZh: [
      "🥚 咔嚓！薄荷绿彩蛋裂开，蹦出一只毛茸茸小黄鸡！",
      "🐰 篮子里藏着一枚金箔巧克力兔兔！",
      "🌸 粉紫条纹彩蛋撒出一路温柔春光星屑！",
    ],
    petInteractionsZh: [
      "🐰 顶着长长的复活节兔耳钻进彩蛋篮里寻宝！",
      "🥚 咔嚓敲开一颗隐藏彩蛋举给主人看～",
    ],
  },
  halloween: {
    id: "halloween",
    culture: "western",
    tone: "playful",
    nameZh: "万圣节",
    nameEn: "Halloween",
    badgeZh: "捣蛋之夜",
    badgeEn: "Halloween",
    accentHex: "#f97316",
    secondaryHex: "#a855f7",
    particleKind: "spooky-bats",
    propKind: "halloween-pumpkin",
    propNameZh: "摇曳烛火南瓜灯",
    propNameEn: "Glowing Jack-o'-Lantern",
    propHintZh: "拍拍南瓜灯 · 不给糖就捣蛋！",
    propHintEn: "Tap the pumpkin for spooky tricks & treats",
    petAccessory: "witch-hat",
    petActionLabelZh: "拍南瓜灯讨糖吃",
    greetingZh: "南瓜烛火摇曳，今夜不给糖就捣蛋",
    greetingEn: "Candlelit pumpkins and playful autumn mischief",
    welcomeSlogansZh: [
      "万圣节快乐，{name}！不给糖就捣蛋，今天只抓 Bug 不闹鬼！",
      "南瓜烛火已点亮，{name}，快领一颗「代码零灵异事件」护身糖！",
      "Boo～{name}，今夜屋檐有小幽灵出没，要不要一起施展代码魔法？",
      "Trick or Treat，{name}！愿所有的报错都被南瓜灯一口吃掉！",
      "魔法帽戴稳啦，{name}，祝你度过一个奇趣满满的万圣之夜！",
    ],
    welcomeSlogansEn: [
      "Happy Halloween, {name}! Trick or treat — let's banish every spooky bug tonight.",
      "The jack-o'-lantern is lit, {name} — zero haunted race conditions on our watch!",
      "Boo, {name}! Grab a candy treat and cast some clean-code spells tonight.",
      "Spooky vibes only in the decorations, never in production — Happy Halloween, {name}!",
      "Candles flickering on the roof, {name}. Ready for a delightfully mischievous evening?",
    ],
    clickSurprisesZh: [
      "🎃 南瓜灯眨了眨眼，噗地吐出一把彩虹水果糖！",
      "👻 屋檐角落飘过一只害羞的迷你白幽灵：Boo～",
      "🍬 Trick or Treat！获得一颗「代码不闹鬼」护身糖！",
    ],
    petInteractionsZh: [
      "🧙 戴上尖顶小巫师帽拍拍南瓜灯：不给小鱼干就捣蛋！",
      "🎃 哇塞南瓜灯喷出紫色糖果雾啦，快接住！",
    ],
  },
  christmas: {
    id: "christmas",
    culture: "western",
    tone: "festive",
    nameZh: "圣诞节",
    nameEn: "Christmas",
    badgeZh: "圣诞快乐",
    badgeEn: "Merry Christmas",
    accentHex: "#22c55e",
    secondaryHex: "#ef4444",
    particleKind: "snow",
    propKind: "christmas-tree",
    propNameZh: "星光发光圣诞树",
    propNameEn: "Glowing Christmas Tree",
    propHintZh: "摇摇圣诞树 · 点亮星顶与掉落礼盒",
    propHintEn: "Shake the tree to sparkle lights & drop gifts",
    petAccessory: "santa-hat",
    petActionLabelZh: "去玩圣诞树摇礼物",
    greetingZh: "驯鹿铃响，雪落松枝，愿你圣诞温暖快乐",
    greetingEn: "Twinkling lights, warm cocoa, and festive snow",
    welcomeSlogansZh: [
      "圣诞快乐，{name}！星光圣诞树已点亮，愿冬夜温暖常伴。",
      "驯鹿铃声叮当响，{name}，快摇摇屋檐圣诞树收下今天的礼盒吧！",
      "雪落松枝暖意融，{name}，祝你圣诞喜乐，手边永远有热可可与好灵感。",
      "Merry Christmas，{name}！愿平安与惊喜一同装满你的圣诞袜！",
      "壁炉微暖、彩灯闪烁，{name}，祝你度过一个闪闪发光的圣诞节！",
    ],
    welcomeSlogansEn: [
      "Merry Christmas, {name}! The tree is glowing — wishing you warmth and festive cheer.",
      "Jingle bells on the roof, {name}! Shake the Christmas tree for a holiday gift.",
      "Snowflakes, warm cocoa, and sparkling code — Merry Christmas, {name}!",
      "May your holiday be cozy, bright, and full of joyful surprises, {name}!",
      "Season's greetings, {name}! Wishing you peace, wonder, and a wonderful Christmas.",
    ],
    clickSurprisesZh: [
      "🎄 叮铃铃～圣诞树彩灯全亮，树顶金星闪烁光芒！",
      "🎁 树下掉出一个红色蝴蝶结礼盒：拆开是满格好运！",
      "❄️ 轻轻摇晃松枝，簌簌飘落几片晶莹圣诞雪花～",
      "🧦 圣诞袜里塞进了一根薄荷红白拐杖糖！",
    ],
    petInteractionsZh: [
      "🎄 戴上红白圣诞帽小跑去摇圣诞树！哇掉出礼盒啦！",
      "⭐ 踮脚把发光五角星挂到圣诞树顶，叮铃铃～",
      "🎁 抱起树下掉出来的蝴蝶结礼物盒献给主人！",
    ],
  },
};

export interface SeasonalPreviewPresetDescriptor {
  readonly id: SeasonalPreviewPresetId;
  readonly group: "season" | "chinese" | "western";
  readonly labelZh: string;
  readonly labelEn: string;
  readonly accentHex: string;
}

export const SEASONAL_PREVIEW_PRESETS: readonly SeasonalPreviewPresetDescriptor[] = [
  {
    id: "season:spring",
    group: "season",
    labelZh: "春 · 立春落樱",
    labelEn: "Spring",
    accentHex: SEASONS_CATALOG.spring.accentHex,
  },
  {
    id: "season:summer",
    group: "season",
    labelZh: "夏 · 夏至萤火",
    labelEn: "Summer",
    accentHex: SEASONS_CATALOG.summer.accentHex,
  },
  {
    id: "season:autumn",
    group: "season",
    labelZh: "秋 · 秋分红枫",
    labelEn: "Autumn",
    accentHex: SEASONS_CATALOG.autumn.accentHex,
  },
  {
    id: "season:winter",
    group: "season",
    labelZh: "冬 · 大雪积雪",
    labelEn: "Winter",
    accentHex: SEASONS_CATALOG.winter.accentHex,
  },
  {
    id: "festival:spring-festival",
    group: "chinese",
    labelZh: "春节 · 鎏金灯笼",
    labelEn: "Spring Festival",
    accentHex: FESTIVALS_CATALOG["spring-festival"].accentHex,
  },
  {
    id: "festival:lantern-festival",
    group: "chinese",
    labelZh: "元宵 · 彩绘灯谜",
    labelEn: "Lantern Festival",
    accentHex: FESTIVALS_CATALOG["lantern-festival"].accentHex,
  },
  {
    id: "festival:qingming",
    group: "chinese",
    labelZh: "清明 · 燕子纸鸢",
    labelEn: "Qingming",
    accentHex: FESTIVALS_CATALOG.qingming.accentHex,
  },
  {
    id: "festival:dragon-boat",
    group: "chinese",
    labelZh: "端午 · 龙舟青粽",
    labelEn: "Dragon Boat",
    accentHex: FESTIVALS_CATALOG["dragon-boat"].accentHex,
  },
  {
    id: "festival:qixi",
    group: "chinese",
    labelZh: "七夕 · 银河鹊桥",
    labelEn: "Qixi",
    accentHex: FESTIVALS_CATALOG.qixi.accentHex,
  },
  {
    id: "festival:mid-autumn",
    group: "chinese",
    labelZh: "中秋 · 满月月饼",
    labelEn: "Mid-Autumn",
    accentHex: FESTIVALS_CATALOG["mid-autumn"].accentHex,
  },
  {
    id: "festival:double-ninth",
    group: "chinese",
    labelZh: "重阳 · 金丝秋菊",
    labelEn: "Double Ninth",
    accentHex: FESTIVALS_CATALOG["double-ninth"].accentHex,
  },
  {
    id: "festival:new-year",
    group: "western",
    labelZh: "元旦 · 香槟礼花",
    labelEn: "New Year",
    accentHex: FESTIVALS_CATALOG["new-year"].accentHex,
  },
  {
    id: "festival:valentines",
    group: "western",
    labelZh: "情人节 · 火漆情书",
    labelEn: "Valentine's",
    accentHex: FESTIVALS_CATALOG.valentines.accentHex,
  },
  {
    id: "festival:easter",
    group: "western",
    labelZh: "复活节 · 手绘彩蛋",
    labelEn: "Easter",
    accentHex: FESTIVALS_CATALOG.easter.accentHex,
  },
  {
    id: "festival:halloween",
    group: "western",
    labelZh: "万圣节 · 发光南瓜",
    labelEn: "Halloween",
    accentHex: FESTIVALS_CATALOG.halloween.accentHex,
  },
  {
    id: "festival:christmas",
    group: "western",
    labelZh: "圣诞节 · 星光圣诞树",
    labelEn: "Christmas",
    accentHex: FESTIVALS_CATALOG.christmas.accentHex,
  },
];

const VALID_PREVIEW_PRESET_IDS = new Set<string>([
  ...SEASONAL_PREVIEW_PRESETS.map((p) => p.id),
  ...SOLAR_TERMS.map((term) => `solar-term:${term.id}`),
]);

export function isValidSeasonalPreviewPresetId(value: unknown): value is SeasonalPreviewPresetId {
  return typeof value === "string" && VALID_PREVIEW_PRESET_IDS.has(value);
}

export function normalizeSeasonalAtmosphereConfig(
  raw: unknown,
  fallback: SeasonalAtmosphereConfig = DEFAULT_SEASONAL_ATMOSPHERE_CONFIG,
): SeasonalAtmosphereConfig {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ...fallback };
  }
  const src = raw as Record<string, unknown>;
  const enabled = typeof src.enabled === "boolean" ? src.enabled : fallback.enabled;
  const intensity: SeasonalAtmosphereIntensity =
    src.intensity === "full" || src.intensity === "props-only" || src.intensity === "badge-only"
      ? src.intensity
      : fallback.intensity;
  const festivalScope: SeasonalFestivalScope =
    src.festivalScope === "all" ||
    src.festivalScope === "chinese" ||
    src.festivalScope === "western" ||
    src.festivalScope === "solar-only"
      ? src.festivalScope
      : fallback.festivalScope;
  const hemisphere: SeasonalHemisphere =
    src.hemisphere === "auto" || src.hemisphere === "north" || src.hemisphere === "south"
      ? src.hemisphere
      : fallback.hemisphere;
  const previewOverride: SeasonalPreviewPresetId | null =
    src.previewOverride === null
      ? null
      : isValidSeasonalPreviewPresetId(src.previewOverride)
        ? src.previewOverride
        : fallback.previewOverride;
  return {
    enabled,
    intensity,
    festivalScope,
    hemisphere,
    previewOverride,
  };
}
