# Prismux 只读审计 PDF 逐项对账（2026-12-14）

基线：`Fish-under-sea/Prismux @ ccd31bfe`（v0.5.5-rc.1），审计输入为
`Prismux-深度源码调研报告-2026-12-14.pdf`（本地 `~/Downloads/`，未入库）。
开发范围约定：仅 macOS、仅本地提交、不提 PR、不推送。对账范围为 PDF §6.2
16 项对照表及 §4/§5 点名缺口；"关闭"指本地提交链中已有实现并有实测证据，
"残余"指明确未做、已记录在案的项，不冒充完成。

本地链：`ccd31bf` 之上 27 个提交（`351e4fb` … `097fd7a`），全部仅存在于
本机 `~/Prismux-dev`，fork 远端分支无新增。

## §6.2 十六项对照表

| #   | PDF 宣称 vs 实锤                                                    | 处置                                                                                                                                                                                                                                                   | 证据（本地提交）                                                 |
| --- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------- |
| 1   | 原始宪法只读挂载：fork 已收编、无 vendor                            | 描述性现状确认，非代码缺口，记录不改                                                                                                                                                                                                                   | —                                                                |
| 2   | 93.5 MB TS 属实但多为测试/生成代码                                  | 描述性现状确认，非代码缺口                                                                                                                                                                                                                             | —                                                                |
| 3   | 6+1 代理矩阵、全依赖本地 CLI、零 PTY                                | 部分：PTY 持久化缺口已关；仍为 spawn+pipe 非真 PTY（残余 R2）                                                                                                                                                                                          | `3372ba6`                                                        |
| 4   | 蜂群上限 10 后端零校验                                              | 已关闭：编排层双路径计数闸门+递归深度限制，daemon 配置同步至 server                                                                                                                                                                                    | `69ad67c`、`cc14b8e`                                             |
| 5   | 四层熔断盲区：v5 快路径漏计连败                                     | 已关闭（盲区 1 + 启动孤儿计数）；盲区 2/3 见 R3/R4                                                                                                                                                                                                     | `440599d`、`48548c3`                                             |
| 6   | 定时任务 ≥15 分钟仅限个人 AGY interval                              | 已记录为口径残余（R4）：全局最小间隔仍 60s，与 AGENTS.md 的 AGY 三档边界口径一致，未扩大拦截面                                                                                                                                                         | —                                                                |
| 7   | PersistentPtyPool 非真 PTY、缓冲重启全丢                            | 已关闭主缺口：JSONL 落盘+重启回放+压实；非真 PTY 残余 R2                                                                                                                                                                                               | `3372ba6`                                                        |
| 8   | WorktreeSandbox 规格零消费、代理零实例化                            | 已关闭（macOS）：sandbox-exec 真接线（测试命令+agent CLI 本体）、出口代理生命周期、SBPL realpath 与 localhost 规则修复；非 Mac 后端仅接口（R5）                                                                                                        | `625d9cf`、`611c152`、`d1e2761`                                  |
| 9   | LifecycleHookBus 零注册、emit 恒 allow                              | 已关闭主缺口：注册凭据访问守卫处理器（.env/.npmrc/私钥/_.pem/_.key 拦截）于 daemon 与工厂兜底两处                                                                                                                                                      | `3bcf51b`                                                        |
| 10  | Handoff 纯正则、不建新线程                                          | 已关闭：经桥真实建线程（失败回退占位 ID）、生产注入 LLM 蒸馏器（失败回退正则）                                                                                                                                                                         | `1624901`、`1ab4a3c`                                             |
| 11  | 记忆零内置 Embedding、恒纯 FTS                                      | 已关闭主缺口：内置 OpenAI 兼容 Embedding 生成（vector 生成/校验/降级诚实）；TTL 4 层缓存仍未接线（R6）                                                                                                                                                 | `f4f9c03`                                                        |
| 12  | dispatch 采信自报 probeSnapshot、QQ ownerVerified 回流私密记忆      | 已关闭：入口不再转发自报探针、群聊取消 owner_chief 召回；桥侧再收口见 #13                                                                                                                                                                              | `351e4fb`                                                        |
| 13  | 插件同进程零沙箱、暴露全权 getDaemonToken、queryMemory 未绑定作用域 | 已关闭：撤全权令牌→per-plugin scoped 桥（命名空间白名单、卸载撤销、queryMemory 强制 plugin:<id>）→worker 线程隔离→macOS sandbox-exec 子进程（拒读兄弟插件/daemon 秘密/~/.ssh）→快照热更新→per-plugin egress（无 network:outbound 默认 localhost-only） | `613dfe5`、`d0741ee`、`9e3af27`、`2227671`、`f4474f1`、`f9e7588` |
| 14  | pluginAutoUpgradeEnabled:true 冷启动外联例外                        | 已关闭：协议+Web 默认关                                                                                                                                                                                                                                | `eb78718`                                                        |
| 15  | 崩溃自动恢复/断点续跑：重启标失败、Outbox lease 未实现              | 部分：孤儿运行计入熔断连败已关；真断点续跑与 lease 回收未实现（R7）                                                                                                                                                                                    | `48548c3`                                                        |
| 16  | PR CI 仅覆盖 ≈4.8% 测试文件、server 无 typecheck、无关 test 脚本    | 大部关闭：删除不存在的 protocol test 调用、新增 macOS 构建+守护作业、server effect-tsgo 26 错误清零并入 CI、shared/client-runtime/desktop 三套件在 macOS 全绿入作业；server/web 全量测试套件仍未入 CI（R8）                                            | `a4dddef`、`77ea0e2`、`097fd7a`                                  |

## §4/§5 点名缺口（表外）

| 项                                                                       | 处置                                                                                                                      | 证据                 |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| argv 明文令牌（--auth-token/--prismux-token）                            | 已关闭：令牌改经子进程环境传递，daemon CLI 支持 env fallback 并保留 argv 兼容                                             | `1a65885`            |
| 本地全新 macOS 机器构建/打包阻塞（tar 强推、vec0.dylib SHA、安装器放行） | 已关闭：三处修复；对应上游 PR #42 仍 OPEN 未合并，本地链含同一修复                                                        | `48cee46`            |
| 打包缺件静默成功（daemon/sqlite-vec 缺失仍出残缺包）                     | 已关闭：默认硬失败，env 豁免                                                                                              | `1ef3aba`            |
| 安全绕行提交曾以 PR #43 提出                                             | 已按用户要求撤回关闭并删远端分支，补丁备份于 `~/Downloads/Prismux-security-fix-withdrawn.patch`；内容已在本地链 `351e4fb` | `351e4fb`            |
| CollectorAndGuard 的 McpTimeoutBreaker 无 open/half-open 状态机          | 未做，记录为残余 R9                                                                                                       | —                    |
| 盲区 2：熔断无任务总 deadline/资源阈值、写盘失败静默吞                   | 已关闭主体（总 deadline + 写盘失败暴露）；资源阈值维度见 R3 残余                                                          | 本提交（见 R3 更新） |
| §5.1 ScopedMemoryQueryCache 4 层 TTL 未接线                              | 未做，记录 R6                                                                                                             | —                    |
| §4.4 EffectOutbox lease_expires_at 列未读写、卡死行阻塞同线程            | 未做，记录 R7                                                                                                             | —                    |

## 残余台账（明确未实现，不冒充完成）

- R1（范围决定）：Linux/Windows 后端仅保留接口——bwrap/landlock/Windows Job
  未接线，worker 在非 macOS 回退线程模式。依据用户指令"只做 Mac 的内容"。
- R2：PersistentPtyPool 仍为 spawn+pipe 非真 PTY（resize 仅改环境变量）；
  落盘回放已关，重放终端控制序列保真度受传输层限制。
- R3（更新）：任务级总 deadline 已实现——Stage B 全部轮次与测试运行共享
  `taskDeadlineMs` 总预算（生产由 Routes 以熔断器 taskTimeoutMinutes 注入），
  每轮 agent 超时按剩余预算截断，耗尽即停不再重试；熔断状态写盘失败不再
  静默：计数并经 snapshot.persistError/persistFailureCount 暴露、支持
  onPersistError 回调。残余：无 CPU/内存/磁盘资源阈值维度。
- R4：定时任务全局最小间隔 60s 不变，15 分钟规则仅限个人 AGY interval 型
  （与 AGENTS.md 三档边界口径一致），宣称层面的"≥15 分钟"未全面落地。
- R5：沙箱出口代理仅覆盖测试命令/agent CLI 的 env 与 SBPL 端口注入；
  插件 worker egress 已按权限收紧，但插件出站到任意端点（有 network:outbound
  时）仍放行，无域名级策略。
- R6（更新）：ScopedMemoryQueryCache 已接线进 SqliteMemoryStore.query
  生产路径——仅 transport 校验作用域（显式 trustedCallerScope）入缓存，
  optionScope 编码 namespaces/kinds/limit/mode，命中响应 clone 防污染，
  upsert/upsertBatch/softDelete/compact(有清除时) 全量失效，
  `getQueryCacheStats()` 暴露计数，config.queryCache 可关。残余：Embedding
  仍需外部兼容端点配置，未配置时诚实降级纯 FTS（非内置模型）。
- R7（更新）：Outbox lease_expires_at 已实现回收——claim 写过期时刻、
  执行中心跳续租（60s 租约/20s 心跳）、runOnce 前回收过期行（process-bound
  取消、其余重排队），谓词不再将过期 running 视为阻塞。残余：无真正断点
  续跑——daemon/server 重启仍将未完成运行标失败/Cancelled（孤儿已计入
  熔断，靠手动重跑）；Outbox 为单机设计，lease 回收解决的是卡死行阻塞
  同线程的问题，不提供跨进程接管语义之外的恢复保证。
- R8（更新）：server 套件已实测全量（522 文件/9272 用例，本机 58 分钟）并
  新增独立 macos-server-tests 作业（75 分钟超时）：1 个文件按原因排除
  （ProviderInstanceRegistry 的 Claude reset-credits 需调用合规守卫明文禁止的
  Anthropic 私有 OAuth usage/reset 端点，上游有意未接线，本次接线尝试已回滚，
  另有 one-probe fallback 在 macOS 上作用域漂移），其余 521 文件全绿入门禁；回放夹具簇（Claude/Pi/
  OpenCode2 编排/ThreadFork 等 7 文件）已修复并移出排除表——query.open
  子集匹配、subscribe 次序容忍、请求 ID 前缀双代兼容、夹具 t3-code→
  prismux 更名、冻结指令与 context_injection 期望同步；cli/app 的
  `.t3` home 夹具与 DeviceService 的 agent 默认开启夹具同轮修复移出。残余：1 个
  排除文件待逐个修复后移出排除表；apps/web（777 文件）仍未入 CI；
  oxlint-plugin-prismux 未在本机新作业中运行，以既有 changed-files lint 为准。
- R9（更新）：McpTimeoutBreaker 已补 open/half-open 状态机——连续失败达
  阈值（默认 3）开断，冷却（默认 30s）后半开探针，探针成功关闭、失败
  重开；开断期间立即以 McpCircuitOpenError 拒绝（带 retryAfterMs），
  stats 暴露状态/连败/拒绝计数。残余：状态为进程内内存态（重启重置），
  且当前无生产调用方（此前亦仅测试使用），属库级能力补齐而非热路径接线。
- R10：POSIX 同用户仍可经 `ps eww` 读子进程环境（fd 通道未做）；
  workerData 经 stdin 首行传入已避开 argv，但 daemon/core 令牌走 env 的
  同用户可见性属操作系统固有限制。
- R11：插件 sandbox-exec 为路径级 SBPL（allow default 基底+定向拒绝），
  非 syscall 级；worker 同机同用户，纵深有限。
- R12：daemonUrl 同步 getter 已热更新，但根源性正确做法（插件经 RPC 取
  daemonUrl）未替换接口形态，仍依赖推送时序。

## 验收基线（macOS arm64 本机实测口径）

- daemon：285 项（275 过 / 0 败 / 10 跳，含既有平台耦合跳过）
- cordis-kernel：26/26；memory 相关套件随 daemon 链路覆盖
- shared：1964 过 / 0 败（10 跳，含上述门禁）；client-runtime：2394/2394
- desktop：1073 过 / 0 败（40 跳）；server 类型检查 0 error（519 suggestion
  与 desktop 同口径不阻断）
- `pnpm test:scripts` 82/82；server 子集（1 排除）519 文件通过 + 2 跳过、
  9214 用例全过（subset24，干净环境复跑）；本轮 DMG 由含全部本地提交的链构建
  并实测安装运行：`Prismux-0.5.5-rc.1-mac-arm64.dmg`（218 MB，SHA-256
  `99837184074b85744404cd417cb89751af22b9c488424ae8156b7eb157b1c489`），
  安装后 Electron + server（3773 返回 200）+ daemon + resource-monitor 进程齐全，
  daemon argv 无令牌

已知既有失败（基线同现，不计入本轮回归）：`build-desktop-artifact.test.ts`
3 例 manifest 子进程用例、qq 插件 `plugin-qq-v5-anthropomorphism.test.ts`
1 例时序、server 全量 tsc 内存上限（CI 以 effect-tsgo 替代）。
