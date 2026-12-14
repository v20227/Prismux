import {
  OrchestrationV2ProviderGoal,
  type OrchestrationV2ProviderTurn,
} from "@prismux/core-contracts";
import * as Schema from "effect/Schema";

import * as ProviderAdapter from "@prismux/provider-core/server/ProviderAdapter";

// Helpers that are byte-identical across the provider adapters. Adapter-specific
// variants (for example Codex's nativeTurnRef-aware terminal check) stay local.

export const providerGoalsEqual = Schema.toEquivalence(Schema.NullOr(OrchestrationV2ProviderGoal));

export const isProviderAdapterRuntimeRequestResponseError = Schema.is(
  ProviderAdapter.ProviderAdapterRuntimeRequestResponseError,
);

/** Claude-side terminal check; Codex requires a native turn ref and keeps its own. */
export const isTerminalProviderTurn = (turn: OrchestrationV2ProviderTurn): boolean =>
  turn.status === "completed" ||
  turn.status === "interrupted" ||
  turn.status === "failed" ||
  turn.status === "cancelled";
