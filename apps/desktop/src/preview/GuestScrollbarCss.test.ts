import { describe, expect, it } from "vite-plus/test";

import { buildGuestScrollbarCss } from "./GuestScrollbarCss.ts";

describe("buildGuestScrollbarCss", () => {
  it("renders a slim translucent scrollbar without !important so site custom scrollbars win", () => {
    const css = buildGuestScrollbarCss("dark", "dark");
    expect(css).toContain("::-webkit-scrollbar");
    expect(css).toContain("width: 8px;");
    expect(css).toContain("::-webkit-scrollbar-button");
    expect(css).toContain("display: none;");
    expect(css).toContain("border-radius: 999px;");
    expect(css).not.toContain("!important");
    expect(css).not.toContain("color-scheme:");
  });

  it("adapts thumb contrast between dark and light effective schemes", () => {
    const darkCss = buildGuestScrollbarCss("system", "dark");
    const lightCss = buildGuestScrollbarCss("system", "light");
    const forcedLightCss = buildGuestScrollbarCss("light", "dark");
    expect(darkCss).not.toEqual(lightCss);
    expect(forcedLightCss).toEqual(lightCss);
  });
});
