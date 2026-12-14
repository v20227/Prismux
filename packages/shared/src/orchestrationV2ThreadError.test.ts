import { describe, expect, it } from "vite-plus/test";

import { isStaleIdleStreamSessionError, threadErrorSummary } from "./orchestrationV2ThreadError.ts";

const STALE_STREAM_ERROR =
  "The provider event stream closed unexpectedly. Retry the turn; if it keeps failing, check the provider and server logs.";

describe("orchestrationV2ThreadError", () => {
  it("suppresses stale idle event-stream disconnect errors when latest run completed", () => {
    expect(isStaleIdleStreamSessionError(STALE_STREAM_ERROR)).toBe(true);
    expect(isStaleIdleStreamSessionError("Rate limit exceeded")).toBe(false);
    expect(isStaleIdleStreamSessionError(null)).toBe(false);

    expect(threadErrorSummary(null, STALE_STREAM_ERROR, { latestRunStatus: "completed" })).toEqual({
      usageLimitResetAt: null,
      lastError: null,
      lastErrorClass: null,
      lastErrorCode: null,
    });
  });

  it("preserves event-stream errors when latest run failed or has an active failure", () => {
    expect(
      threadErrorSummary(null, STALE_STREAM_ERROR, { latestRunStatus: "failed" }),
    ).toMatchObject({
      lastError: STALE_STREAM_ERROR,
    });

    expect(
      threadErrorSummary(
        {
          class: "provider_error",
          message: STALE_STREAM_ERROR,
          code: "stream_closed",
          retryable: true,
        },
        STALE_STREAM_ERROR,
        { latestRunStatus: "failed" },
      ),
    ).toMatchObject({
      lastError: STALE_STREAM_ERROR,
      lastErrorClass: "provider_error",
      lastErrorCode: "stream_closed",
    });
  });

  it("preserves non-stream session errors for backwards compatibility", () => {
    expect(
      threadErrorSummary(null, "provider process exited", { latestRunStatus: "idle" }),
    ).toMatchObject({
      lastError: "provider process exited",
    });
  });
});
