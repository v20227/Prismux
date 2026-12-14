import type { DesktopPreviewColorScheme } from "@prismux/core-contracts";

/**
 * Generates an unobtrusive User-Origin scrollbar stylesheet for embedded Prismux browser guests.
 *
 * Injected via `webContents.insertCSS(css, { cssOrigin: "user" })` WITHOUT `!important`:
 * - Beats Chromium's default wide light-gray Windows scrollbar (User-Agent Origin).
 * - Yields cleanly to any website's own custom scrollbar styles (Author Origin).
 * - Bypasses strict page CSP (`style-src`) with zero DOM mutation.
 */
export function buildGuestScrollbarCss(
  tabColorScheme: DesktopPreviewColorScheme,
  appColorScheme?: "dark" | "light" | null,
): string {
  const effectiveScheme: "dark" | "light" =
    tabColorScheme === "dark" || tabColorScheme === "light"
      ? tabColorScheme
      : appColorScheme === "light"
        ? "light"
        : "dark";

  // Neutral translucent palette works gracefully across both dark and light third-party pages
  // without forcing `color-scheme` on pages that haven't opted into dark form controls.
  const thumbIdle =
    effectiveScheme === "dark" ? "rgba(160, 168, 184, 0.28)" : "rgba(15, 23, 42, 0.22)";
  const thumbHover =
    effectiveScheme === "dark" ? "rgba(196, 204, 220, 0.46)" : "rgba(15, 23, 42, 0.38)";
  const thumbActive =
    effectiveScheme === "dark" ? "rgba(220, 228, 244, 0.62)" : "rgba(15, 23, 42, 0.54)";

  return `
::-webkit-scrollbar {
  width: 8px;
  height: 8px;
  background: transparent;
}
::-webkit-scrollbar-button {
  display: none;
  width: 0;
  height: 0;
}
::-webkit-scrollbar-track,
::-webkit-scrollbar-track-piece,
::-webkit-scrollbar-corner {
  background: transparent;
  border: none;
}
::-webkit-scrollbar-thumb {
  border-radius: 999px;
  border: 2px solid transparent;
  background-clip: content-box;
  background-color: ${thumbIdle};
  min-height: 28px;
  min-width: 28px;
}
::-webkit-scrollbar-thumb:hover {
  background-color: ${thumbHover};
}
::-webkit-scrollbar-thumb:active {
  background-color: ${thumbActive};
}
`.trim();
}
