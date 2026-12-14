# Claude / Codex 适配器共性抽取可行性（2026-12-15）

只读分析，未改代码。对象：`apps/server/src/orchestration-v2/Adapters/` 下两套 V2 适配器。

## 1. 体量与结构（实测）

| 项                       | ClaudeAdapterV2.ts                      | CodexAdapterV2.ts |
| ------------------------ | --------------------------------------- | ----------------- |
| 行数                     | 15,741                                  | 9,737             |
| 顶层声明数               | 339                                     | 150               |
| 同名顶层声明             | 5 个                                    | —                 |
| 6 行归一化 shingle 交集  | 320 条                                  | —                 |
| 含共享 shingle 的函数体  | 18 / 277                                | 约 6 / 123        |
| 归一化后完全相同的函数体 | 12 对（多数为单行 Schema 声明，属误报） | —                 |

同名声明：`getNativeThreadId`、`isTerminalProviderTurn`、`providerGoalsEqual`、
`providerSession`、`isProviderAdapterRuntimeRequestResponseError`。

## 2. 逐个核对结论（含实现差异）

| helper                                         | 是否可原样共用      | 说明                                                                                              |
| ---------------------------------------------- | ------------------- | ------------------------------------------------------------------------------------------------- |
| `providerGoalsEqual`                           | **是**              | 1 行 `Schema.toEquivalence(Schema.NullOr(ProviderGoals))`，两边完全相同                           |
| `isProviderAdapterRuntimeRequestResponseError` | **是**              | 3 行 `Schema.is(...)`，完全相同                                                                   |
| `isTerminalProviderTurn`                       | 可共用（差异 1 行） | Claude 5 行 vs Codex 6 行，仅多一个分支表达差异，需确认 Codex 的额外状态                          |
| `getNativeThreadId`                            | 仅形状相同          | 两边都读 `nativeThreadRef`，但实现细节与 span 命名不同（`Effect.fnUntraced` vs `Effect.fn(...)`） |
| `providerSession`                              | 仅形状相同          | 都是 20 行、签名一致，但内部字段映射按各自协议不同                                                |

## 3. 关键概念分布（说明为何两套难以统一）

| 概念         | Claude 出现次数 | Codex 出现次数 |
| ------------ | --------------- | -------------- |
| `resume`     | 125             | 39             |
| `steer`      | 80              | 6              |
| `usage`      | 80              | 24             |
| `compaction` | 47              | 6              |
| `approval`   | 29              | 53             |
| `interrupt`  | 77              | 97             |

Claude 侧重 SDK 侧的 resume / compaction / usage 流；Codex 侧重 app-server JSON-RPC 的
approval / interrupt 流。两边共享的只有少量投影与等价判断工具。

## 4. 建议（按性价比）

1. **值得做**：把 2 个完全相同的工具（`providerGoalsEqual`、
   `isProviderAdapterRuntimeRequestResponseError`）与 1 个可对齐的
   `isTerminalProviderTurn` 提到
   `apps/server/src/orchestration-v2/Adapters/ProviderAdapterShared.ts`，
   预计净减少 < 20 行 —— 价值在“单一真相源”，不在体积。
2. **不值得做**：把两套适配器的事件映射/会话生命周期统一成一套抽象。
   实测只有 18/277（约 6.5%）的函数体存在共享片段，其余为各自协议特有；
   强行抽象会引入大量条件分支，风险远大于收益（这两套适配器各有 9–15 个
   巨型测试文件覆盖其行为差异）。
3. **更值得投入的方向**：`ClaudeAdapterV2.ts` 自身内部按域拆分（15,741 行内
   已能识别出 resume/compaction、usage、MCP elicitation、subagent 四簇），
   这与本轮 Orchestrator 的拆分方式一致，风险可控且收益确定。

## 5. 与既有拆分工作的关系

Orchestrator 侧已验证“纯函数按域外移”的模式：
`OrchestratorThreadState.ts`（184 行）、`OrchestratorCommands.ts`（236 行）、
`OrchestratorProjectionQueries.ts`（190 行），共 35 个纯函数外移，
`Orchestrator.ts` 17,698 → 17,186 行，orchestration-v2 全目录 3304 过 / 3 跳过 / 0 败。
适配器拆分可复用同一模式，先做纯投影/状态判断，不碰 Effect 生命周期。
