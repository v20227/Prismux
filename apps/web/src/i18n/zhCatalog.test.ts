import { resolveLocale } from "@prismux/client-runtime/locales";
import { getTranslationsSnapshot, initializeGT, msg } from "gt-react";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import {
  SETTINGS_NAV_LABELS,
  SETTINGS_SEARCH_ITEMS,
  SETTINGS_SECTION_LABELS,
  searchSettings,
  settingsNavGroups,
} from "../components/settings/settingsSearch";
import { DEFAULT_LOCALE, SUPPORTED_LOCALES } from "./locales";
import { m, setActiveLocale } from "./messages";
import enCatalog from "./translations/en.json";
import zhCatalog from "./translations/zh.json";

describe("Prismux Simplified Chinese i18n catalog", () => {
  beforeAll(async () => {
    await initializeGT({
      defaultLocale: DEFAULT_LOCALE,
      locales: [...SUPPORTED_LOCALES],
      loadTranslations: async (locale) => (locale === "zh" ? zhCatalog : {}),
      cacheExpiryTime: null,
    });
    await getTranslationsSnapshot("zh");
    setActiveLocale("zh");
  });

  afterAll(() => {
    setActiveLocale(DEFAULT_LOCALE);
  });

  it("maps zh / zh-CN / zh-Hans to the zh catalog and keeps English as default", () => {
    expect(resolveLocale("system", ["zh-CN", "en-US"], SUPPORTED_LOCALES, DEFAULT_LOCALE)).toBe(
      "zh",
    );
    expect(resolveLocale("system", ["zh-Hans"], SUPPORTED_LOCALES, DEFAULT_LOCALE)).toBe("zh");
    expect(resolveLocale("zh", ["en-US"], SUPPORTED_LOCALES, DEFAULT_LOCALE)).toBe("zh");
    expect(resolveLocale("en", ["zh-CN"], SUPPORTED_LOCALES, DEFAULT_LOCALE)).toBe("en");
  });

  it("keeps zh.json keys in exact parity with en.json", () => {
    const enKeys = Object.keys(enCatalog).toSorted();
    const zhKeys = Object.keys(zhCatalog).toSorted();
    expect(zhKeys).toEqual(enKeys);
  });

  it("translates all Prismux settings navigation, breadcrumb, and search labels to Simplified Chinese", () => {
    expect(m(SETTINGS_SECTION_LABELS["/settings/providers"])).toBe("智能体配置");
    expect(m(SETTINGS_SECTION_LABELS["/settings/chat"])).toBe("对话");
    expect(m(SETTINGS_SECTION_LABELS["/settings/appearance"])).toBe("外观");
    expect(m(SETTINGS_SECTION_LABELS["/settings/wallpaper"])).toBe("壁纸");
    expect(m(SETTINGS_SECTION_LABELS["/settings/projects"])).toBe("项目与归档");
    expect(m(SETTINGS_SECTION_LABELS["/settings/plugins"])).toBe("插件中心");
    expect(m(SETTINGS_SECTION_LABELS["/settings/memory"])).toBe("秘书与记忆");
    expect(m(SETTINGS_SECTION_LABELS["/settings/sync"])).toBe("远程同步");
    expect(m(SETTINGS_SECTION_LABELS["/settings/connections"])).toBe("环境与远控");
    expect(m(SETTINGS_SECTION_LABELS["/settings/maintenance"])).toBe("维护与诊断");
    expect(m(SETTINGS_SECTION_LABELS["/settings/overnight-factory"])).toBe("夜间工场与邮箱");
    expect(m(SETTINGS_SECTION_LABELS["/settings/memory-sync"])).toBe("记忆与同步");
    expect(m(SETTINGS_SECTION_LABELS["/settings/updates"])).toBe("软件更新");

    expect(m(SETTINGS_NAV_LABELS["/settings/providers"])).toBe("智能体配置");
    expect(m(SETTINGS_NAV_LABELS["/settings/chat"])).toBe("对话");
    expect(m(SETTINGS_NAV_LABELS["/settings/appearance"])).toBe("外观");
    expect(m(SETTINGS_NAV_LABELS["/settings/wallpaper"])).toBe("壁纸");
    expect(m(SETTINGS_NAV_LABELS["/settings/projects"])).toBe("项目与归档");
    expect(m(SETTINGS_NAV_LABELS["/settings/plugins"])).toBe("插件中心");
    expect(m(SETTINGS_NAV_LABELS["/settings/memory"])).toBe("秘书与记忆");
    expect(m(SETTINGS_NAV_LABELS["/settings/sync"])).toBe("远程同步");
    expect(m(SETTINGS_NAV_LABELS["/settings/connections"])).toBe("环境与远控");
    expect(m(SETTINGS_NAV_LABELS["/settings/maintenance"])).toBe("维护与诊断");
    expect(m(SETTINGS_NAV_LABELS["/settings/overnight-factory"])).toBe("夜间工场与邮箱");
    expect(m(SETTINGS_NAV_LABELS["/settings/memory-sync"])).toBe("记忆与同步");
    expect(m(SETTINGS_NAV_LABELS["/settings/updates"])).toBe("软件更新");

    // Verify exact 4-group Simplified Chinese sidebar hierarchy and item order
    const zhGroups = settingsNavGroups(false, false).map((group) => ({
      heading: m(group.heading),
      labels: group.paths.map((path) => m(SETTINGS_NAV_LABELS[path])),
    }));
    expect(zhGroups).toEqual([
      {
        heading: "常用与外观",
        labels: ["通用", "对话", "语音", "外观", "壁纸", "快捷键"],
      },
      {
        heading: "智能体与工作区",
        labels: ["智能体配置", "秘书与记忆", "项目与归档", "浏览器与设备", "源码管理与工作树"],
      },
      {
        heading: "扩展与连接",
        labels: ["插件中心", "远程同步", "环境与远控"],
      },
      {
        heading: "系统与关于",
        labels: ["维护与诊断", "关于与更新"],
      },
    ]);

    expect(m(msg("Project configuration"))).toBe("项目配置");
    expect(m(msg("Archived threads"))).toBe("已归档线程");
    expect(m(msg("Projects and archive settings sections"))).toBe("项目与归档设置分区");
    expect(m(msg("Remote sync"))).toBe("远程同步");
    expect(m(msg("Environments & remote"))).toBe("环境与远控");
    expect(m(msg("Prismux"))).toBe("Prismux");
    expect(m(msg("Wallpaper Engine"))).toBe("壁纸引擎");
    expect(m(msg("Plugin Center"))).toBe("插件中心");
    expect(m(msg("Work steps display"))).toBe("工作步骤展示");
    expect(m(msg("Work steps collapse timing"))).toBe("工作步骤收起时机");
    expect(m(msg("Replies shown when collapsed"))).toBe("收起后显示的回复");
    expect(m(msg("Standard", { $context: "work steps display level" }))).toBe("标准");
    expect(m(msg("After response ends", { $context: "work steps collapse timing" }))).toBe(
      "回答结束后",
    );
    expect(m(msg("All replies", { $context: "collapsed assistant replies" }))).toBe("全部回复");

    // Agent configurator 3-tab redesign, unified 柱状 effort wording, prismux.json, and provider detail headings
    expect(m(msg("Agent configurator"))).toBe("智能体配置");
    expect(m(msg("Providers & instances"))).toBe("提供方与实例");
    expect(m(msg("Defaults & policies"))).toBe("默认模型与策略");
    expect(m(msg("Compliance & subscription waiver"))).toBe("合规与订阅免责");
    expect(m(msg("Default chat models"))).toBe("对话默认模型");
    expect(m(msg("Global launch & update policy"))).toBe("全局启动与检测策略");
    expect(m(msg("Basic configuration"))).toBe("基本配置");
    expect(m(msg("Connection & runtime"))).toBe("连接与运行环境");
    expect(m(msg("Choose whether new sessions open in Chat or CLI mode."))).toBe(
      "选择新建会话默认进入 Chat 还是 CLI 模式。",
    );
    expect(m(msg("Threads & default behavior"))).toBe("线程与默认行为");
    expect(m(msg("New thread defaults"))).toBe("新会话默认行为");
    expect(m(msg("Auto-settle, snooze & rate limits"))).toBe("自动沉淀、推迟与限流恢复");
    expect(m(msg("Bars", { $context: "show effort as bars" }))).toBe("柱状");
    expect(m(msg("Bars (default)"))).toBe("柱状（默认）");
    expect(m(msg("Word", { $context: "show effort as a word" }))).toBe("文字");
    expect(m(msg("Import from prismux.json"))).toBe("从 prismux.json 导入");
    expect(m(msg("prismux.json is invalid"))).toBe("prismux.json 无效");
    expect(m(msg("Inherited from the repository's prismux.json"))).toBe(
      "继承自仓库的 prismux.json",
    );
    expect(m(msg("Prismux system footprint"))).toBe("Prismux 系统资源占用");
    expect(zhCatalog["84795e1ec8a16024"]).toBe("Prismux 系统资源占用");
    expect(m(msg("Running natively"))).toBe("原生运行");
    expect(
      m(msg("{count, plural, one {{count} process} other {{count} processes}}"), { count: 4 }),
    ).toBe("4 个进程");
    expect(m(msg("{bytes} observed"), { bytes: "12 MB" })).toBe("累计观测 12 MB");
    expect(m(msg("{retained}/{scanned} retained"), { retained: 12, scanned: 120 })).toBe(
      "已跟踪 12/120",
    );
    expect(m(msg("Normal (unthrottled)"))).toBe("正常（未限频）");
    expect(m(msg("Throttled"))).toBe("已限频");
    expect(m(msg("Nominal", { $context: "host thermal state" }))).toBe("正常");
    expect(m(msg("Fair", { $context: "host thermal state" }))).toBe("温热");
    expect(m(msg("Serious", { $context: "host thermal state" }))).toBe("偏热");
    expect(m(msg("Critical", { $context: "host thermal state" }))).toBe("过热");
    expect(m(msg("No sensor data", { $context: "host thermal state" }))).toBe("暂无传感器数据");
    expect(m(msg("Prismux process"))).toBe("Prismux 进程");
    expect(zhCatalog["167f72627cd1b9d3"]).toBe(
      "原生计数器可识别是哪个进程正在读写。这些应用层计数器可识别已知的 Prismux 操作，便于将进程峰值与具体的持久化和日志路径关联起来。",
    );
    expect(zhCatalog["6592fb0f2e315bdf"]).toBe("使用 Prismux 桌面版自动返回");
    expect(
      m(
        msg(
          "For thread titles and other generated text. Source control has its own setting. Text generators from Agent configurator also appear here.",
        ),
      ),
    ).toBe(
      "用于生成会话标题和其他文本。版本控制有单独的设置。“智能体配置”中添加的文本生成器也会显示在这里。",
    );
    expect(m(msg("Default reasoning effort"))).toBe("默认思考强度");
    expect(
      m(
        msg(
          "Default reasoning effort for models without an explicit override. Automatically maps to each model's closest supported level.",
        ),
      ),
    ).toBe("未单独覆盖时模型的默认思考强度，会自动映射到各模型最接近的支持档位。");
    expect(
      m(
        msg(
          "Default reasoning effort for models without an explicit override in this project. Automatically maps to each model's closest supported level.",
        ),
      ),
    ).toBe("此项目中未单独覆盖时模型的默认思考强度，会自动映射到各模型最接近的支持档位。");
    expect(m(msg("Reset default reasoning effort to default"))).toBe("将默认思考强度重置为默认值");

    // Reasoning / CoT translation (思考过程汉化)
    expect(m(msg("Reasoning translation"))).toBe("思考过程汉化");
    expect(m(msg("Off (keep original)", { $context: "reasoning translation provider" }))).toBe(
      "关闭（保留原文）",
    );
    expect(m(msg("Bing Translate (no key)", { $context: "reasoning translation provider" }))).toBe(
      "Bing 翻译（免密）",
    );
    expect(
      m(msg("Google Translate (no key)", { $context: "reasoning translation provider" })),
    ).toBe("Google 翻译（免密）");
    expect(
      m(msg("Designated text generation model", { $context: "reasoning translation provider" })),
    ).toBe("指定文本生成模型");
    expect(
      m(
        msg(
          "Enable real-time Chinese translation of model reasoning. Click 'View original' anytime to switch back.",
        ),
      ),
    ).toBe("开启后可实时将模型英文思考过程汉化为中文，点击「查看原文」可随时切回。");
    expect(
      m(
        msg(
          "No sign-in or API key required. When enabled, reasoning text is sent to the selected online translation service and may contain code or conversation details.",
        ),
      ),
    ).toBe(
      "无需额外登录或 API Key；开启后思考内容会发送至所选在线翻译服务，可能包含代码或对话细节。",
    );
    expect(
      m(
        msg(
          "Reuses your configured Text generation model for high-quality translation (follows the subscription risk waiver guard),",
        ),
      ),
    ).toBe("将复用「文本生成模型」设置的模型进行高质量汉化（遵循订阅免责护栏），");
    expect(m(msg("Configure text generation model →"))).toBe("配置文本生成模型 →");
    expect(m(msg("Reset reasoning translation to default"))).toBe("将思考过程汉化重置为默认值");
    expect(m(msg("Translating reasoning…"))).toBe("正在汉化思考过程…");
    expect(m(msg("View original"))).toBe("查看原文");
    expect(m(msg("View translation"))).toBe("查看译文");
    expect(m(msg("Translation unavailable, showing original"))).toBe("翻译暂不可用，已显示原文");
    expect(m(msg("Antigravity subscription waiver required; showing original."))).toBe(
      "Antigravity 需签署免责后方可自动汉化，已显示原文。",
    );
  });

  it("finds Prismux settings items by both Chinese and English queries", () => {
    const cases: ReadonlyArray<readonly [string, string]> = [
      ["壁纸", "prismux-wallpaper"],
      ["壁纸引擎", "prismux-wallpaper"],
      ["动态壁纸", "prismux-wallpaper"],
      ["插件中心", "prismux-plugins"],
      ["官方插件", "prismux-plugins"],
      ["记忆", "prismux-memory"],
      ["主秘书", "prismux-chief-slot"],
      ["同步", "prismux-sync"],
      ["远程同步", "prismux-sync"],
      ["已归档线程", "archive"],
      ["WebDAV", "prismux-sync"],
      ["工作步骤展示", "work-steps-display"],
      ["工作步骤收起时机", "work-steps-collapse-timing"],
      ["收起后显示的回复", "collapsed-assistant-reply-mode"],
      ["二维码扫码配对", "mobile-qr-pairing"],
      ["软件更新", "prismux-updates"],
      ["双源", "prismux-updates"],
      ["Wallpaper Engine", "prismux-wallpaper"],
      ["Plugin Center", "prismux-plugins"],
      ["Memory", "prismux-memory"],
      ["Sync", "prismux-sync"],
      ["Prismux Updates", "prismux-updates"],
      ["入门引导", "welcome-page"],
      ["欢迎页", "welcome-page"],
      ["被控代理", "subscription-risk-waiver"],
      ["个人订阅", "subscription-risk-waiver"],
      ["智能体配置", "providers"],
      ["智能体配置器", "providers"],
      ["智能体提供方", "providers"],
      ["秘书与记忆", "prismux-memory"],
      ["主秘书与记忆", "prismux-memory"],
      ["默认思考强度", "default-reasoning-effort"],
      ["思考过程汉化", "reasoning-translation"],
      ["思维链翻译", "reasoning-translation"],
    ];

    for (const [query, expectedId] of cases) {
      expect(searchSettings(query, SETTINGS_SEARCH_ITEMS, m)[0]?.id, query).toBe(expectedId);
    }
  });

  it("provides Prismux-branded Chinese translations for onboarding and FirstRunGate", () => {
    expect(m(msg("Prismux could not confirm this workspace."))).toBe("Prismux 无法确认此工作区。");
    expect(m(msg("Prismux app for iPhone and Android"))).toBe(
      "适用于 iPhone 和 Android 的 Prismux 应用",
    );
    expect(m(msg("Onboarding"))).toBe("入门引导");
    expect(m(msg("Getting started"))).toBe("开始入门引导");
    expect(
      m(msg("Reopen the Prismux welcome guide to set up agents or import existing projects.")),
    ).toBe("随时重新打开 Prismux 入门引导，配置智能体或导入已有项目。");
    expect(m(msg("Welcome page"))).toBe("入门引导");

    // JSX `<T>` entries in zh.json
    expect(zhCatalog["43686eb6ef8468ad"]).toBe("欢迎使用 Prismux");
    expect(zhCatalog["267bdb24bf6000b7"]).toBe("重新查看入门引导");
    expect(zhCatalog["646a12cf30df6e72"]).toBe("在手机上使用 Prismux");
    expect(zhCatalog["25db20a0210577c5"]).toEqual([
      "Prismux 会收集匿名使用数据以改进应用。如需退出，请参阅",
      " ",
      { t: "a", i: 1, c: "隐私政策" },
      "。",
    ]);
  });

  it("translates Issue #1 local agy CLI Antigravity settings copy to Simplified Chinese", () => {
    expect(m(msg("Local agy CLI"))).toBe("本机 agy CLI");
    expect(m(msg("Connecting to local agy CLI…"))).toBe("正在连接本机 agy CLI…");
    expect(m(msg("Checking local agy CLI and loading models…"))).toBe(
      "正在检测本机 agy CLI 并加载模型…",
    );
    expect(m(msg("Reusing local agy CLI sign-in (~/.gemini/antigravity-cli)."))).toBe(
      "正在复用本机 agy CLI 登录态（~/.gemini/antigravity-cli）。",
    );
    expect(
      m(
        msg(
          "Reuse local agy CLI sign-in (~/.gemini/antigravity-cli) on {environment} to load models.",
        ),
        { environment: "Local" },
      ),
    ).toBe("在 Local 上复用本机 agy CLI 登录态（~/.gemini/antigravity-cli）以加载模型。");
    expect(m(msg("Sync models"))).toBe("同步模型");
    expect(m(msg("Retry sync"))).toBe("重试同步");
    expect(m(msg("Connect local CLI"))).toBe("连接本机 CLI");
    expect(m(msg("Using local agy CLI."))).toBe("正在使用本机 agy CLI。");
    expect(m(msg("Uses local agy CLI on PATH or the custom binary path below."))).toBe(
      "使用 PATH 中的本机 agy CLI，或下方指定的自定义可执行文件路径。",
    );
    expect(
      m(
        msg(
          "Local agy CLI reuses your ~/.gemini/antigravity-cli login; Google accounts use your subscription; API keys and Agent Platform bill usage.",
        ),
      ),
    ).toBe(
      "本机 agy CLI 会复用你的 ~/.gemini/antigravity-cli 登录态；Google 账号使用订阅额度；API 密钥和 Agent Platform 按用量计费。",
    );
    expect(
      m(
        msg(
          "Already signed in with agy CLI? Reuse it directly via the official agy acp channel with the native Google Antigravity icon.",
        ),
      ),
    ).toBe(
      "已通过 agy CLI 登录？可直接经由官方 agy acp 通道复用并保留原生 Google Antigravity 图标。",
    );
    expect(
      m(
        msg(
          "Reusing local agy CLI via official ACP ({plan}). Check quotas or credits with /usage or /credits in agy.",
        ),
        { plan: "Google AI Ultra" },
      ),
    ).toBe(
      "正在通过官方 ACP 复用本机 agy CLI（Google AI Ultra）。查看配额或余额请在终端运行 agy 并输入 /usage 或 /credits。",
    );
    expect(
      m(
        msg(
          "Connect local agy CLI via official ACP on {environment} to load models. Sign in in a terminal with 'agy' or 'agy acp --login'.",
        ),
        { environment: "Local" },
      ),
    ).toBe(
      "在 Local 上通过官方 ACP 连接本机 agy CLI 以加载模型。请先在终端运行 'agy' 或 'agy acp --login' 完成登录。",
    );
    // JSX `<T>` entry in zh.json
    expect(zhCatalog["a1761e822ab06189"]).toBe("使用本机 agy CLI");
  });

  it("translates v0.1.1-alpha.1 diagnostics, updates, mobile web, voice mirror, and Issue #6/#7 copy", () => {
    expect(m(msg("Service Diagnostics"))).toBe("服务体检");
    expect(m(msg("Prismux Service Diagnostics"))).toBe("Prismux 服务体检中心");
    expect(m(msg("FTS5 + sqlite-vec hybrid"))).toBe("FTS5 + sqlite-vec 混合态");
    expect(m(msg("FTS5 degraded mode"))).toBe("FTS5 降级态");
    expect(m(msg("Mobile Web access"))).toBe("手机扫码访问本机 Prismux Web");
    expect(m(msg("Whisper model download mirror (HF_ENDPOINT)"))).toBe(
      "Whisper 模型国内下载镜像（HF_ENDPOINT）",
    );
    expect(m(msg("Continue in terminal"))).toBe("在终端中继续");
    expect(m(msg("Return to chat"))).toBe("切回对话视图");
    expect(m(msg("Default launch mode"))).toBe("默认启动模式");
    expect(m(msg("Install guide"))).toBe("官方安装指南");
    expect(m(msg("CLI not installed"))).toBe("未安装 CLI");
    expect(m(msg("Hand off to another agent"))).toBe("交接给其他智能体");
    expect(m(msg("Latest status (recommended)"))).toBe("最新进展摘要（推荐）");
    expect(m(msg("Full transcript"))).toBe("完整对话记录");
    expect(
      m(msg("Install the {provider} CLI to open it in a terminal."), { provider: "Codex" }),
    ).toBe("请先安装 Codex CLI，才能在终端中打开它。");
    expect(m(msg("{agent} isn't installed on this machine."), { agent: "DSH" })).toBe(
      "本机尚未安装 DSH。",
    );
    expect(m(msg("Run Prismux's CLI as `prismux` (with `t3` alias) from any terminal."))).toBe(
      "在任意终端中以 `prismux`（兼容 `t3` 别名）运行 Prismux 命令行工具。",
    );
    expect(
      m(
        msg("Another prismux at {path} runs first in a new terminal. Remove it to use Prismux's.", {
          path: "/usr/local/bin/prismux",
        }),
      ),
    ).toBe(
      "新终端中将优先运行位于 /usr/local/bin/prismux 的另一个 prismux。请先移除它以使用 Prismux 的版本。",
    );
    expect(m(msg("手机模拟器"))).toBe("手机模拟器");
    expect(m(msg("零依赖内置 iPhone 16 Pro / Android 机身外壳与真机触摸仿真。"))).toBe(
      "零依赖内置 iPhone 16 Pro / Android 机身外壳与真机触摸仿真。",
    );
    // JSX `<T>` entries in zh.json + retired omp keys removed
    expect(zhCatalog["d9de785e4e7e3489"]).toBe("前往软件更新");
    expect(zhCatalog["62efb97188343665"]).toBe("开启局域网访问");
    expect(enCatalog).not.toHaveProperty("0a3d168145e42282");
    expect(zhCatalog).not.toHaveProperty("0a3d168145e42282");
    expect(enCatalog).not.toHaveProperty("d18fbf732abd8379");
    expect(zhCatalog).not.toHaveProperty("d18fbf732abd8379");
    expect(
      (SETTINGS_SEARCH_ITEMS as ReadonlyArray<{ readonly id: string }>).some(
        (item) => item.id === "prismux-diagnostics",
      ),
    ).toBe(false);

    // RC.2 segmented settings tab & Antigravity compliance labels
    expect(m(msg("Theme & colors"))).toBe("主题与配色");
    expect(m(msg("Theme & motion"))).toBe("主题与动效");
    expect(m(msg("Liquid glass & corners"))).toBe("液态玻璃与圆角");
    expect(m(msg("Glass & corners"))).toBe("玻璃与圆角");
    expect(m(msg("Fonts & typography"))).toBe("字体与排版");
    expect(m(msg("Extensions", { $context: "appearance settings tab" }))).toBe("拓展与彩蛋");
    expect(m(msg("Seasonal & festival atmosphere"))).toBe("季节与节日彩蛋");
    expect(m(msg("Composer pixel pet"))).toBe("灵檐像素伴宠（Pet）");
    expect(m(msg("Thinking animation"))).toBe("思考动图");
    expect(m(msg("Reasoning effort slider"))).toBe("思考强度条");
    expect(m(msg("Boot splash screen"))).toBe("开屏动画");
    expect(m(msg("Composer & sending"))).toBe("输入与发送");
    expect(m(msg("Reading & display"))).toBe("阅读与展示");
    expect(m(msg("Threads & defaults"))).toBe("线程与默认配置");
    expect(m(msg("Background & cleanup"))).toBe("后台运行与清理");
    expect(m(msg("Service diagnostics"))).toBe("服务健康诊断");
    expect(m(msg("Telemetry & tracing"))).toBe("性能遥测与追踪");
    expect(m(msg("Tools & help"))).toBe("工具与帮助");
    expect(m(msg("Dictation & transcription"))).toBe("听写与转写");
    expect(m(msg("Local models & dictionary"))).toBe("本地模型与词典");
    expect(m(msg("Hosts & repositories"))).toBe("托管平台与仓库");
    expect(m(msg("AI commits & review"))).toBe("AI 提交与审查");
    expect(m(msg("Worktrees & branches"))).toBe("工作树与分支");
    expect(m(msg("Diffs & PRs"))).toBe("差异与 PR");
    expect(m(msg("Built-in browser"))).toBe("内置浏览器");
    expect(m(msg("Mobile devices & remote hosts"))).toBe("移动设备与远端主机");
    expect(m(msg("QR remote control & LAN access"))).toBe("扫码远控与局域网访问");
    expect(m(msg("Antigravity controlled-agent lock"))).toBe("Antigravity 被控代理安全锁");
  });

  it("translates Orca composer (#313), sidebar + icon rail (#315/Spec 2), settings nav (Spec 1), live telemetry (Spec 3), and usage call logs (Spec 4A)", () => {
    // Orca composer & 4-tier permission shield
    expect(m(msg("Ask anything, @ to mention files, / for commands"))).toBe(
      "随心输入，@ 引用文件，/ 使用命令",
    );
    expect(m(msg("Ask for approval"))).toBe("请求批准");
    expect(m(msg("Accept edits"))).toBe("接受编辑");
    expect(m(msg("Approve for me"))).toBe("替我批准");
    expect(m(msg("Never asks before edits or commands"))).toBe("编辑或运行命令前从不询问");
    expect(m(msg("More models ({count})"), { count: 4 })).toBe("更多模型 (4)");
    expect(m(msg("Show fewer models"))).toBe("收起更多模型");

    // Orca left sidebar + icon rail
    expect(m(msg("Service diagnostics", { $context: "sidebar quick navigation" }))).toBe(
      "服务体检",
    );
    expect(m(msg("Automations", { $context: "sidebar quick navigation" }))).toBe("自动化");
    expect(m(msg("Prismux Mobile", { $context: "sidebar quick navigation" }))).toBe(
      "Prismux 手机端",
    );
    expect(m(msg("Plugins", { $context: "sidebar quick navigation" }))).toBe("插件中心");
    expect(m(msg("Locate current thread"))).toBe("定位当前会话");
    expect(m(msg("Wallpaper & appearance"))).toBe("壁纸与外观");
    expect(m(msg("Collapse sidebar"))).toBe("折叠侧边栏");
    expect(m(msg("Expand sidebar"))).toBe("展开侧边栏");
    expect(m(msg("Notifications & pending approvals"))).toBe("通知与待审批");
    expect(zhCatalog["c9e6702d622a8ef6"]).toBe("Prismux GitHub 仓库");
    expect(zhCatalog["a819ac2e9d61e812"]).toBe("反馈问题");

    // Spec 1 Settings nav groups, merged Appearance & Wallpaper, About & Updates, and internal re-grouping
    expect(m(msg("Appearance & Wallpaper"))).toBe("外观与壁纸");
    expect(m(msg("About & Updates"))).toBe("关于与更新");
    expect(m(msg("General & appearance"))).toBe("常用与外观");
    expect(m(msg("Agents & workspace"))).toBe("智能体与工作区");
    expect(m(msg("Extensions & connections"))).toBe("扩展与连接");
    expect(m(msg("System & about"))).toBe("系统与关于");
    expect(m(msg("Follow-ups & subagents"))).toBe("自动续跑与子线程");
    expect(m(msg("Activity & accessibility"))).toBe("活动与辅助功能");
    expect(m(msg("Background & recovery"))).toBe("后台防休眠与重启续跑");
    expect(m(msg("CLI, mobile access & onboarding"))).toBe("命令行、移动访问与引导");
    expect(m(msg("Defaults & CLI updates"))).toBe("默认模式与 CLI 更新检测");
    expect(m(msg("Live wallpaper & Steam Workshop 431960"))).toBe("动态壁纸引擎与 Steam 431960");
    expect(m(msg("Multi-environment linking"))).toBe("多环境联动");
    expect(zhCatalog["d62a257591810bd5"]).toBe("前往聊天设置");
    expect(zhCatalog["f3e68622c75839ac"]).toBe("前往工作树设置");
    expect(zhCatalog["be0677cf0324fc67"]).toBe("前往环境设置");
    expect(zhCatalog["cdfd32ad4d328c61"]).toBe(
      "将运行中与监控中的会话收纳到「进行中」分组，需要你介入时会自动回到收件箱顶部。",
    );

    // Spec 3 Live session telemetry strip
    expect(m(msg("Context {percent}"), { percent: "42%" })).toBe("上下文 42%");
    expect(m(msg("Cache hit {rate}"), { rate: "88%" })).toBe("缓存命中 88%");
    expect(m(msg("Live session telemetry"))).toBe("实时会话遥测");

    // Spec 4A Usage page summary metrics & Call Logs
    expect(m(msg("Avg TTFT"))).toBe("平均首字响应");
    expect(m(msg("Avg speed"))).toBe("平均速度");
    expect(m(msg("Cache hit rate"))).toBe("实际缓存命中率");
    expect(m(msg("Call Logs"))).toBe("调用日志");

    // 4-tier work steps Chinese action labels
    expect(m(msg("Edited file"))).toBe("已修改文件");
    expect(m(msg("Searched"))).toBe("已搜索");
    expect(m(msg("Thought for {duration}"), { duration: "2.4s" })).toBe("思考了 2.4s");
    expect(m(msg("Web fetch"))).toBe("网页抓取");
    expect(m(msg("Reasoning"))).toBe("思考过程");
    expect(m(msg("Result"))).toBe("结果");
    expect(m(msg("MCP tool"))).toBe("MCP 工具");
    expect(m(msg("Todo list"))).toBe("任务清单");
    expect(m(msg("Plan"))).toBe("执行计划");
    expect(m(msg("Edited {fileName}"), { fileName: "app.ts" })).toBe("已修改 app.ts");
    expect(m(msg("Created {fileName}"), { fileName: "new.ts" })).toBe("已创建 new.ts");
    expect(m(msg("Deleted {fileName}"), { fileName: "old.ts" })).toBe("已删除 old.ts");
    expect(m(msg("Fetched {url}"), { url: "https://prismux.dev" })).toBe(
      "已抓取 https://prismux.dev",
    );
    expect(m(msg("Updating plan"))).toBe("正在更新计划");
    expect(m(msg("Updated plan"))).toBe("已更新计划");
    expect(m(msg("Running tool"))).toBe("正在调用工具");
    expect(m(msg("Used tool"))).toBe("已调用工具");

    // Sidebar delegated subagent expand/collapse tooltips & tree actions
    expect(
      m(
        msg(
          "{count, plural, one {Expand {count} delegated agent} other {Expand {count} delegated agents}}",
        ),
        { count: 1 },
      ),
    ).toBe("展开 1 个委派子代理");
    expect(
      m(
        msg(
          "{count, plural, one {Collapse {count} delegated agent} other {Collapse {count} delegated agents}}",
        ),
        { count: 2 },
      ),
    ).toBe("收起 2 个委派子代理");
    expect(
      m(
        msg(
          "{count, plural, one {Expand {count} delegated agent ({running} running)} other {Expand {count} delegated agents ({running} running)}}",
        ),
        { count: 2, running: 1 },
      ),
    ).toBe("展开 2 个委派子代理（1 个运行中）");
    expect(
      m(
        msg(
          "{count, plural, one {Collapse {count} delegated agent ({running} running)} other {Collapse {count} delegated agents ({running} running)}}",
        ),
        { count: 2, running: 1 },
      ),
    ).toBe("收起 2 个委派子代理（1 个运行中）");
    expect(
      m(
        msg(
          "{count, plural, one {Expand {count} delegated agent (running)} other {Expand {count} delegated agents (running)}}",
        ),
        { count: 1 },
      ),
    ).toBe("展开 1 个委派子代理（运行中）");
    expect(
      m(
        msg(
          "{count, plural, one {Collapse {count} delegated agent (running)} other {Collapse {count} delegated agents (running)}}",
        ),
        { count: 1 },
      ),
    ).toBe("收起 1 个委派子代理（运行中）");
    expect(m(msg("Delegated agent threads"))).toBe("委派子代理会话");
    expect(
      m(
        msg(
          "{count, plural, one {Also archives {count} delegated subagent thread.} other {Also archives {count} delegated subagent threads.}}",
        ),
        { count: 2 },
      ),
    ).toBe("同时归档 2 个委派子代理会话。");
    expect(m(msg("Failed to archive delegated subagent thread"))).toBe("归档委派子代理会话失败");
    expect(
      m(
        msg(
          "{count, plural, one {Also permanently deletes {count} delegated subagent thread.} other {Also permanently deletes {count} delegated subagent threads.}}",
        ),
        { count: 2 },
      ),
    ).toBe("同时永久删除 2 个委派子代理会话。");
    expect(zhCatalog["98f2af6b5589c1cd"]).toBe("归档会话");
    expect(zhCatalog["cf830288356fff6a"]).toBe("删除");

    // Track G keybinding command labels (v0.2.4-rc.4)
    expect(m(msg("Sidebar: Collapse or Expand All Projects"))).toBe("侧边栏：折叠或展开全部项目");
    expect(m(msg("Chat: Cite Selection"))).toBe("聊天：引用选中文本");
    expect(m(msg("Chat: Side Ask Selection"))).toBe("聊天：旁路提问选中文本");

    // v0.2.4-rc.5 Track 1 reasoning display format & translation toggles
    expect(m(msg("Plain text", { $context: "reasoning display format toggle" }))).toBe("文本模式");
    expect(m(msg("Markdown", { $context: "reasoning display format toggle" }))).toBe("富文本");
    expect(
      m(msg("Switch to plain text mode", { $context: "reasoning display format tooltip" })),
    ).toBe("切换为纯文本模式（默认富文本 Markdown 思考显示）");
    expect(
      m(msg("Switch back to rich Markdown mode", { $context: "reasoning display format tooltip" })),
    ).toBe("切换回默认富文本 Markdown 思考显示");
    expect(
      m(
        msg("Show original-language reasoning", {
          $context: "reasoning translation toggle tooltip",
        }),
      ),
    ).toBe("切换显示原语言思考内容");
    expect(
      m(msg("Show translated reasoning", { $context: "reasoning translation toggle tooltip" })),
    ).toBe("切换显示翻译后的思考内容");

    // v0.2.4-rc.5 Track 3 Session Assets panel & right-panel activity bar
    expect(m(msg("Session assets"))).toBe("会话资产");
    expect(m(msg("Session assets are available in a conversation."))).toBe(
      "会话资产在对话中可用。",
    );
    expect(m(msg("Generated video"))).toBe("生成的视频");
    expect(m(msg("Generated image"))).toBe("生成的图片");
    expect(m(msg("All"))).toBe("全部");
    expect(m(msg("Documents"))).toBe("文档");
    expect(m(msg("Videos"))).toBe("视频");
    expect(m(msg("Images"))).toBe("图片");
    expect(m(msg("Search documents, videos, or images…"))).toBe("搜索文档、视频或图片…");
    expect(m(msg("Clear search"))).toBe("清空搜索");
    expect(m(msg("No session assets yet"))).toBe("当前会话暂无资产");
    expect(
      m(
        msg(
          "Documents, plans, videos, images, and attachments produced in this conversation will be collected here.",
        ),
      ),
    ).toBe("本会话生成的文档、计划方案、视频、截图与附件会自动归类汇总到这里。");
    expect(m(msg("No documents in this session"))).toBe("当前会话暂无文档");
    expect(m(msg("No videos in this session"))).toBe("当前会话暂无视频");
    expect(m(msg("No images in this session"))).toBe("当前会话暂无图片");
    expect(m(msg("No assets match your search"))).toBe("未找到匹配的会话资产");
    expect(m(msg("Show all assets"))).toBe("查看全部资产");
    expect(m(msg("Open in Files"))).toBe("在文件面板打开");
    expect(m(msg("Open externally"))).toBe("外部打开");
    expect(m(msg("Preview"))).toBe("预览");
    expect(m(msg("Collapse player"))).toBe("收起播放器");
    expect(m(msg("Expand player"))).toBe("放大播放");
    expect(m(msg("Copy Markdown"))).toBe("复制 Markdown");
    expect(m(msg("Generated"))).toBe("生成");
    expect(m(msg("Tool output"))).toBe("工具输出");
    expect(m(msg("Video preview unavailable in this view."))).toBe(
      "当前视图暂无法直接播放该视频，可打开文件或复制路径查看。",
    );
    expect(m(msg("Image preview unavailable"))).toBe("图片预览暂不可用");
    expect(m(msg("Previous image"))).toBe("上一张图片");
    expect(m(msg("Next image"))).toBe("下一张图片");
    expect(
      m(
        msg(
          "No inline Markdown preview available. Open this file in the Files panel to inspect it.",
        ),
      ),
    ).toBe("暂无内联 Markdown 正文，可在右侧文件面板打开查看完整文档。");
  });

  it("enforces complete Prismux brand cleanup across zh.json (zero T3 Connect / T3 Chat / Cursor Models)", () => {
    const serializedValues = Object.values(zhCatalog).map((value) => JSON.stringify(value));
    const legacyBrandPattern = new RegExp(
      `${["T3", " Code"].join("")}|T3 Connect|t3 connect|T3 Chat|t3 chat|t3\\.chat|T3 Server|T3 server|T3 服务器|T3 主目录|T3 home|Cursor Models|Cursor 模型|Grok,\\s*Composer|claude mcp add --transport http t3|t3 auth pairing create|Magpie|magpie`,
    );
    const residue = serializedValues.filter((entry) => legacyBrandPattern.test(entry));
    expect(residue).toEqual([]);

    expect(m(msg("Open pull requests in Prismux"))).toBe("在 Prismux 中打开 PR");
    expect(m(msg("prismux command"))).toBe("prismux 命令");
    expect(m(msg("Use Prismux in another app (MCP)"))).toBe("在其他应用中使用 Prismux（MCP）");
    expect(m(msg("Drop Prismux or VS Code .json files"))).toBe(
      "拖入 Prismux 或 VS Code .json 文件",
    );
    expect(m(msg("Minimize to taskbar on close"))).toBe("关闭窗口时最小化到任务栏");
    const minimizeOnCloseDescEntry = Object.entries(enCatalog).find(
      ([, value]) =>
        value ===
        "When clicking the close button or closing the window, keep the app minimized in the taskbar to prevent accidental exits. Quit from the tray menu or inside the app to exit completely.",
    );
    expect(minimizeOnCloseDescEntry).toBeDefined();
    expect(zhCatalog[minimizeOnCloseDescEntry![0] as keyof typeof zhCatalog]).toBe(
      "点击右上角关闭按钮或关闭窗口时，保持应用在任务栏最小化运行以防误触；如需彻底退出请从托盘菜单或应用内退出。",
    );
    expect(m(msg("Included Models"))).toBe("内置与自动模型");
  });

  it("auto-detects supported UI languages by host IANA timezone on default system mode and never overrides explicit user choices", async () => {
    const { resolveLocale } = await import("@prismux/client-runtime/locales");
    const { resolveEffectiveSystemLocales, resolveLocaleFromTimezone } = await import("./runtime");
    const { DEFAULT_LOCALE, SUPPORTED_LOCALES } = await import("./locales");

    expect(resolveLocaleFromTimezone("Asia/Shanghai")).toBe("zh");
    expect(resolveLocaleFromTimezone("Asia/Tokyo")).toBe("ja");
    expect(resolveLocaleFromTimezone("Asia/Seoul")).toBe("ko");
    expect(resolveLocaleFromTimezone("Europe/Berlin")).toBe("de");
    expect(resolveLocaleFromTimezone("Europe/Paris")).toBe("fr");
    expect(resolveLocaleFromTimezone("Europe/Madrid")).toBe("es");
    expect(resolveLocaleFromTimezone("America/Sao_Paulo")).toBe("pt-BR");
    expect(resolveLocaleFromTimezone("Europe/Moscow")).toBe("ru");
    expect(resolveLocaleFromTimezone("Europe/Stockholm")).toBe("sv");
    expect(resolveLocaleFromTimezone("America/New_York")).toBeNull();

    // Default "system" mode on Windows Electron (navigator.languages = ["en-US"]) in Asia/Shanghai -> zh
    const cnEffective = resolveEffectiveSystemLocales({
      navigatorLanguages: ["en-US"],
      timeZone: "Asia/Shanghai",
    });
    expect(resolveLocale("system", cnEffective, SUPPORTED_LOCALES, DEFAULT_LOCALE)).toBe("zh");

    // Default "system" mode in Asia/Tokyo -> ja
    const jpEffective = resolveEffectiveSystemLocales({
      navigatorLanguages: ["en-US"],
      timeZone: "Asia/Tokyo",
    });
    expect(resolveLocale("system", jpEffective, SUPPORTED_LOCALES, DEFAULT_LOCALE)).toBe("ja");

    // Unsupported/English timezone stays English
    const usEffective = resolveEffectiveSystemLocales({
      navigatorLanguages: ["en-US"],
      timeZone: "America/New_York",
    });
    expect(resolveLocale("system", usEffective, SUPPORTED_LOCALES, DEFAULT_LOCALE)).toBe("en");

    // Explicit user override ("en" or "fr") is NEVER replaced by timezone detection!
    expect(resolveLocale("en", cnEffective, SUPPORTED_LOCALES, DEFAULT_LOCALE)).toBe("en");
    expect(resolveLocale("fr", cnEffective, SUPPORTED_LOCALES, DEFAULT_LOCALE)).toBe("fr");
  });

  it("translates boot splash and restart menu keys into Chinese while keeping Prismux brand untranslated", () => {
    expect(m(msg("Multi-Agent Workbench · One Prism, Eight Agents"))).toBe(
      "多智能体工作台 · 一棱镜，八智能体",
    );
    expect(m(msg("Quit and Restart App"))).toBe("退出并重启软件");
    expect(m(msg("Prismux loading"))).toBe("Prismux 正在加载");
    expect(m(msg("Prismux loading cube"))).toBe("Prismux 加载立方体");
  });

  it("translates settled batch archive copy into Simplified Chinese", () => {
    expect(m(msg("Archive all"))).toBe("一键归档");
    expect(
      m(
        msg(
          "{count, plural, one {Archive {count} settled thread?} other {Archive all {count} settled threads?}}",
        ),
        { count: 3 },
      ),
    ).toBe("确认将当前 3 个已收尾会话一键归档？");
    expect(
      m(
        msg(
          "{count, plural, one {Archive the {count} currently loaded settled thread? ({hidden} older unloaded threads will remain.)} other {Archive the {count} currently loaded settled threads? ({hidden} older unloaded threads will remain.)}}",
        ),
        { count: 25, hidden: 12 },
      ),
    ).toBe(
      "确认将当前已加载的 25 个已收尾会话一键归档？（另有 12 个更早的未加载会话暂不受影响。）",
    );
    expect(m(msg("You can restore them later in Settings → Projects & Archive."))).toBe(
      "归档后可在「设置 → 项目与归档」中恢复。",
    );
    expect(
      m(
        msg(
          "{count, plural, one {Archived {count} settled thread} other {Archived {count} settled threads}}",
        ),
        { count: 4 },
      ),
    ).toBe("已归档 4 个已收尾会话");
    expect(
      m(
        msg(
          "{count, plural, one {Includes {count} delegated subagent thread.} other {Includes {count} delegated subagent threads.}}",
        ),
        { count: 2 },
      ),
    ).toBe("包含 2 个委派子代理会话。");
    expect(
      m(
        msg(
          "{count, plural, one {Failed to archive {count} thread} other {Failed to archive {count} threads}}",
        ),
        { count: 1 },
      ),
    ).toBe("有 1 个会话归档失败");
    expect(m(msg("{message} (+{more} more)"), { message: "Timeout", more: 2 })).toBe(
      "Timeout（另有 2 项失败）",
    );
  });

  it("translates usage heatmap, 4-KPI header, and dual-currency pricing preset labels", () => {
    expect(m(msg("Usage heatmap"))).toBe("用量热力图");
    expect(m(msg("Billing currency"))).toBe("计价币种");
    expect(m(msg("USD ($)"))).toBe("美元 ($)");
    expect(m(msg("CNY (¥)"))).toBe("人民币 (¥)");
    expect(zhCatalog["ffe78d8072eafe03"]).toBe("真实 token 消耗");
    expect(zhCatalog["c517050f52082cf2"]).toBe("总成本");
    expect(zhCatalog["3058ffd714df2918"]).toBe("热力图");
    expect(zhCatalog["412fcf410582832a"]).toBe("趋势图");
    expect(zhCatalog["6766c8951107cf43"]).toBe("人民币 / 百万 token");
    expect(zhCatalog["0c8868a7d74a2efb"]).toBe("官方定价预设");
    expect(zhCatalog["c7e54b1bd079cf48"]).toBe("填入官方美元预设");
    expect(zhCatalog["65ea9d3bfa2711e6"]).toBe("填入官方人民币预设");
    expect(m(msg("Just synced"))).toBe("刚刚同步");
    expect(m(msg("Environments / providers"))).toBe("环境 / 供应商");
    expect(zhCatalog["561ce141b2c6267c"]).toBe("用量统计");
    expect(zhCatalog["25adc12314cdb81f"]).toBe("订阅限制");
  });

  it("unifies Project -> Workspace -> Session Simplified Chinese glossary and workspace shortcut labels", () => {
    expect(m(msg("Workspace: New"))).toBe("工作区：新建");
    expect(m(msg("Chat: New"))).toBe("会话：新建");
    expect(m(msg("Chat: New Local"))).toBe("会话：在当前工作区新建");
    expect(m(msg("New workspace"))).toBe("新建工作区");
    expect(m(msg("Primary workspace"))).toBe("主工作区");
    expect(zhCatalog["db1fac633a1824c8"]).toBe("工作区列表");
    expect(m(msg("Shared project directory"))).toBe("共享项目目录");
    expect(m(msg("New session in workspace"))).toBe("在此工作区新建会话");
    expect(m(msg("New session in primary workspace"))).toBe("在主工作区新建会话");
    expect(m(msg("New session in {workspace}"), { workspace: "feat-auth" })).toBe(
      "在「feat-auth」中新建会话",
    );
    expect(m(msg("Rename workspace"))).toBe("重命名工作区");
    expect(m(msg("Delete workspace"))).toBe("删除工作区");
    expect(m(msg("Chief Secretary workspace keeps a single persistent session"))).toBe(
      "主秘书工作区仅保持单一持久化会话",
    );
  });

  it("translates Split Arena and Terminal Error Capsule UI strings to Simplified Chinese", () => {
    expect(m(msg("Split Arena"))).toBe("同题竞技");
    expect(m(msg("Split Arena: Dual-Model Duel"))).toBe("同题竞技场");
    expect(m(msg("Press Ctrl+Enter to start"))).toBe("按 Ctrl+Enter 快速启动");
    expect(m(msg("Competitors"))).toBe("选手配置");
    expect(m(msg("Swap A / B"))).toBe("互换左右");
    expect(m(msg("Competitor A · Left"))).toBe("选手 A · 左侧");
    expect(m(msg("Competitor B · Right"))).toBe("选手 B · 右侧");
    expect(m(msg("Shared Prompt"))).toBe("共享提示词");
    expect(m(msg("Start Split Arena"))).toBe("开始同题竞技");
    expect(m(msg("Launching dual worktrees..."))).toBe("正在创建双 Worktree...");
    expect(m(msg("Arena"))).toBe("竞技场");
    expect(m(msg("Adopt Left"))).toBe("采纳左侧");
    expect(m(msg("Adopt Right"))).toBe("采纳右侧");
    expect(m(msg("Adopt this branch"))).toBe("采用此分支");
    expect(m(msg("Adopt {branch}"), { branch: "qwen4-max-tfth" })).toBe("采用 qwen4-max-tfth");
    expect(m(msg("Continue Duel"))).toBe("继续对决");
    expect(m(msg("Send to {count} Branches"), { count: 4 })).toBe("同步下发（4 路）");
    expect(m(msg("Sent follow-up prompt to {count} competitors"), { count: 4 })).toBe(
      "已同步下发至 4 个参赛分支",
    );
    expect(m(msg("Add competitor"))).toBe("添加对战位");
    expect(m(msg("2×2 Grid"))).toBe("2×2 四分屏");
    expect(m(msg("Competitors ({count}/{max})"), { count: 4, max: 4 })).toBe("对战位（4/4）");
    expect(m(msg("Start Split Arena ({count})"), { count: 4 })).toBe("开始同题竞技（4 路）");
    expect(m(msg("Confirm Discard All"))).toBe("确认放弃全部");
    expect(
      m(msg("Merge Competitor {label} ({branch}) into {base}"), {
        label: "C",
        branch: "arena/qwen4-max-tfth",
        base: "main",
      }),
    ).toBe("将选手 C（arena/qwen4-max-tfth）合并至 main");
    expect(
      m(msg("Merge Competitor A ({branch}) into {base}"), {
        branch: "prismux/arena-a",
        base: "main",
      }),
    ).toBe("将选手 A（prismux/arena-a）合并至 main");
    expect(m(msg("Confirm Discard Both"))).toBe("确认放弃双方");
    expect(m(msg("TypeScript Error"))).toBe("TypeScript 报错");
    expect(m(msg("Test Failed"))).toBe("测试失败");
    expect(m(msg("Ask /btw"))).toBe("一键 /btw 诊断");
    expect(m(msg("+ Chat"))).toBe("附入对话");
    expect(m(msg("{count} lines"), { count: 12 })).toBe("12 行");
    expect(m(msg("Send recent output to /btw"))).toBe("发送近期输出到 /btw");
    expect(m(msg("Terminal error diagnosis"))).toBe("终端报错诊断");
    expect(m(msg("Expand changed files"))).toBe("展开已更改的文件");
    expect(m(msg("Collapse changed files"))).toBe("折叠已更改的文件");
  });

  it("translates Cache Assassin Radar and Pocket Review Mobile Cockpit strings to Simplified Chinese", () => {
    expect(m(msg("Cache Radar"))).toBe("缓存雷达");
    expect(m(msg("TTL window"))).toBe("TTL 窗口");
    expect(m(msg("Prefix drift"))).toBe("前缀漂移");
    expect(m(msg("Tools / MCP prefix shift"))).toBe("工具 / MCP 前缀变动");
    expect(m(msg("System prompt shift"))).toBe("系统提示变动");
    expect(m(msg("TTL expired"))).toBe("TTL 超时过期");
    expect(m(msg("Model switched"))).toBe("切换模型");
    expect(m(msg("Cache drop events"))).toBe("缓存掉落次数");
    expect(m(msg("Estimated extra spend"))).toBe("估算额外开销");
    expect(m(msg("Top suspect"))).toBe("头号刺客来源");
    expect(m(msg("Cache hit dropped"))).toBe("缓存命中率骤降");
    expect(m(msg("Inspect Radar"))).toBe("查看雷达");
    expect(m(msg("Pocket Review"))).toBe("口袋审码");
    expect(m(msg("Desktop View"))).toBe("桌面视图");
    expect(m(msg("Code Diff"))).toBe("代码变更");
    expect(m(msg("Request changes"))).toBe("请求修改");
    expect(m(msg("Add unit tests"))).toBe("补齐单测");
    expect(m(msg("Narrow change scope"))).toBe("缩小改动范围");
    expect(m(msg("Check edge cases"))).toBe("检查边界条件");
    expect(m(msg("Active agents"))).toBe("运行中 Agent");
    expect(m(msg("Cache Assassin Radar"))).toBe("缓存刺客抓捕雷达");
  });

  it("translates unified permission boundaries, BTW ceiling copy, and Chat/CLI slash command hints to Simplified Chinese", () => {
    expect(m(msg("Ask a side question, @ mention files, / commands"))).toBe(
      "输入旁路提问，@ 引用文件，/ 使用命令",
    );
    expect(m(msg("Cannot exceed the main thread's current permission ceiling."))).toBe(
      "不可高于主会话当前的权限上限。",
    );
    expect(
      m(msg("BTW Permissions (inherited from main thread): {mode}. {description}"), {
        mode: "完全访问",
        description: "全部放行",
      }),
    ).toBe("BTW 权限（继承主会话）：完全访问。全部放行");
    expect(
      m(
        msg(
          "Auto-allows read-only inspection; asks before workspace edits, shell commands, and mutating tools",
        ),
      ),
    ).toBe("只读检查自动放行；工作区编辑、终端命令与变更工具需询问");
    expect(
      m(
        msg(
          "Auto-allows reads and workspace file edits; asks before shell commands, out-of-workspace writes, and external mutations",
        ),
      ),
    ).toBe("自动放行读取与工作区内文件编辑；终端命令、工作区外写入与外部变更需询问");
    expect(
      m(
        msg(
          "Auto-allows reads and workspace edits; reviews shell commands and external mutations automatically",
        ),
      ),
    ).toBe("自动放行读取与工作区编辑；自动审查终端命令与外部变更");
    expect(
      m(
        msg(
          "Auto-allows workspace edits, commands, and tools without prompts; child agents and BTW inherit up to this ceiling",
        ),
      ),
    ).toBe("工作区编辑、命令与工具均自动放行；子代理与 BTW 最高继承至此上限");
    expect(m(msg("Use the model selector below the composer to switch models."))).toBe(
      "请使用输入框下方的模型选择器切换模型。",
    );
    expect(
      m(msg("Use the reasoning effort and speed controls in the model picker below the composer.")),
    ).toBe("请使用输入框下方模型选择器中的推理强度与速度控制。");
    expect(
      m(msg("/{command} is already provided by Prismux UI controls."), { command: "context" }),
    ).toBe("/context 已由 Prismux 界面控件直接提供。");
    expect(
      m(msg("/{command} is for interactive CLI mode and is hidden in Chat mode."), {
        command: "debug",
      }),
    ).toBe("/debug 适用于交互式 CLI 模式，在对话模式下已隐藏。");
    expect(m(msg("/{command} is managed in Prismux UI"), { command: "effort" })).toBe(
      "/effort 已由 Prismux 界面接管",
    );
    expect(m(msg("/{command} is unavailable in Chat mode"), { command: "advisor" })).toBe(
      "/advisor 在对话模式下不可用",
    );
    expect(
      m(
        msg(
          "/{command} is for interactive CLI mode and was not sent as plain text. Launch a CLI mode session from the top + menu if needed.",
        ),
        { command: "advisor" },
      ),
    ).toBe(
      "/advisor 仅适用于交互式 CLI 模式，未作为普通文本发送。如需使用，请从顶部 + 菜单新建 CLI 模式会话。",
    );
    expect(m(msg("Nothing to compact yet"))).toBe("当前暂无可压缩的对话记录");
    expect(m(msg("Send a message first before compacting context with /compact."))).toBe(
      "请先发送消息后再使用 /compact 压缩上下文。",
    );
    expect(m(msg("Running standard native context compaction"))).toBe("正在执行标准原生上下文压缩");
    expect(
      m(
        msg(
          "This driver's native compaction API does not accept custom focus instructions; running standard /compact instead.",
        ),
      ),
    ).toBe("当前驱动的原生压缩接口不支持自定义附加指令，已自动执行标准 /compact 压缩。");
  });

  it("translates Plan/Walkthrough cards, unified .prismux storage settings, and extended WizTree auditor labels", () => {
    expect(m(msg("Implementation Plan"))).toBe("实施计划");
    expect(m(msg("Proceed"))).toBe("继续执行");
    expect(m(msg("Proceeding…"))).toBe("正在执行…");
    expect(m(msg("Proceeded with"))).toBe("已继续执行");
    expect(m(msg("Walkthrough"))).toBe("变更回顾");
    expect(
      m(
        msg("Storage & creation", {
          $context: "settings section about worktree and artifact storage",
        }),
      ),
    ).toBe("存储与创建");
    expect(m(msg("Plan & walkthrough artifact location"))).toBe("Plan 与变更回顾产物位置");
    expect(m(msg("Project sibling .prismux folder (Recommended)"))).toBe(
      "项目同级 .prismux 归属目录（推荐）",
    );
    expect(m(msg("Prismux core"))).toBe("Prismux 核心");
    expect(m(msg("Agent artifacts"))).toBe("Agent 额外产物");
    expect(m(msg("Project assets"))).toBe("已添加项目资产");
    expect(m(msg("All overview"))).toBe("全部总览");
    expect(zhCatalog["7f7a453713573e62"]).toBe("近期体积激增项（7 天）");
    expect(zhCatalog["fcf658dae1a1308e"]).toBe("自动清理规则");
    expect(m(msg("Run guardrails now"))).toBe("立即执行护栏巡检");
  });

  it("translates mobile emulator picker, running topbar, cold-boot stream, and idle auto-shutdown labels", () => {
    expect(m(msg("Mobile Emulator"))).toBe("手机模拟器");
    expect(m(msg("AI auto-launch & debugging ready"))).toBe("AI 自动拉起与调试已就绪");
    expect(m(msg("Stop emulator"))).toBe("关闭模拟器");
    expect(m(msg("Reconnect video stream"))).toBe("重连画面");
    expect(m(msg("Auto-shutdown idle emulators"))).toBe("模拟器闲置自动关机");
    expect(m(msg("Waiting for emulator boot and first video frame…"))).toBe(
      "正在等待模拟器系统启动与首帧画面…",
    );
    expect(m(msg("Auto-shuts down idle emulators after {minutes} min"), { minutes: 15 })).toBe(
      "无操作 15 分钟后自动关闭模拟器以释放内存",
    );
    expect(m(msg("Human control"))).toBe("人工接管中");
    expect(m(msg("Return to agent"))).toBe("交还 Agent");
    expect(m(msg("Network & Proxy"))).toBe("网络与代理");
    expect(m(msg("Sync host proxy"))).toBe("同步宿主机代理");
    expect(m(msg("Global default"))).toBe("全局默认");
    expect(m(msg("Root dev (google_apis)"))).toBe("Root 开发版（google_apis）");
    expect(m(msg("Allow privileged control on remote hosts"))).toBe("允许远程主机特权设备控制");
  });

  it("translates session auto-title block guidance, unified toast fallback, and trimmed text-generation copy", () => {
    expect(
      m(
        msg(
          "Headless HTTP API model used only for thread titles, voice transcript cleanup, and text-model reasoning translation.",
        ),
      ),
    ).toBe("纯无头 HTTP API 模型，仅用于会话标题、语音转文字润色与思考过程文本模型翻译。");
    expect(m(msg("Auto-titling paused for Antigravity"))).toBe("Antigravity 自动命名已暂停");
    expect(m(msg("Antigravity cannot auto-title with global hooks or MCP"))).toBe(
      "检测到全局 Hooks 或 MCP，Antigravity 无法自动命名",
    );
    expect(m(msg("Auto-titling unavailable on personal Google OAuth"))).toBe(
      "个人 Google OAuth 模型暂不支持自动命名",
    );
    expect(m(msg("Extension model cannot auto-title"))).toBe("扩展模型暂不支持自动命名");
    expect(m(msg("Configure text generator"))).toBe("去配置文本生成模型");
    expect(m(msg("View subscription guardrail"))).toBe("查看订阅免责护栏");
    expect(m(msg("Don't remind again"))).toBe("不再提示");
    expect(m(msg("Thread error"))).toBe("会话错误");
    expect(m(msg("Background operation timed out. You can dismiss this notice."))).toBe(
      "后台操作已超时，你可以关闭此提示。",
    );
  });
});
