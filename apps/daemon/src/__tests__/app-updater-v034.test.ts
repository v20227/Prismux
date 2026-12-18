import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import * as http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  AppUpdater,
  MAX_UPDATER_PROGRESS_LOGS,
  decodeProcessOutputSafely,
  parseGitHubExpandedAssetsHtml,
  parseGitHubReleasesAtomXml,
  parseGitHubWebReleasesFallback,
  parseGitHubWebReleasesHtml,
  parseHumanReadableByteSize,
  type AppUpdaterSseEventPayload,
} from "../updater/AppUpdater.js";

function sha256Hex(buf: Buffer | string): string {
  return createHash("sha256").update(buf).digest("hex");
}

function startMockServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
): Promise<{ server: http.Server; baseUrl: string }> {
  return new Promise((resolvePromise, rejectPromise) => {
    const server = http.createServer(handler);
    server.once("error", rejectPromise);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        rejectPromise(new Error("Mock server failed to bind."));
        return;
      }
      resolvePromise({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function closeMockServer(server: http.Server): Promise<void> {
  return new Promise((resolvePromise) => {
    server.close(() => resolvePromise());
  });
}

test("decodeProcessOutputSafely decodes UTF-8, falls back to GB18030 for Chinese Windows console bytes, and strips ANSI/control chars", () => {
  // 1. Valid UTF-8 with BOM + ANSI escape codes
  const utf8Buf = Buffer.concat([
    Buffer.from([0xef, 0xbb, 0xbf]),
    Buffer.from(
      "\u001b[32m解压完成：C:\\用户\\测试\\Prismux-Setup.exe\u001b[0m\r\nOK\u0000\u0007",
      "utf8",
    ),
  ]);
  assert.equal(
    decodeProcessOutputSafely(utf8Buf),
    "解压完成：C:\\用户\\测试\\Prismux-Setup.exe\nOK",
  );

  // 2. Raw GBK / GB18030 bytes for "错误：文件被占用" (invalid UTF-8 -> must fall back to gb18030!)
  // "错误" = B4 ED CE F3, "：" = A3 BA, "文件被占用" = CE C4 BC FE B1 BB D5 BC D3 C3
  const gbkBytes = Buffer.from([
    0xb4, 0xed, 0xce, 0xf3, 0xa3, 0xba, 0xce, 0xc4, 0xbc, 0xfe, 0xb1, 0xbb, 0xd5, 0xbc, 0xd3, 0xc3,
  ]);
  assert.equal(decodeProcessOutputSafely(gbkBytes), "错误：文件被占用");

  // 3. Null/undefined returns empty string
  assert.equal(decodeProcessOutputSafely(null), "");
  assert.equal(decodeProcessOutputSafely(undefined), "");
});

test("parseGitHubWebReleasesFallback parses HTML + expanded_assets and falls back cleanly to Atom XML", () => {
  assert.equal(parseHumanReadableByteSize("218 MB"), Math.round(218 * 1024 * 1024));
  assert.equal(parseHumanReadableByteSize("72.5 KB"), Math.round(72.5 * 1024));
  assert.equal(parseHumanReadableByteSize("512 Bytes"), 512);

  const releasesHtml = `
    <section aria-labelledby="release-v0.3.4-rc.1">
      <a href="/Fish-under-sea/Prismux/releases/tag/v0.3.4-rc.1">Prismux v0.3.4-RC.1</a>
      <span class="Label Label--warning">Pre-release</span>
      <relative-time datetime="2026-12-04T10:30:00Z">Dec 4, 2026</relative-time>
      <div class="markdown-body">
        <h2>升级亮点</h2>
        <div><p>修复分卷路径与安装器占用问题</p></div>
      </div>
      <include-fragment src="/Fish-under-sea/Prismux/releases/expanded_assets/v0.3.4-rc.1"></include-fragment>
    </section>
  `;

  const expandedAssetsHtml = `
    <ul>
      <li class="Box-row">
        <a href="/Fish-under-sea/Prismux/releases/download/v0.3.4-rc.1/Prismux-Setup-0.3.4-rc.1.exe">
          <span>Prismux-Setup-0.3.4-rc.1.exe</span>
        </a>
        <span class="color-fg-muted">210.5 MB</span>
      </li>
      <li class="Box-row">
        <a href="/Fish-under-sea/Prismux/releases/download/v0.3.4-rc.1/Prismux-0.3.4-rc.1-SHA256SUMS.txt">
          <span>Prismux-0.3.4-rc.1-SHA256SUMS.txt</span>
        </a>
        <span class="color-fg-muted">128 Bytes</span>
      </li>
    </ul>
  `;

  const parsedHtmlOnly = parseGitHubWebReleasesHtml(
    releasesHtml,
    "https://github.com",
    "Fish-under-sea",
    "Prismux",
  );
  assert.equal(parsedHtmlOnly.length, 1);
  assert.equal(parsedHtmlOnly[0]!.tag_name, "v0.3.4-rc.1");
  assert.equal(parsedHtmlOnly[0]!.name, "Prismux v0.3.4-RC.1");
  assert.equal(parsedHtmlOnly[0]!.prerelease, true);
  assert.equal(parsedHtmlOnly[0]!.published_at, "2026-12-04T10:30:00.000Z");
  assert.match(parsedHtmlOnly[0]!.body ?? "", /修复分卷路径与安装器占用问题/);

  const parsedAssets = parseGitHubExpandedAssetsHtml(
    expandedAssetsHtml,
    "https://github.com",
    "Fish-under-sea",
    "Prismux",
  );
  assert.equal(parsedAssets.length, 2);
  assert.equal(parsedAssets[0]!.name, "Prismux-Setup-0.3.4-rc.1.exe");
  assert.equal(parsedAssets[0]!.size, Math.round(210.5 * 1024 * 1024));
  assert.equal(parsedAssets[1]!.size, 128);

  const combinedFromHtml = parseGitHubWebReleasesFallback({
    releasesHtml,
    expandedAssetsByTag: { "v0.3.4-rc.1": expandedAssetsHtml },
    webBase: "https://github.com",
    owner: "Fish-under-sea",
    repo: "Prismux",
  });
  assert.equal(combinedFromHtml.length, 1);
  assert.equal(combinedFromHtml[0]!.assets.length, 2);
  assert.equal(
    combinedFromHtml[0]!.assets[0]!.browser_download_url,
    "https://github.com/Fish-under-sea/Prismux/releases/download/v0.3.4-rc.1/Prismux-Setup-0.3.4-rc.1.exe",
  );

  // Atom XML fallback when HTML is unavailable
  const atomXml = `<?xml version="1.0" encoding="UTF-8"?>
    <feed xmlns="http://www.w3.org/2005/Atom">
      <entry>
        <id>tag:github.com,2008:Repository/12345/v0.3.4-rc.1</id>
        <updated>2026-12-04T11:00:00Z</updated>
        <link rel="alternate" type="text/html" href="https://github.com/Fish-under-sea/Prismux/releases/tag/v0.3.4-rc.1"/>
        <title>Prismux v0.3.4-RC.1</title>
        <content type="html">&lt;p&gt;Atom 回退发行说明&lt;/p&gt;</content>
      </entry>
    </feed>
  `;
  const parsedAtom = parseGitHubReleasesAtomXml(
    atomXml,
    "https://github.com",
    "Fish-under-sea",
    "Prismux",
  );
  assert.equal(parsedAtom.length, 1);
  assert.equal(parsedAtom[0]!.tag_name, "v0.3.4-rc.1");
  assert.match(parsedAtom[0]!.body ?? "", /Atom 回退发行说明/);

  const combinedFromAtom = parseGitHubWebReleasesFallback({
    releasesHtml: null,
    atomXml,
    expandedAssetsByTag: new Map([["v0.3.4-rc.1", expandedAssetsHtml]]),
    webBase: "https://github.com",
    owner: "Fish-under-sea",
    repo: "Prismux",
  });
  assert.equal(combinedFromAtom.length, 1);
  assert.equal(combinedFromAtom[0]!.assets.length, 2);
});

test("AppUpdater recovers from GitHub API HTTP 403 via Web HTML -> expanded_assets and HTTP 429 via Atom -> expanded_assets while streaming UTF-8 progress logs", async () => {
  const installerPayload = Buffer.from("MZ-PRISMUX-V034-RC1-PAYLOAD");
  const expectedSha = sha256Hex(installerPayload);
  let blockHtmlPage = false;

  let mockRef!: { server: http.Server; baseUrl: string };
  mockRef = await startMockServer((req, res) => {
    const urlPath = (req.url ?? "/").split("?")[0] ?? "/";
    if (urlPath === "/repos/Fish-under-sea/Prismux/releases") {
      res.statusCode = blockHtmlPage ? 429 : 403;
      res.end("API rate limit exceeded");
      return;
    }
    if (urlPath === "/Fish-under-sea/Prismux/releases") {
      if (blockHtmlPage) {
        res.statusCode = 429;
        res.end("Too many requests");
        return;
      }
      res.statusCode = 200;
      res.setHeader("content-type", "text/html; charset=utf-8");
      res.end(`
        <section>
          <a href="/Fish-under-sea/Prismux/releases/tag/v0.3.4-rc.1">Prismux v0.3.4-RC.1</a>
          <relative-time datetime="2026-12-04T10:30:00Z">Dec 4</relative-time>
          <div class="markdown-body"><p>GitHub HTML 回退发布说明</p></div>
        </section>
      `);
      return;
    }
    if (urlPath === "/Fish-under-sea/Prismux/releases.atom") {
      res.statusCode = 200;
      res.setHeader("content-type", "application/atom+xml; charset=utf-8");
      res.end(`
        <feed>
          <entry>
            <link rel="alternate" href="/Fish-under-sea/Prismux/releases/tag/v0.3.4-rc.1"/>
            <title>Prismux v0.3.4-RC.1</title>
            <updated>2026-12-04T11:00:00Z</updated>
            <content type="html">&lt;p&gt;GitHub Atom 回退发布说明&lt;/p&gt;</content>
          </entry>
        </feed>
      `);
      return;
    }
    if (urlPath === "/Fish-under-sea/Prismux/releases/expanded_assets/v0.3.4-rc.1") {
      res.statusCode = 200;
      res.setHeader("content-type", "text/html; charset=utf-8");
      res.end(`
        <ul>
          <li>
            <a href="/Fish-under-sea/Prismux/releases/download/v0.3.4-rc.1/Prismux-Setup-0.3.4-rc.1.exe">Prismux-Setup-0.3.4-rc.1.exe</a>
            <span>27 Bytes</span>
          </li>
          <li>
            <a href="/Fish-under-sea/Prismux/releases/download/v0.3.4-rc.1/Prismux-0.3.4-rc.1-SHA256SUMS.txt">Prismux-0.3.4-rc.1-SHA256SUMS.txt</a>
            <span>100 Bytes</span>
          </li>
        </ul>
      `);
      return;
    }
    if (
      urlPath ===
      "/Fish-under-sea/Prismux/releases/download/v0.3.4-rc.1/Prismux-0.3.4-rc.1-SHA256SUMS.txt"
    ) {
      res.statusCode = 200;
      res.end(`${expectedSha}  Prismux-Setup-0.3.4-rc.1.exe\n`);
      return;
    }
    if (
      urlPath ===
      "/Fish-under-sea/Prismux/releases/download/v0.3.4-rc.1/Prismux-Setup-0.3.4-rc.1.exe"
    ) {
      res.statusCode = 200;
      res.setHeader("content-length", String(installerPayload.length));
      res.end(installerPayload);
      return;
    }
    res.statusCode = 404;
    res.end();
  });

  const dataDir = mkdtempSync(join(tmpdir(), "prismux-gh-fallback-"));
  try {
    const updater = new AppUpdater({
      platform: "win32",
      arch: "x64",
      currentVersion: "0.3.3-rc.2",
      dataDir,
      initialPolicy: { routePreference: "global", includePrerelease: true },
      githubApiBase: mockRef.baseUrl,
      githubWebBase: mockRef.baseUrl,
      giteeApiBase: mockRef.baseUrl,
      giteeWebBase: mockRef.baseUrl,
      retryDelaysMs: [10],
      allowInsecureLoopbackForTesting: true,
    });

    const sseEvents: AppUpdaterSseEventPayload[] = [];
    const unsub = updater.subscribeEvents((evt) => sseEvents.push(evt));

    // Case 1: API 403 -> HTML + expanded_assets
    const checkHtml = await updater.checkForUpdates({ sourceOverride: "github" });
    assert.equal(checkHtml.hasUpdate, true);
    assert.equal(checkHtml.latestVersion, "0.3.4-rc.1");
    assert.equal(checkHtml.sourceUsed, "github");
    assert.equal(checkHtml.recommendedAsset?.name, "Prismux-Setup-0.3.4-rc.1.exe");
    assert.equal(checkHtml.recommendedAsset?.sha256, expectedSha);
    assert.match(checkHtml.releaseNotes ?? "", /GitHub HTML 回退发布说明/);

    // Case 2: API 429 + HTML 429 -> Atom + expanded_assets
    blockHtmlPage = true;
    const checkAtom = await updater.checkForUpdates({ sourceOverride: "github" });
    assert.equal(checkAtom.hasUpdate, true);
    assert.equal(checkAtom.latestVersion, "0.3.4-rc.1");
    assert.equal(checkAtom.recommendedAsset?.sha256, expectedSha);
    assert.match(checkAtom.releaseNotes ?? "", /GitHub Atom 回退发布说明/);

    // Case 3: Download & verify -> verify UTF-8 structured progress logs ring buffer + SSE payload
    const downloaded = await updater.downloadUpdate({ checkResult: checkAtom });
    unsub();
    assert.equal(downloaded.verified, true);
    assert.equal(downloaded.sha256, expectedSha);

    const status = updater.getStatus();
    assert.ok(Array.isArray(status.logs));
    assert.ok(status.logs.length >= 4 && status.logs.length <= MAX_UPDATER_PROGRESS_LOGS);
    assert.ok(
      status.logs.some((entry) => entry.message.includes("GitHub API 触发匿名限流")),
      "Expected fallback notice in progress logs",
    );
    assert.ok(
      status.logs.some((entry) => entry.stage === "ready" && entry.level === "success"),
      "Expected ready success log entry",
    );
    assert.ok(
      sseEvents.some((evt) => Array.isArray(evt.status.logs) && evt.status.logs.length > 0),
      "Expected SSE snapshots to carry UTF-8 progress logs",
    );
  } finally {
    await closeMockServer(mockRef.server);
    rmSync(dataDir, { recursive: true, force: true });
  }
});
