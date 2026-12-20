# Prismux 本地开发交接文档

_更新：2026-12-20（macOS arm64 本机实测口径）_

## 1. 项目与仓库地图

| 项             | 位置/状态                                                                                                                       |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| 上游           | `Fish-under-sea/Prismux`（remote 名 `origin`），主线在 `761644068` = v1.0.4（正式版，官方同步发 Win/macOS/Linux 包）            |
| Fork           | `v20227/Prismux`（remote 名 `fork`），远端没有任何新增分支或提交                                                                |
| 规范开发树     | **`~/Prismux-dev`**（不要再往 `~/Prismux-mac-work` 开发，它是最初构建副本）                                                     |
| 当前分支       | `local/dev-accumulated`，领先上游 **113**、落后 **0**（已合上游至 v1.0.4），工作区干净                                          |
| 已安装应用     | `/Applications/Prismux.app`（最终链构建，已实机启动验证）                                                                       |
| DMG 备份       | `~/Downloads/Prismux-1.0.4-mac-arm64.dmg`（221 MB，SHA-256 `633df0bbaf505156049dba84f3d426ddb4b6c3090911617b68bbbc8c7354d4ac`） |
| 逐项对账真相源 | `docs/audits/pdf-reconciliation-2026-12-14.md`（PDF 16 项对照 + R1–R12 残余台账）                                               |
| 本地差异清洗   | `docs/audits/local-cleaning-2026-12-20.md`（274 文件六类清单：全为有意工作，无可还原残留；含 5 文件格式漂移说明）               |

## 2. 硬约束（接手前必读）

1. **本地开发为主**：可以本地 `git commit`；**push 仅限自有 fork（`v20227/Prismux`）且须用户明确指令**；未经用户授权禁止向上游提 PR。
2. **只做 Mac**：Linux/Windows 后端仅保留接口，不测试、不开发（R1，按范围决定）。
3. 提交规范：精确路径暂存，**严禁 `git add .`**；禁入库物（凭据、构建产物、`docs/specs/*`）见 `AGENTS.md`。
4. 所有 `pnpm`/`vp` 命令前固定 `export PATH="$PWD/node_modules/.bin:$PATH" VP_GIT_HOOKS=0`（防 hooks 写脏 `core.hookspath`）。
5. 上游 PR 现状（只读信息）：#42 OPEN（我们的 Mac 三修复，内容已在本地 `48cee46`）；#43 已关闭撤回（内容在本地 `351e4fb`，补丁备份在 `~/Downloads/Prismux-security-fix-withdrawn.patch`）。
6. **注释不写废话**（对齐 T3 开发模式）：默认不写，只写代码表达不了的三类——外部怪癖、不变量/约束、为什么不选另一条路；一组最多 4 行，超长背景进 `docs/audits/` 决策记录，代码里只留约束加链接；禁章节分隔线、复述下一行、测试步骤标签、裸 TODO/无链 `#123`、成块注释掉的旧代码。已由 `prismux/no-low-value-comments`（error）+ `pnpm lint` 执法，本文档同理只写现状与约束，不追加过程叙事。

## 3. 已经做了什么（46 个本地提交，领先上游）

**安全与隔离**

- dispatch 入口不再转发自报 `probeSnapshot`/`ownerVerified`；群聊取消 `owner_chief` 私密记忆召回并统一脱敏人设（`351e4fb`）。
- HookBus 注册凭据访问守卫（`.env`、`credentials-master.key`、私钥类路径拦截）（`3bcf51b`）。
- argv 明文令牌消除：桌面端改经环境变量传 daemon/core 令牌（`1a65885`）。
- 插件隔离三段式：per-plugin 身份作用域桥（`613dfe5`/`d0741ee`）→ worker 线程 RPC 隔离（`9e3af27`）→ macOS sandbox-exec 子进程 + daemonUrl 热更新 + per-plugin egress 策略（`2227671`/`f4474f1`/`f9e7588`）。
- sandbox-exec 真接线测试命令与 agent CLI 本体、出口代理生命周期（`625d9cf`/`611c152`/`d1e2761`）。

**构建与分发**

- Mac 三修复：全局 tar 锁定 7.5.24、补 darwin vec0.dylib SHA、安装器放行 `.dmg/.zip`（`48cee46`，即 PR #42 内容）。
- 打包缺件硬失败（daemon/sqlite-vec 默认必达，环境变量可豁免）（`1ef3aba`）。
- 插件自动升级默认关，消除冷启动外联例外（`eb78718`）。

**可靠性（夜间工场 / 蜂群 / 记忆 / 编排）**

- 熔断盲区与孤儿计数（`440599d`/`48548c3`）；`McpTimeoutBreaker` open/half-open 状态机（`0a64187`）；任务级总 deadline 与落盘失败显式暴露（`99c10ce`）。
- 蜂群单父活跃上限、递归深度闸门与 daemon 配置联动（`69ad67c`/`cc14b8e`）。
- `ScopedMemoryQueryCache` 接入 `SqliteMemoryStore.query` 生产路径（`6998f01`）；可选内置 Embedding，未配置诚实降级纯 FTS（`f4f9c03`）。
- Outbox lease 正式启用：claim 写租约、心跳续租、过期回收（`e4850df`）。
- Handoff 经可注入 launcher 真建线程 + 生产无头 LLM 蒸馏（`1624901`/`1ab4a3c`）；PTY 环形缓冲落盘回放（`3372ba6`）。

**CI 与测试治理（排除表 60 → 1）**

- 新增 macOS 作业与独立 `macos-server-tests`（75 分钟超时），含 Playwright headless shell 安装步骤。
- server 类型错误清零并入 CI（`77ea0e2`）。
- 逐批修复移出排除文件至只剩 1 个（`57ba52b` 起至 `c8f465d4`）：回放夹具、cli 簇、storageCleanup、迁移簇、Acp 双文件、ManagedPolicy、ClaudeAdapterV2、Checkpoint 双文件、ProjectionStore、runtimeLayer、TransferBudget、AntigravityInstallation、ClaudeSkills 等。
- 关键生产修复：elicitation OMP 字段交换（`packages/provider-acp`）、ACP 初始化中断透传含 stderr 的终止错误 + `getStderrTail`、ManagedProjectFolders canonical 比较、ClaudeSkills 父目录 canonical 比较、PortScanner 按进程组成员读环境变量。

### 3.1 架构拆分与去重进展（2026-12-15）

- **测试去重**：拆分时逐文件复刻的 header 收敛为 testkit 单份实现，6 个家族
  （RemoteDelegation / CheckpointRollback / GitManager / storageCleanup /
  GitVcsDriverCore / serviceLauncher）合计约 37,500 → 28,900 行（−8,600 左右），
  逐家族用例计数与拆分前一致，tsgo 0 error。
- **生产代码按域外移**：`Orchestrator.ts` 17,698 → 17,199 行，三批共 35 个纯函数外移：
  - `OrchestratorThreadState.ts`（184 行，13 个）：run ordinal / wake 时间戳 /
    unfinished-work 判定 / live-run 判定 / PR watch 变换组 / terminal status 映射；
  - `OrchestratorCommands.ts`（236 行，10 个）：threadId 归属 / 标题判定 /
    delegated-tasks stop / metadata 续跑 / thread.create 首条消息 / 子代理跟进判定；
  - `OrchestratorProjectionQueries.ts`（190 行，12 个）：stable run / source point /
    provider thread & turn 查询 / conversation & dispatch 会话选择 / 会话去重 / handoff 判定。
  - 验证：orchestration-v2 全目录 3304 过 / 3 跳过 / 0 败（每批后复跑），tsgo 0 error，守卫 82/82。
- **大文件按域拆分（第二批）**：
  - `ClaudeAdapterV2.ts` 15,740 → 15,387 行，新增
    `ClaudeUsage.ts`（197 行，token 计量/auto-compact 阈值/stream usage 合并，12 个纯函数与类型）
    与 `ClaudeResumeCompaction.ts`（193 行，resume/compaction 游标与 fork/rollback 边界，7 个函数）；
    保留 `claudeProviderTurnTokenUsage` / `claudeResumeSessionAt` 的 re-export 维持测试公开面。
    验证：Claude 13 个测试文件 479/479。
  - `ProjectionStore.ts` 9,984 → 9,641 行，新增
    `ProjectionReducers.ts`（356 行，`applyToProjection` 与 10 个纯 reducer/可见项辅助）；
    保留 `applyToProjection` / `emptyProjection` 的 re-export 维持 Orchestrator 导入。
    验证：ProjectionStore.test 62 过 / 1 跳过，orchestration-v2 3304 过 / 3 跳过 / 0 败。
- **大文件按域拆分（第三批）**：
  - `packages/provider-acp/src/server/adapter.ts` 12,603 → 11,678 行：新增
    `AcpUsage.ts`（603 行，16 个声明：usage 计数抽取/per-turn usage/live token usage/上下文注入用量）
    与 `AcpToolProjection.ts`（418 行，23 个纯函数/类型：工具输出/文本、diff 预览、退出码、路径解析、
    web 搜索投影、状态映射）；`selectPermissionOption*` 依赖会话态留在 adapter，
    `stoppedToolStatus` 参数收窄为 `{ interrupted }` 解耦。
    验证：provider-acp 116/116，server AcpAdapterV2 144/144，tsgo 0 error。
  - `apps/daemon/src/server/OvernightRoutes.ts` 8,344 → 7,996 行：新增
    `OvernightMailParsing.ts`（约 420 行，27 个声明：邮件预设表/ID 判定/ANSI 清洗/CLI 输出解析/邮箱抽取），
    原导出名以 `.js` 后缀 re-export 维持测试导入。
    验证：daemon 全量 290 项（281 过 / 0 败 / 9 跳），overnight-routes 17/17，tsgo 0 error。
- **单测每文件固定开销评估（pool 选型）**：默认 `forks` 每文件独立子进程。
  实测换 `threads`：Claude 适配器 13 文件 479 用例组 6.5–7.0s → 5.7–5.9s（约 −13%），
  但在 sqlite/git/worktree 脏集合（63 文件 821 用例）上更慢（56.8s vs 49.5s）
  且出现 1 个失败（`WorkspaceSearchIndex` 拒绝 home 目录索引用例），计数也不稳。
  结论：**保持 `forks` 默认**，不切 `threads`；每文件开销主要来自各测试文件自身
  重建 Effect 层，只能靠测试基建级共享引导来降（高风险，未做）。
- **适配器共性**：`ProviderAdapterShared.ts` 合并两套适配器逐字节相同的
  `providerGoalsEqual` 与 `isProviderAdapterRuntimeRequestResponseError`；
  `isTerminalProviderTurn` 语义不同（Codex 要求 nativeTurnRef）保留各自版本。
  可行性结论见 `docs/audits/adapter-commonality-2026-12-15.md`：
  277 个 Claude 函数体中仅 18 个含与 Codex 共享片段（约 6.5%），
  大规模统一抽象不划算，改为 ClaudeAdapterV2 内部按域拆分。
- **不做“生成代码不入仓”**：`packages/effect-acp` 与 `packages/effect-codex-app-server` 的
  `_generated/*.gen.ts`（约 7.7 万行）由 `scripts/generate.ts` 生成，而生成器**联网拉取**
  上游 schema（GitHub API / 上游 release，无完整性校验）。改为构建期生成会把离线构建
  变成网络依赖并引入供应链风险，故保持入库；若后续要瘦身，应先给上游 schema 加 SHA 钉扎与本地缓存。

### 3.2 合并上游 v0.6.0-RC.3（2026-12-15）

- 上游 `d1e3175d0`（十二节日堆料/连续模型选择器/蜂群 Worktree 池与分类归档等，230 文件）
  - `9966b7050`（发布 v0.6.0-RC.3）。与我们本地仅 12 个文件重叠，唯一冲突为
    `apps/server/src/storageCleanup.test.ts`（我们已拆分为 testkit + 5 个分片）。
- 冲突处理：上游在既有 describe 中只改了少量期望（`No rules apply` 等）且无新增用例，
  该期望与合并后的生产代码矛盾（上游 CI 不跑 server 测试）；因此既有 describe 保留
  本地已修正版本（含品牌前缀修正 `refs/prismux/`、`.prismux` dev home），
  仅并入上游新增的 describe `ephemeral subagent workspace row filtering`（2 个用例，
  需在 part5 补 `cleanupTestLayer` 导入）。
- 合并后门禁：protocol/daemon 构建 0 错；server/daemon/web `effect-tsgo` 0 error；
  守卫 82/82；storageCleanup 241 项（240 过 / 1 跳过 / 0 败）；
  orchestration-v2 147 文件 3316 过 / 3 跳过 / 0 败；daemon 291 项（282 过 / 0 败 / 9 跳）。
- 注：0.6.0-rc.3 的 DMG 尚未重打；下次需要时 `pnpm build:desktop && pnpm dist:desktop:dmg` 并替换 Downloads 旧包。

### 3.3 合并上游 v1.0.4（2026-12-19）

- 上游从 v0.6.0-RC.3 跳至正式版 v1.0.4（69 个提交、537 文件，含设备模拟器全链路、
  Plan 模式与斜杠命令、双通道更新、Worktree 池；官方首次同步发 macOS `.dmg`）。
  上游已合入我们的 PR #42（`eaac5440e`），Mac 三修复不再重复。
- 试合并（`git merge-tree`）显示 27 个重叠文件里只有 5 个冲突：
  desktop prismux.ts/测试取上游超集版；`updater.ts` 保留我们
  `pluginAutoUpgradeEnabled: false`（上游 v1 默认 true，与零冷启动外联红线冲突）
  并入其双通道机器；`ClaudeAdapterV2.test.ts` 保留拆分版并把上游 +9 行
  contextUsage 断言搬进 `wake-usage` 分片；`provider-acp/adapter.ts` 把上游
  `providerRequestKind` 新签名移植进 `AcpToolProjection.ts`（调用点已自动合并）。
  其余重叠文件婚合干净，试合并树已核对双方关键标记共存。
- 上游 v1.0.4 自身的 server 类型检查有 25 个错误（其 CI 不跑 server tsgo，
  已用纯上游工作树验证同为红色）：本次全部修到 0（Orchestrator 的
  ContextHandoffService 引用/两处 Pick checkpoints、Claude interactionMode、
  Codex startTurn 包装、RpcInstrumentation 补 device.manage、
  settledOverride "open"→"active" 更名对齐、DeviceControlState 死条件、
  DeviceFullControl 的 tryPromise/try 改写、AndroidAvdManager 定时器说明、
  DeviceService 两处 Effect.fn），单跑验证无行为变化。
- 合并后 orch 目录 5 个失败全部定位（纯上游同样复现）：Antigravity Plan
  policyMode 无守卫 setMode 致开会话失败（已按同函数容错模式修生产代码，
  并顺带修 close 时 releaseLaunchers 被门控的真 bug）；`/compact ` 前缀语义
  与 handoff 预算 16k→32k 是上游有意变更（更测试期望）；ACP replay notes
  期望缺 Plan artifact 后缀（在 ReplayRuntimeInstructions 对 acpRegistry
  驱动追加 `<any>` 前缀容忍）。全量另有 4 处上游不一致（ffmpeg 平台路径、
  SDK 文案标点、MCP 工具清单预算 46382→57412、Codex review 斜杠命令）已一并修复。
- 门禁/指标（合并后最终态）：server/daemon/web/provider-acp `effect-tsgo` 0 error；
  守卫 83/83；daemon 294 项（285 过 / 0 败 / 9 跳）；orchestration-v2 3326 过 / 3 跳过 / 0 败；
  全量子集 572 文件 9262 过 / 1 负载偶发（见 §4）。DMG 为本地未签名构建
  `Prismux-1.0.4-mac-arm64.dmg`（221 MB，SHA 见 §1），已安装实机验证
  （热启动 3.26s 到 3773 就绪、响应 200、argv 无令牌），Downloads 只留当前版。

## 4. 验证证据（macOS arm64 本机实测）

| 项                             | 结果                                                                                                                                                                                 |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| server 子集（CI 同款，1 排除） | v1.0.4 合并后全量并行（572 文件，9314 用例）：9253 过 / 4 上游不一致失败 → 修复后复跑 **9262 过 / 1 负载偶发（serverSettings symlink，单跑 82/82×2）/ 0 其余失败**，303.1s           |
| 入禁文件数                     | 521（总 522，仅排除 1 个，见第 5 节）                                                                                                                                                |
| 类型检查                       | server、provider-acp 均 0 error / 0 warning                                                                                                                                          |
| 测试并行与拆分                 | 7 个巨型测试文件拆为 38 个文件（Claude wake/ProviderSwitch/GitVcsDriverCore/GitManager/ClaudeReplay/RemoteDelegation/storageCleanup），逐文件计数与拆分前一致（提交 `7cd17d93a` 起） |
| CI 分片                        | `macos-server-tests` 三分片矩阵（`WeightedShardSequencer` + 实测权重 363 条）；本地分片验证精确不重不漏                                                                              |
| 0.6.0 整机基线                 | 冷启动到 3773 就绪：首次安装 6.14s（冷缓存）、热启动 3.22s；空闲 RSS ~473MB（稳态，启动瞬时峰值 ~1.17GB）、空闲 CPU 单核口径 ~4.4%；DMG SHA 见 §1                                    |
| 守卫 `pnpm test:scripts`       | 82/82                                                                                                                                                                                |
| provider-acp 全包              | 116/116                                                                                                                                                                              |
| DMG 实机                       | 已安装启动：Electron + server（3773 返回 200）+ daemon + resource-monitor，daemon argv 无令牌；SHA 见第 1 节                                                                         |

常用验证命令（在 `~/Prismux-dev` 下）：

```bash
export PATH="$PWD/node_modules/.bin:$PATH" VP_GIT_HOOKS=0
pnpm --filter @prismux/server exec vp test run <files>          # 定向测试
pnpm --filter @prismux/server exec effect-tsgo tsrs --noEmit   # 类型检查（0 error 口径）
pnpm test:scripts                                              # 82 项守卫
pnpm --filter @prismux/daemon build                            # daemon 构建
pnpm build:desktop && pnpm dist:desktop:dmg                    # DMG 构建（产物在 release/）
```

全量子集命令口径：读 `.github/workflows/pr-ci.yml` 的 `EXCLUDES` 列表，逐项加
`--exclude '**/<path>'`，`CI=true` 后在 `apps/server` 下跑
`vp test run`（`fileParallelism: false`，约 30–40 分钟，建议后台跑、期间不并行跑其他测试）。

## 5. 明确未完成（不要冒充完成）

| #       | 残余                                        | 说明                                                                                                                                                                                                                                   |
| ------- | ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R8-1    | `ProviderInstanceRegistry.test.ts` 仍被排除 | Claude reset-credits 需调用合规守卫明文禁止的 Anthropic 私有 OAuth usage/reset 端点，上游有意未接线（本轮曾完整接线并通过两个兑换用例，被 `test:scripts` 合规用例拦截后回滚）；另有 one-probe fallback 在 macOS 上作用域漂移的既有失败 |
| R1      | 非 Mac 后端仅接口                           | bwrap/landlock/Windows Job 未接线（范围决定：只做 Mac）                                                                                                                                                                                |
| R2      | 非真 PTY                                    | PersistentPtyPool 仍为 spawn+pipe，resize 仅改环境变量，落盘回放已关                                                                                                                                                                   |
| R3 残余 | 无资源阈值维度                              | 任务总 deadline 已实现；无 CPU/内存/磁盘阈值                                                                                                                                                                                           |
| R4      | 15 分钟规则仅限个人 AGY interval 型任务     | 全局最小间隔 60s 不变                                                                                                                                                                                                                  |
| R5      | 沙箱出口代理无域名级策略                    | 插件有 `network:outbound` 时仍放行任意端点                                                                                                                                                                                             |
| R6 残余 | Embedding 需外部端点配置                    | 未配置时降级纯 FTS（诚实降级）                                                                                                                                                                                                         |
| R7 残余 | 无真正断点续跑                              | lease 回收已实现；重启仍将未完成运行标失败，靠手动重跑                                                                                                                                                                                 |
| R9 残余 | McpTimeoutBreaker 无生产调用方              | 状态为进程内内存态，属库级能力                                                                                                                                                                                                         |
| R10     | 同用户可经 `ps eww` 读子进程环境            | daemon/core 令牌走 env 的固有限制，fd 通道未做                                                                                                                                                                                         |
| R11     | 插件 sandbox-exec 为路径级 SBPL             | 非 syscall 级，allow default 基底 + 定向拒绝                                                                                                                                                                                           |
| R12     | daemonUrl 靠推送热更新                      | 接口仍是同步 getter，未换成 RPC 拉取                                                                                                                                                                                                   |
| —       | apps/web（777 文件）未入 CI                 | 已知缺口                                                                                                                                                                                                                               |
| —       | `pnpm i18n:check` 基线红                    | desktop `sv.json` 缺键，与本轮改动无关，待单独清理                                                                                                                                                                                     |

已知偶发（全量负载下）：`selfUpdate` 清理竞态（ENOTEMPTY）、`PeerLinks` 连接竞态、`ProviderSwitch` 完成时序、`serverSettings` symlink 监听重载（全量 10 并发下 120s 超时，单跑 82/82）——定向与干净复跑均绿；**被中断的全量运行会在共享 tmpdir 留下残留 task folder，复跑前先清理** `$TMPDIR/.prismux-worktrees`。并行首跑（subset-parallel1）9214 过 / 30 跳过 / 0 败，串行基线的 WSL 两例未复现。

## 6. 本机环境备忘

- `agy` CLI 已装好：`~/.gemini/bin/agy`（v1.5.30）+ `~/.local/bin/agy` 符号链接（Prismux 服务 PATH 含 `~/.local/bin`、不含 `~/.gemini/bin`，靠符号链接被检测到）。若 Prismux 里仍显示未安装，重启 app 刷新环境缓存，或在供应商设置填自定义路径 `~/.gemini/bin/agy`。
- Playwright 浏览器已装（chromium headless shell 1248，与 playwright-core 1.64.1 匹配），CI 作业已加安装步骤。
- 仓库脱敏（公开 fork）：除本文档曾出现过的本机用户名路径（已改为 `~` 相对写法）外，无真实凭据入库——扫描命中均为测试夹具假值（假 API Key/令牌串、合成密码）；另有两处上游遗留的测试私钥夹具（`apps/server/src/peer/fixtures/localhost-key.pem` 与 `outboundHttp.test.ts` 内联 TEST_KEY），仅供本地回环 TLS 测试、非生产身份，勿用于真实用途。
- 本机 tmpdir 有 `/var → /private/var` 符号链接，路径比较类测试已按 canonical 口径修复；新写路径比较时注意两边同口径。
- 残留孤儿进程：被中途停掉的子集运行可能留下 `acp-mock-agent` 等子进程，接手时先 `ps` 检查清理。

## 7. 建议的下一步（按优先级）

1. **web 子集入 CI + 清 i18n 基线**：先让所有门禁名实相符。
2. **R7 真断点续跑**：daemon/server 重启恢复未完成运行（需先设计恢复语义与幂等）。
3. **R3 资源阈值维度**：CPU/内存/磁盘任务级限制，与总 deadline 并行。
4. **ProviderInstanceRegistry 解冻路径**：需要先有合规决策（私有端点禁令是否豁免）或上游接线，再谈移出排除表；不要绕过守卫。
5. **安全叙事对齐**：文档明确写清沙箱防什么、不防什么（R5/R10/R11），避免过度承诺。
6. 非 Mac 平台：明确标为实验性/未验证，或移出发布矩阵。

## 8. 接手检查清单（5 分钟）

```bash
cd ~/Prismux-dev
git status --short                 # 应干净
git rev-list --left-right --count HEAD...origin/main   # 期望落后 0（领先数以 fetch 后为准）
git fetch origin main              # 确认上游主线无新提交再继续
grep -A3 'EXCLUDES=(' .github/workflows/pr-ci.yml  # 应为 1 行排除项
export PATH="$PWD/node_modules/.bin:$PATH" VP_GIT_HOOKS=0
pnpm test:scripts                  # 83/83
```

与上游对齐口径：上游只有 `main`（当前基线）、`feat/ui-apple-motion-glass`（PR #38 已关闭的陈旧分叉分支）、`fix/google-ultra-compliance`（PR #40 已合并的陈旧分支）；不要把这两条分叉 500+ 提交的旧分支拉入本地主线。
