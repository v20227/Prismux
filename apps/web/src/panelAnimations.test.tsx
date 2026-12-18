import { createElement, useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { isSamePanelPresenceValue, usePanelPresence } from "./panelAnimations";

// Lowercase render component so React Compiler intentionally leaves it un-memoized,
// exercising `usePanelPresence` with a fresh inline object reference on every render.
function renderUnmemoizedPresenceHarness({
  open,
  activeSurface,
  surfaces,
  scopeKey,
}: {
  readonly open: boolean;
  readonly activeSurface: { readonly id: string } | null;
  readonly surfaces: ReadonlyArray<{ readonly id: string }>;
  readonly scopeKey: string | null;
}) {
  // Force a second render pass (mirrors any state/store update while the panel is open).
  const [pass, setPass] = useState(0);
  if (pass === 0) {
    setPass(1);
  }
  const presence = usePanelPresence(open, { activeSurface, surfaces }, true, scopeKey, 150);
  return createElement(
    "div",
    {
      "data-present": String(presence.present),
      "data-surface": presence.value?.activeSurface?.id ?? "none",
    },
    presence.value?.surfaces.length ?? 0,
  );
}

describe("isSamePanelPresenceValue", () => {
  it("treats shallow-equal plain objects as identical while detecting real changes", () => {
    const surfaceA = { id: "diff" };
    const surfaceB = { id: "plan" };
    const surfaces = [surfaceA, surfaceB];

    expect(isSamePanelPresenceValue(null, null)).toBe(true);
    expect(isSamePanelPresenceValue(surfaceA, surfaceA)).toBe(true);
    expect(
      isSamePanelPresenceValue(
        { activeSurface: surfaceA, surfaces },
        { activeSurface: surfaceA, surfaces },
      ),
    ).toBe(true);
    expect(
      isSamePanelPresenceValue(
        { activeSurface: surfaceA, surfaces },
        { activeSurface: surfaceB, surfaces },
      ),
    ).toBe(false);
    expect(
      isSamePanelPresenceValue(
        { activeSurface: surfaceA, surfaces },
        { activeSurface: surfaceA, surfaces: [surfaceA, surfaceB] },
      ),
    ).toBe(false);
  });
});

describe("usePanelPresence", () => {
  it("does not trigger React error #301 (Too many re-renders) when given a fresh shallow-equal object each render", () => {
    const surface = { id: "diff" };
    const surfaces = [surface];
    const html = renderToStaticMarkup(
      createElement(renderUnmemoizedPresenceHarness, {
        open: true,
        activeSurface: surface,
        surfaces,
        scopeKey: "env:thread-1",
      }),
    );
    expect(html).toContain('data-present="true"');
    expect(html).toContain('data-surface="diff"');
  });
});
