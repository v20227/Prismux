import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { pairChiefSessionTurns, sliceAnchoredTurnPairs } from "../chief/historyAnchor.js";

describe("historyAnchor — anchored step-window history slicing", () => {
  it("locks prefix anchor across base+step turns and steps cleanly without off-by-one", () => {
    const mk = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

    // base = 8, step = 4 -> 1..12 keep all (anchor = 1)
    assert.deepEqual(sliceAnchoredTurnPairs(mk(8), 8, 4), mk(8));
    assert.deepEqual(sliceAnchoredTurnPairs(mk(12), 8, 4), mk(12));

    // 13..16 drop first 4 (anchor = 5)
    assert.deepEqual(sliceAnchoredTurnPairs(mk(13), 8, 4), [5, 6, 7, 8, 9, 10, 11, 12, 13]);
    assert.deepEqual(
      sliceAnchoredTurnPairs(mk(16), 8, 4),
      [5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16],
    );

    // 17 drops first 8 (anchor = 9)
    assert.deepEqual(sliceAnchoredTurnPairs(mk(17), 8, 4), [9, 10, 11, 12, 13, 14, 15, 16, 17]);

    // base = 8, step = 8 -> 1..16 keep all, 17 drops first 8
    assert.deepEqual(sliceAnchoredTurnPairs(mk(16), 8, 8).length, 16);
    assert.equal(sliceAnchoredTurnPairs(mk(16), 8, 8)[0], 1);
    assert.equal(sliceAnchoredTurnPairs(mk(17), 8, 8)[0], 9);
    assert.equal(sliceAnchoredTurnPairs(mk(17), 8, 8).length, 9);
  });

  it("pairs user+assistant turns cleanly without orphaning unmatched messages", () => {
    const turns = [
      { role: "system", content: "meta" },
      { role: "user", content: "u1" },
      { role: "assistant", content: "a1" },
      { role: "user", content: "u2-orphan" },
      { role: "user", content: "u3" },
      { role: "assistant", content: "a3" },
    ];
    const pairs = pairChiefSessionTurns(turns);
    assert.equal(pairs.length, 2);
    assert.equal(pairs[0]?.user.content, "u1");
    assert.equal(pairs[0]?.assistant.content, "a1");
    assert.equal(pairs[1]?.user.content, "u3");
    assert.equal(pairs[1]?.assistant.content, "a3");
  });
});
