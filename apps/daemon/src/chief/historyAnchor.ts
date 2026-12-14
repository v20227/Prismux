/**
 * Anchored step-window history slicer for stateless CLI fallbacks.
 *
 * Unlike a rolling `.slice(-N)` window (which drops the oldest turn on every single turn once full
 * and shifts token 0 of the conversation history so prompt KV cache misses 100% of turns), this
 * slicer locks the prefix anchor for `stepTurns` consecutive turns and only advances the anchor in
 * discrete chunks of `stepTurns` once total length exceeds `baseTurns + stepTurns`.
 *
 * Example (`baseTurns = 8, stepTurns = 4`):
 * - len 1..12  -> drop 0 (keep all 1..12, append-only)
 * - len 13..16 -> drop 4 (keep 5..13..16, append-only across 4 turns)
 * - len 17..20 -> drop 8 (keep 9..17..20, append-only across 4 turns)
 */
export function sliceAnchoredTurnPairs<T>(
  items: readonly T[],
  baseTurns = 8,
  stepTurns = 4,
): readonly T[] {
  const safeBase = Math.max(1, Math.floor(baseTurns));
  const safeStep = Math.max(1, Math.floor(stepTurns));
  if (items.length <= safeBase + safeStep) {
    return items;
  }
  const dropChunks = Math.floor((items.length - safeBase - 1) / safeStep);
  return items.slice(dropChunks * safeStep);
}

export interface PairedChiefTurn<T> {
  readonly user: T;
  readonly assistant: T;
}

/**
 * Reconstructs complete user/assistant turn pairs from flat `ChiefSessionTurn` entries so
 * history truncation always steps on complete turn boundaries and never orphans a reply.
 */
export function pairChiefSessionTurns<T extends { readonly role: string }>(
  turns: readonly T[],
): Array<PairedChiefTurn<T>> {
  const pairs: Array<PairedChiefTurn<T>> = [];
  for (let i = 0; i < turns.length; i += 1) {
    const cur = turns[i]!;
    if (cur.role === "user") {
      const next = turns[i + 1];
      if (next && next.role === "assistant") {
        pairs.push({ user: cur, assistant: next });
        i += 1;
      }
    }
  }
  return pairs;
}
