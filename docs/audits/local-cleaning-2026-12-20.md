# 本地差异清洗清单（2026-12-20）

基线：上游 `origin/main` = `761644068`（v1.0.4）；本地分支 `local/dev-accumulated` 领先 109、落后 0。
范围：`git diff origin/main..HEAD` 共 274 个文件（+73648 / -58597），新增 72、修改 202、删除 0。

## 分类结论

| 类             | 数量 | 内容                                                                                                                                                                                                                                                                                            | 处置                                                                                                                             |
| -------------- | ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| A 新增测试文件 | 55   | 大测试文件拆分（`*.part2..7.test.ts`、`ClaudeAdapterV2.wake-*.test.ts`）与共享 testkit                                                                                                                                                                                                          | 保留：支撑文件级并行与分片，成套拆分已做计数核对                                                                                 |
| B 新增生产文件 | 13   | 纯函数抽取（`OrchestratorThreadState/Commands/ProjectionQueries`、`ClaudeUsage`、`ClaudeResumeCompaction`、`ProjectionReducers`、`AcpUsage`、`AcpToolProjection`、`OvernightMailParsing`、`ProviderAdapterShared`）与新增模块（`embeddingProvider`、`headlessSummarizer`、`SubagentSpawnGate`） | 保留：全部有引用（rg 核验无孤儿文件）                                                                                            |
| C 新增文档/CI  | 4    | `HANDOVER.md`、两份审计文档、`.github/triage/PLAYBOOK.md`                                                                                                                                                                                                                                       | 保留                                                                                                                             |
| D 修改生产文件 | 75   | PDF 审计修复（memory SQLite/CollectorAndGuard/EffectOutbox/PTY 池/HookBus/插件 worker+sandbox-exec+egress/WorktreeSandbox 等）、v1.0.4 回归修复、Mac 构建修复、抽取后的原文件瘦身                                                                                                               | 保留：逐文件属有意改动，抽查小 diff 全为真实修复（如路径规范化、`Effect.undefined`、诊断注释、预算 JSON 更新、fixture 可执行位） |
| E 修改测试文件 | 126  | 拆分后的原文件 + Mac 平台门禁（sqlite vmStep 探测跳过、bash ≥4 门禁、darwin 大小写不敏感跳过、win32 专属跳过、checkpoint 版本门禁）                                                                                                                                                             | 保留：门禁是 Mac 实测结论，还原上游会让本机测试变红                                                                              |
| F CI           | 1    | `.github/workflows/pr-ci.yml`（Mac 三分片、排除项）                                                                                                                                                                                                                                             | 保留                                                                                                                             |

## 格式漂移（不可“清洗”）

5 个测试文件的差异绝大部分是空白/换行（`git diff -w` 后仅剩 9–62 行语义差异）：
`ProjectionStore.test.ts`、`Orchestrator.control-reads.test.ts`、`packages/shared/src/shell.test.ts`、
`packages/shared/src/nodeSqliteClient.test.ts`、`apps/desktop/src/app/DesktopLinuxUrlHandler.test.ts`。

实测：把上游版本写回并跑本仓库 `vp fmt`，单文件即产生 57+/62- 的改写——本机工具链格式与上游已漂移，
而 CI 有 `vp fmt --check` 门禁（`pr-ci.yml`）。还原上游格式会被门禁直接判红，故保留本地格式。
`git diff -w` 里的语义残差全部是 E 类 Mac 门禁，已核对无遗漏。

## 残留检查（均无）

- 删除文件：0；备份文件（`*.orig/*.rej/*.bak`）：无。
- 新增生产文件无引用：无（13 个全部至少被引用 1 次）。
- 新增行调试残留：无（仅 1 处 `CLAUDE_CODE_ENABLE_TODO_TOOLS` 环境变量名为误报）。

## 结论

274 个差异文件全部为有意工作（拆分、审计修复、Mac 适配、工具链格式），没有可安全还原上游的残留。
本次清洗不改任何生产代码，只固化本清单。下一次合上游时，冲突热点预计在：拆分原文件、D 类修复文件、
5 个格式漂移测试文件；按本清单分类处理即可，不要逐文件重新论证。
