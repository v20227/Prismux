import type { DeviceSummary } from "@prismux/core-contracts";
import { GTProvider, initializeGT } from "gt-react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vite-plus/test";

import { AgentControlOverlay } from "~/components/AgentControlOverlay";
import { DeviceControlBanner, resolveDeviceControlOwner } from "./DeviceControlBanner";
import { DeviceControlsRail } from "./DeviceControlsRail";
import { DeviceToolsPanel } from "./DeviceToolsPanel";
import type { DeviceControls } from "./useDeviceControls";

const device: DeviceSummary = {
  hostId: "local",
  id: "emulator-5554",
  name: "prismux_pixel",
  platform: "android",
  version: "Android 15",
  booted: true,
  physical: false,
  isDefault: true,
  supportsRoot: true,
  hasPlayStore: false,
};

describe("DeviceControlBanner & DeviceToolsPanel 3-state rendering", () => {
  beforeAll(async () => {
    await initializeGT({
      defaultLocale: "en",
      locales: ["en", "zh"],
      loadTranslations: async () => ({}),
      cacheExpiryTime: null,
    });
  });

  it("resolves ownership states and renders takeover/handback controls without clutter when unclaimed", () => {
    expect(resolveDeviceControlOwner(undefined, undefined)).toBe("unclaimed");

    const unclaimedHtml = renderToStaticMarkup(
      <GTProvider locale="en" translations={{}}>
        <DeviceControlBanner
          canToggle
          pending={false}
          onTakeOver={() => {}}
          onReturnToAgent={() => {}}
        />
      </GTProvider>,
    );
    expect(unclaimedHtml).toBe("");

    const agentHtml = renderToStaticMarkup(
      <GTProvider locale="en" translations={{}}>
        <DeviceControlBanner
          controlState={{
            hostId: "local",
            deviceId: "emulator-5554",
            owner: "agent",
            controllerAgentName: "codex",
            lastAction: "Clicking login",
            generation: 2,
            updatedAt: "2026-12-18T00:00:00.000Z",
          }}
          canToggle
          pending={false}
          onTakeOver={() => {}}
          onReturnToAgent={() => {}}
        />
      </GTProvider>,
    );
    expect(agentHtml).toContain('data-device-control-banner="agent"');
    expect(agentHtml).toContain('data-device-ego-control-pill="1"');
    expect(agentHtml).toContain("pmx-ego-spinner-svg");
    expect(agentHtml).toContain("pmx-ego-shimmer-text");
    expect(agentHtml).not.toContain("bg-primary/12");
    expect(agentHtml).toContain("codex");
    expect(agentHtml).toContain("Take over");

    const humanHtml = renderToStaticMarkup(
      <GTProvider locale="en" translations={{}}>
        <DeviceControlBanner
          controlState={{
            hostId: "local",
            deviceId: "emulator-5554",
            owner: "human",
            generation: 3,
            updatedAt: "2026-12-18T00:00:00.000Z",
          }}
          canToggle
          pending={false}
          onTakeOver={() => {}}
          onReturnToAgent={() => {}}
        />
      </GTProvider>,
    );
    expect(humanHtml).toContain('data-device-control-banner="human"');
    expect(humanHtml).toContain('data-device-ego-control-pill="1"');
    expect(humanHtml).toContain("Human control");
    expect(humanHtml).toContain("Return to agent");
  });

  it("renders DeviceToolsPanel with 3-state overlay zone and live orientation/location/network echo", () => {
    const controls: DeviceControls = {
      detail: {
        hostId: "local",
        deviceId: "emulator-5554",
        foregroundApp: { id: "com.example.demo" },
        readAt: "2026-12-18T00:00:00.000Z",
        settings: {
          appearance: "dark",
          textSize: "default",
          orientation: "landscape_left",
          locale: "zh-CN",
          activeIme: "com.google.android.inputmethod.latin/com.android.inputmethod.latin.LatinIME",
          rootEnabled: true,
          networkEnabled: true,
          networkDiagnostics: {
            activeNetwork: "wifi",
            wifiEnabled: true,
            httpProxy: "10.0.2.2:7890",
            hostProxyDetected: "10.0.2.2:7890",
            reversePorts: ["tcp:3000 -> tcp:3000"],
          },
          location: { latitude: 35.6762, longitude: 139.6503 },
        },
      },
      pending: false,
      refreshing: false,
      error: null,
      act: vi.fn(() => Promise.resolve(true)),
      refresh: vi.fn(() => Promise.resolve(true)),
      disabled: false,
      foregroundApp: { id: "com.example.demo" },
    };

    const html = renderToStaticMarkup(
      <GTProvider locale="en" translations={{}}>
        <DeviceToolsPanel
          controls={controls}
          hostDiagnostics={undefined}
          device={device}
          access={null}
          axOverlay={false}
          onAxOverlayChange={() => {}}
          onClose={() => {}}
        />
      </GTProvider>,
    );

    expect(html).toContain('data-pmx-glass-zone="overlays"');
    expect(html).toContain("surface-glass");
    expect(html).toContain("Landscape left");
    expect(html).toContain("Tokyo");
    expect(html).toContain("10.0.2.2:7890");
    expect(html).toContain("tcp:3000 -&gt; tcp:3000");
    expect(html).toContain("Root (uid 0)");
    expect(html).toContain("Sync host proxy");
    expect(html).toContain("Refresh device settings");
  });

  it("renders screen-bound AgentControlOverlay with strict lock shield and locks DeviceControlsRail when agent controls device", () => {
    const overlayHtml = renderToStaticMarkup(
      <GTProvider locale="en" translations={{}}>
        <AgentControlOverlay
          owner="agent"
          agentName="antigravity"
          lastAction="点击元素"
          canToggle
          onTakeOver={() => {}}
          onReturnToAgent={() => {}}
          className="inset-0"
        />
      </GTProvider>,
    );
    expect(overlayHtml).toContain('data-agent-control-overlay="agent"');
    expect(overlayHtml).toContain('data-device-ego-control-aura="1"');
    expect(overlayHtml).toContain('data-agent-control-lock-shield="1"');
    expect(overlayHtml).toContain("cursor-not-allowed");
    expect(overlayHtml).toContain("Take over");

    const unclaimedHtml = renderToStaticMarkup(
      <GTProvider locale="en" translations={{}}>
        <AgentControlOverlay
          owner="unclaimed"
          canToggle
          onTakeOver={() => {}}
          onReturnToAgent={() => {}}
        />
      </GTProvider>,
    );
    expect(unclaimedHtml).toBe("");

    const controls: DeviceControls = {
      detail: null,
      pending: false,
      refreshing: false,
      error: null,
      act: vi.fn(() => Promise.resolve(true)),
      refresh: vi.fn(() => Promise.resolve(true)),
      disabled: true,
      foregroundApp: null,
    };
    const lockedRailHtml = renderToStaticMarkup(
      <GTProvider locale="en" translations={{}}>
        <DeviceControlsRail
          platform="android"
          hostKind="local"
          handle={{ pressButton: () => {}, rotate: () => {}, inputConnected: true }}
          view={{
            phone: true,
            streaming: true,
            locked: true,
            phoneUnavailableReason: null,
            showPhone: () => {},
            showFlat: () => {},
            resetView: () => {},
            keyboard: null,
            handle: { pressButton: () => {}, rotate: () => {}, inputConnected: true },
          }}
          controls={controls}
          locked
          screenshotPending={false}
          onScreenshot={() => {}}
          toolsOpen={false}
          onTools={() => {}}
          onFloat={() => {}}
          onClose={() => {}}
          onPowerOff={() => {}}
        />
      </GTProvider>,
    );
    expect(lockedRailHtml).toContain('data-device-rail-locked="1"');
    expect(lockedRailHtml).toContain('aria-disabled="true"');
  });
});
