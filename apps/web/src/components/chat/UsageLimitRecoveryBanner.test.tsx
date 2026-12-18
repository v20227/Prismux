import { RunId } from "@prismux/core-contracts";
import type { TimestampFormat } from "@prismux/core-contracts/settings";
import { describe, expect, it, vi } from "vite-plus/test";

import { usageLimitRecoveryBannerItem } from "./UsageLimitRecoveryBanner";

const stoppedAt = new Date(2026, 9, 20, 12, 0);

function bannerItem(resetAt: Date, timestampFormat: TimestampFormat = "24-hour") {
  return usageLimitRecoveryBannerItem({
    runId: RunId.make("run-1"),
    errorCode: null,
    resetAt: resetAt.toISOString(),
    stoppedAt: stoppedAt.toISOString(),
    settled: false,
    requestPending: false,
    recovery: null,
    timestampFormat,
    onChange: async () => {},
  });
}

describe("usageLimitRecoveryBannerItem", () => {
  it.each(["12-hour", "24-hour"] as const)(
    "formats a same-day reset with the %s setting",
    (timestampFormat) => {
      using _now = vi.spyOn(Date, "now").mockReturnValue(stoppedAt.getTime());
      const resetAt = new Date(2026, 9, 20, 17, 30);
      const expectedTime = new Intl.DateTimeFormat(undefined, {
        hour: "numeric",
        minute: "2-digit",
        hour12: timestampFormat === "12-hour",
      }).format(resetAt);
      const description = bannerItem(resetAt, timestampFormat).description;
      expect(description).toBe(`Resets ${expectedTime}`);
      if (timestampFormat === "12-hour") {
        expect(description).toContain("5:30");
        expect(description).not.toContain("17:30");
      } else {
        expect(description).toBe("Resets 17:30");
      }
    },
  );

  it("names the day when the reset is tomorrow", () => {
    using _now = vi.spyOn(Date, "now").mockReturnValue(stoppedAt.getTime());
    expect(bannerItem(new Date(2026, 9, 21, 17, 30)).description).toBe("Resets tomorrow at 17:30");
  });

  it("uses past-tense copy after the reset time has passed", () => {
    const resetAt = new Date(2026, 9, 20, 15, 0);
    {
      using _before = vi
        .spyOn(Date, "now")
        .mockReturnValue(new Date(2026, 9, 20, 14, 57).getTime());
      expect(bannerItem(resetAt).description).toBe("Resets 15:00");
    }
    {
      using _after = vi.spyOn(Date, "now").mockReturnValue(new Date(2026, 9, 20, 15, 14).getTime());
      expect(bannerItem(resetAt).description).toBe("Reset 15:00");
    }
  });

  it("shows Resumes copy before reset when auto-resume is scheduled, then falls back to Reset", () => {
    const resetAt = new Date(2026, 9, 20, 15, 0);
    const runId = RunId.make("run-1");
    const makeScheduled = () =>
      usageLimitRecoveryBannerItem({
        runId,
        errorCode: null,
        resetAt: resetAt.toISOString(),
        stoppedAt: stoppedAt.toISOString(),
        settled: false,
        requestPending: false,
        recovery: {
          runId,
          resetAt: resetAt.toISOString(),
          autoResume: true,
        },
        timestampFormat: "24-hour",
        onChange: async () => {},
      });
    {
      using _beforeReset = vi
        .spyOn(Date, "now")
        .mockReturnValue(new Date(2026, 9, 20, 14, 45).getTime());
      expect(makeScheduled().description).toBe("Resumes 15:00");
    }
    {
      using _afterReset = vi
        .spyOn(Date, "now")
        .mockReturnValue(new Date(2026, 9, 20, 15, 5).getTime());
      expect(makeScheduled().description).toBe("Reset 15:00");
    }
  });
});
