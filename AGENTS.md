# Prismux · Agent 必读

> 本文件仅承载**跨机器工程红线、复用入口、不可自动化的决策口径与交付门禁**。
> 本机路径、工具链与凭据磁盘路径见 `docs/agents/local/<规范化用户名>.md`（规范见 [`docs/agents/README.md`](./docs/agents/README.md)）；历史架构宪法见 [`docs/specs/master-prompt-v1.3.md`](./docs/specs/master-prompt-v1.3.md) 与 [`docs/specs/ui-ux-design-mandate.md`](./docs/specs/ui-ux-design-mandate.md)（**只读归档，未经明确授权严禁修改**）；插件开发与 Hook/Token 详表见 [`docs/plugins/plugin-development-guide.md`](./docs/plugins/plugin-development-guide.md) 与 [`docs/plugins/official-hooks-and-theme-tokens.md`](./docs/plugins/official-hooks-and-theme-tokens.md)。

## 零、开工前先读本机环境档案

- 按 [`docs/agents/README.md`](./docs/agents/README.md) 规范化 `$env:USERNAME` 后读取 `docs/agents/local/<规范化用户名>.md`（如 `Fish` → `docs/agents/local/fish.md`）；缺失时复制 [`docs/agents/local/_template.md`](./docs/agents/local/_template.md) 单独提交（严禁写入任何凭据正文）。
- **优先级**：单机路径、缓存、凭据路径与本机网络现象以个人档案为准；工程红线、品牌常量、合规口径与交付门禁以本文件为准。

## 一、品牌常量、仓库地图与工具链

| 常量                          | 标准值                                          | 说明                                                                          |
| :---------------------------- | :---------------------------------------------- | :---------------------------------------------------------------------------- |
| `APP_NAME` / `APP_SLUG`       | `Prismux` / `prismux`                           | 正式名称 / CLI 与 `~/.prismux`（严禁混入 `fish` 词根或遗留 `<APP_*>` 占位符） |
| `NPM_SCOPE` / `PLUGIN_PREFIX` | `@prismux` / `prismux-plugin-`                  | 内部包与官方插件作用域 / 社区插件前缀（Topic：`prismux-plugin`）              |
| 上游仓库                      | `https://github.com/Fish-under-sea/Prismux.git` | 第一方 Monorepo（包边界以 `pnpm-workspace.yaml` 为单一真相源）                |

- **工具链**：`Node >= 24.12.0`、`pnpm@12.3.4`、`vite-plus`（`vp`）、`TypeScript >= 5.8`（自研包遵守 `NodeNext` + `verbatimModuleSyntax`，相对导入带 `.js` 后缀，纯类型用 `import type`）、`Electron 44`、`React 19`、`Rust >= 1.85`。
- **职责与复用入口（新增功能先查后建）**：
  - 协议与公共类型：`packages/contracts`（`@prismux/core-contracts`）、`packages/protocol`、`packages/shared`。
  - 视觉、Token 与壁纸：`packages/prismux-appearance`（`--pmx-*` 样式 token 与主题基底）、`packages/prismux-wallpaper`；Web 公共组件、下拉/表单、设置容器与 i18n 语言包位于 `apps/web`（改动文案必跑 `pnpm i18n:check`）。
  - 核心后端与内核：`apps/server`、`apps/daemon`、`packages/{memory-core,cordis-kernel,sync-vault}`、`native/resource-monitor`。
- **零依赖运维脚本**：`scripts/` 直接由 Node 24 原生 TS 运行，禁止 `enum`、构造函数参数属性等需转译语法。
- **Git Hooks 洁净**：执行 `pnpm install` / `vp` 必须设 `VP_GIT_HOOKS=0`；严禁向 `.git/config` 写入 `core.hookspath` 或修改 `~/.gitconfig`。

## 二、绝对工程红线

> 机械可检规则（循环依赖、品牌纯净、热路径阻塞、私有端点、零冷启动外联、插件零运行期 `@prismux/*` 导入、许可与供应链 SHA、文档断链）已由 `pnpm test:scripts`、`oxlint-plugin-prismux`（`pnpm lint`）与 [`.github/workflows/pr-ci.yml`](./.github/workflows/pr-ci.yml) 自动兜底；以下为开发与评审必须守住的架构与合规边界：

1. **纯本地零遥测与独立底座**
   - 彻底切断一切静默遥测、远端云账号绑定与冷启动外联；远控仅保留局域网 / Tailscale 纯二维码配对，严禁恢复云端登录或付费导流。
2. **禁止回流 4 项已裁撤冗余模块**
   - 禁建脱离会话的重型项目看板（Task Board）、AgentTeam DAG、Skill Lens、Visual Companion 及自建重型归档后端；统一以五大原语替代（`PersistentPtyPool`、`HandoffEngine`、`CollectorAndGuard`、`LifecycleHookBus`、`WorktreeSandbox`）。
   - **保留并持续打磨**：原生轻量线程归档（`/settings/archived`）、Orca 轻量工作区板（`/workspace-board`）与任务（`/tasks`）。
3. **单文件 SQLite 记忆与物理隔离**
   - 固定单文件 `~/.prismux/data/memory.db`（`SQLite WAL + FTS5 + sqlite-vec`），零外部数据库/Obsidian 运行依赖；坚持小而精准的原子化存储与小预算渐进式检索。
   - 传输层必须经 `forwardIdentity` 覆写 `_callerScope`，**绝不信任模型自报参数**；`qq_group:<gid>` 物理锁定 `WHERE namespace = 'social/qq-group-' || :gid AND deleted_at IS NULL`。
4. **原生 CLI 身份、Antigravity 合规（2026-12-01 第 6 条）与订阅风控**
   - 保持 Codex（`codex_cli_rs`）、Claude Code 与官方未修改 `agy` / `agy acp` / `agy -p` 原生身份；严禁私有端点、窃读 `state.vscdb`/Keyring/Cookie、裸模型反代或多号池化；额度维持 15 分钟随机抖动缓存 + 懒刷新 + 不并发双开 `/credits`。
   - **AGY 三档边界**：
     - **免签直通**：本人官方 `agy` + Google 第一方 Gemini（主秘书、跨代理/蜂群、本人唯一 5–13 位纯数字 QQ 白名单私聊、精确个人发件人邮箱严禁 `*@domain`、四层熔断夜间工场、间隔 ≥ 15 分钟本机定时任务）。
     - **Switch A 默认锁定（403）**：AGY 内置第三方模型（如 Claude）与辅助纯文本 JSON 生成，须在 `/settings/providers#subscription-risk-waiver` 签免责并开启 Switch A。
     - **单人白名单与多人硬锁（`AGY_MULTI_USER_FORBIDDEN` / `OWNER_ONLY_SUBSCRIPTION_LOCKED`）**：QQ 群聊在「指定回复人员白名单仅主人」单人模式下个人订阅号（含 AGY 第一方 Gemini / Pi / OpenCode / Gemini / Codex / Claude）免签直连，未签/受限时前后端硬锁禁止切换全群或添加他人 QQ；多人 QQ 群聊与外部 Webhook 永久禁调个人 AGY，须路由至非 AGY 的 `qqGroupFallbackProvider` / 本地引擎。
   - **统一鉴权探针与 Switch B**：`PrismuxProviderProbeService` 无侵入分类 `api_or_custom` / `local` / `subscription_oauth` / `unknown`（零读凭据正文，严禁将 CCS / Magpie / 自定义端点 / API Key / Cloud IAM / `unknown` 误判为 OAuth）；外部个人订阅 OAuth 跨代理/蜂群默认 403（须开 Switch B），`api_or_custom` 与 `local` 100% 免签直通。
   - **免责弹窗红线**：双层磨砂模糊 + 5 秒强制倒计时 + 单行完整原文确认输入；严禁一键复制按钮或「可复制/粘贴」文案，仅保留自然选中（`select-text`）。
5. **官方独立插件严禁预装**
   - 活跃官方插件以 `plugins-official/catalog/official.json` 为单一真相源（当前为 **`qq`** 与 **`composer-mascots`**），核心主程序与桌面安装包**严禁捆绑预装**；`pet`、`ssh`、`fishdock-hook` 已永久停用，严禁重新打包上架。
   - 社区/官方插件均受 `distribution: "managed"` 托管单写锁、免 Git 无脚本流式安装与 `0600` 凭据隔离约束。
6. **视觉层 0 Token 与界面/壁纸一致性**
   - **纯宿主 0 Token**：壁纸、8 分区 360° Fresnel 液态玻璃、6 款诗意基底（`pure` / `starry-violet` / `emerald-stars` / `sakura-drift` / `ocean-caustics` / `gilded-lunar`，右侧边栏与 `/settings/appearance` 双向同步）、24h 动态天穹、伴宠挂件、字体调色、音频律动与安装向导严禁向模型注入 Tool Schema 或 System Prompt；保障 ≥ 4.5:1 对比度与无 GPU / 减少透明度降级。
   - **布局与控件一致性**：`<PrismuxStageFrame>`（`14px` 内凹圆角 + 单层 `shellCutout` SVG 遮罩）覆盖含最大化右侧边栏的主工作区且避免双重模糊；`@pierre/trees` 焦点与选中色绑定 `--pmx-accent` / `--pmx-glass-base-*`（禁硬编码 `#009fff`）；全部 `/settings/*` 统一全宽（`SettingsPageContainer width="full"`、`max-w-none`、`px-6`）。
   - **Steam Web / Scene 壁纸红线**：Web 壁纸执行零 Referer `../` 越界钳制、画布就绪守卫与默认全局静音；Scene（`scene.pkg`）4K/8K 图像与内置 MP4 走零拷贝 Range 流与视口百分比缩放，Puppet 骨骼动画与 DXT 背景须完整回退至 `preview.gif` / `preview.jpg`。

## 三、高频校验命令与跨机器环境坑

- **日常常用验证**：`pnpm test:scripts`（架构/安全/合规/文档断链守卫）、`pnpm fmt:check`、`pnpm lint`（含 `oxlint-plugin-prismux` 规则）、`pnpm i18n:check`、`pnpm typecheck:core`。

| 现象                                             | 标准处置                                                                                           |
| :----------------------------------------------- | :------------------------------------------------------------------------------------------------- |
| Node 24 `npm pack/publish` 大包报 `Z_DATA_ERROR` | 插件归档走 `pnpm plugin:pack`（含 `gunzipSync` 自检）；npm 大包发布切 Node 22 LTS                  |
| Windows 深路径 `Filename too long`               | Git 显式加 `-c core.longpaths=true`                                                                |
| Windows Rust 链接偶发 `0xC0000005`               | 在 `native/resource-monitor` 固定传 `cargo check/test/build -j 1`                                  |
| Electron 子进程 / PTY 误入纯 Node 模式           | 子进程 `env` 必须剔除 `ELECTRON_RUN_AS_NODE`                                                       |
| 沙箱 `node --test` 报 `spawn EPERM`              | 常规跑默认隔离；受限时临时加 `--test-isolation=none`，真子进程用例须单次授权重跑                   |
| `git`/网络 `unexpected eof` 或 `schannel` 异常   | Git 追加 `-c http.sslBackend=openssl -c http.version=HTTP/1.1`；TUN 模式先清空残留 `HTTP(S)_PROXY` |
| `vp` / `pnpm install` 写脏 `core.hookspath`      | 固定 `VP_GIT_HOOKS=0`，提交前核验 `git config --local --get core.hookspath` 为空                   |

## 四、提交规范与禁入库物

- 按精确路径暂存原子提交，**严禁 `git add .` / `git add -A`**。
- **禁入库物**：`.work/`、任何凭据（`.env`、`.npmrc`、密钥）、构建产物（`dist/`、`dist-electron/`、`target/`、`*.wb-plugin`、`*.sha256`）及未授权修改的 `docs/specs/*`。
- 个人环境档案（`docs/agents/local/<user>.md`）与业务/发版提交严格分离。

## 五、标准发版与四端交付门禁

1. **版本递进、双更新通道与命名口径**：
   - **双更新通道**：软件内更新统一精简为 **「正式版」**（默认，不接收预发布）与 **「先行版」**（发布前测试用，**仅使用 `beta`**，全量跑通验收后再打包无后缀正式版；`v1.0.0` 正式版上线后正式废除 `rc` / `alpha` / `preview` 后缀，历史旧标签仅作更新器向后兼容识别）。
   - **递进与满 9 进 1**：未指定版本时按改动量级抉择——正式版常规新功能/修复按修订号 `+0.0.1`（发版前测试先走 `x.y.z-beta.1..N`；测试期修补/微调仅 Beta `+1`）；严禁未经要求 `+0.1` 跳级；**满 9 进 1**（如 `1.0.9` → `1.1.0`，禁 `1.0.10`）；大版本跨级（`1.x` → `2.0.0`）须用户明确确认。
   - **正式版 vs 先行版（Beta）标签与大小写**：
     - **正式版**（无预发布后缀，如 `1.0.0` / `1.0.1`）：Tag `v1.0.0`、Release 标题 `Prismux v1.0.0`、GitHub `--latest` + `isPrerelease: false`、Gitee `prerelease: false`、npm 发布不带 prerelease tag（使用默认 `latest`）。
     - **先行版（仅 Beta）**（发布前测试，如 `1.0.1-beta.1`）：SemVer / Tag / `package.json` / npm 用小写 `beta`（npm 带 `--tag beta`），Release 标题 / UI / 文档用 `Beta`（`Prismux v1.0.1-Beta.1`）；在 GitHub 须标 `--prerelease`（不覆写 `--latest`）、Gitee 标 `prerelease: true`，保证默认「正式版」通道用户只接收正式版、主动切换「先行版」才接收 Beta 测试版。
   - 执行 `node scripts/update-release-package-versions.ts --scope workspace <version>`，更新 `README.md` / `README.en.md` 并跑 `node scripts/render-readme.mjs --version <version>` 肉眼核验版本卡。
2. **打包前强制本地等价预检（与 `.github/workflows/pr-ci.yml` 100% 对齐，任一失败即阻断）**：
   - 清空代理后跑绿：`pnpm test:scripts`、`pnpm fmt:check`（改 `README*.md` / `official.json` 后必复跑）、`pr-ci.yml` 的 `build-and-typecheck`（含 `vp run build:desktop`、`pnpm typecheck:core` 与 `@prismux/{desktop,web}` 的 `effect-tsgo tsrs --noEmit`）与 `core-unit-tests` + 本次受影响包单测。
   - 核查 `docs/specs/*` diff 为 0、`core.hookspath` 为空、`~/.gitconfig` 未改；关键 UI 改动跑实机 Electron 44 截屏自审并确认零残留 `electron.exe`。
3. **打包红线（`pnpm release:build`）与三端统一命名**：
   - 三端安装包统一严格对齐 `Prismux-<version>-<os>-<arch>.<ext>`（Windows：`Prismux-<ver>-win-x64.exe`；macOS：`Prismux-<ver>-mac-arm64.dmg` / `Prismux-<ver>-mac-x64.dmg`；Linux：`Prismux-<ver>-linux-x64.AppImage` / `Prismux-<ver>-linux-x64.deb`）。
   - Windows NSIS 保持 `perMachine: false`、默认 `$LOCALAPPDATA\Programs\Prismux`、双语快捷方式页、非 `.asar` `vec0.dll` 与随包 `7za.exe`、**零预装官方插件**；仅打包 `official.json` 中的活跃官方插件。
4. **发行说明固定模板（统一单一真相源，严禁手写跑偏）**：
   - GitHub 与 Gitee 发行说明必须通过 `node scripts/render-release-notes.ts --dir <releaseDir> --highlights <highlights.md> [--summary <一句话定位>] [--sync-github]` 生成（底层复用 `scripts/publish-gitee-release.ts` 的 `buildReleaseNotesTemplate` 与 `plugins-official/catalog/official.json`），严格保持 4 段固定顺序：
     1. **`## ✨ 更新亮点与变更摘要`（永远置顶首位）**：写清本次新增功能、体验优化与问题修复；**发布无后缀正式版（如 `v1.0.2`）时，必须完整汇总自上一正式版以来所有先行版（`beta.1..N`）及本轮收尾的新增功能、体验优化与问题修复，严禁仅罗列最后一个提交的增量改动**；
     2. **`## 📦 下载指南：我应该怎么下、下哪个文件？`**：首选软件内一键更新引导 + 按系统/架构分列的 5 行三端下载矩阵（含 Windows NSIS / Gitee 80 MB 分卷、macOS arm64/x64 与 `xattr -cr` 放行、Linux AppImage/deb 安装命令、大小与 SHA-256）；
     3. **`## 🧩 官方可选插件与平台适配矩阵（默认零预装）`**：列出 `official.json` 中全部活跃插件、定位、适配平台/运行面、直链 `.wb-plugin` 与 npm / npmmirror 命令；
     4. **`## 🔐 完整性校验与分卷还原命令`**：PowerShell（单文件 / Gitee 逐卷校验与 `7z x` 还原）及 macOS / Linux 终端校验命令。
   - 跨平台 CI（`.github/workflows/release-desktop.yml`）上传 macOS / Linux 资产并合并 `SHA256SUMS.txt` 后，追加 `--sync-github` 重渲一次并同步更新 GitHub（`gh release edit --notes-file`）与 Gitee（`publish-gitee-release.ts --notes`）说明，使三端真实字节数与 SHA-256 完整落盘。
5. **打标、双推与四端验收**：
   - 打 Annotated Tag `v<version>`，双推 `main` 与 Tag 至 `origin`（GitHub）和 `gitee`，确认 GitHub `pr-ci.yml` 全绿。
   - **GitHub Release**：正式版标 `--latest`（先行版 Beta 标 `--prerelease` 不覆写 `--latest`），上传安装包与活跃插件并核验 SHA-256（**严禁删历史 Release/附件**）。
   - **Gitee Release（每次发版必跑且脚本内置前置自动清理）**：执行 `node scripts/publish-gitee-release.ts --dir <releaseDir> --tag v<version> --notes <release-notes-gitee.md>` 上传 80 MB `.7z.001..N` 分卷与活跃插件并验匿名 `HEAD 200` 与 SHA-256；脚本在上传前会**自动按 900 MiB 安全预算清理旧版附件（保留全部历史 Release 说明页，且在 Beta 先行版发版时优先保护最新正式版附件）**，防止触发 Gitee 1 GB 附件配额上限；禁止跳过 Gitee 同步。
   - **GitHub Packages**：确认 `.github/workflows/publish-github-packages.yml` 成功，Packages 计数严格等于活跃插件数。
   - **npm**：切 Node 22 LTS 发布活跃插件包（正式版用默认 `latest`，先行版 Beta 带 `--tag beta`），停用包保持 `npm deprecate`，用 `npm view` 验线上版本。
