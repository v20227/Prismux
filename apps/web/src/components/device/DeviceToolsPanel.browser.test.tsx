import type { DeviceSummary } from "@prismux/core-contracts";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import { DeviceToolsPanel } from "./DeviceToolsPanel";
import type { DeviceControls } from "./useDeviceControls";

const device: DeviceSummary = {
  hostId: "local",
  id: "emulator",
  name: "Pixel",
  platform: "android",
  version: "Android 15",
  booted: true,
  physical: false,
};

it("keeps a typed URL until opening it succeeds", async () => {
  const run = vi
    .fn<DeviceControls["act"]>()
    .mockResolvedValueOnce(false)
    .mockResolvedValueOnce(true);
  const controls: DeviceControls = {
    detail: null,
    pending: false,
    refreshing: false,
    error: null,
    act: run,
    refresh: vi.fn(() => Promise.resolve(true)),
    disabled: false,
    foregroundApp: null,
  };
  await using screen = await render(
    <DeviceToolsPanel
      controls={controls}
      hostDiagnostics={undefined}
      device={device}
      access={null}
      axOverlay={false}
      onAxOverlayChange={() => {}}
      onClose={() => {}}
    />,
  );
  const url = "myapp://settings";
  const field = screen.getByPlaceholder("https://… or myapp://");
  const open = screen.getByRole("button", { name: "Open" });

  await userEvent.fill(field, url);
  await userEvent.click(open);
  await act(() => run.mock.results[0]?.value);
  await expect.element(field).toHaveValue(url);

  await userEvent.click(open);
  await expect.element(field).toHaveValue("");
});

it("renders 3-state overlay surface, echoes orientation/location/locale/network state, and triggers refresh", async () => {
  const refresh = vi.fn(() => Promise.resolve(true));
  const actSpy = vi.fn<DeviceControls["act"]>(() => Promise.resolve(true));
  const controls: DeviceControls = {
    detail: {
      hostId: "local",
      deviceId: "emulator",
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
          reversePorts: ["tcp:3000 -> tcp:3000"],
        },
        location: { latitude: 35.6762, longitude: 139.6503 },
      },
    },
    pending: false,
    refreshing: false,
    error: null,
    act: actSpy,
    refresh,
    disabled: false,
    foregroundApp: { id: "com.example.demo" },
  };
  await using screen = await render(
    <DeviceToolsPanel
      controls={controls}
      hostDiagnostics={undefined}
      device={device}
      access={null}
      axOverlay={false}
      onAxOverlayChange={() => {}}
      onClose={() => {}}
    />,
  );

  const root = document.querySelector('[data-device-tools-panel="1"]');
  expect(root?.getAttribute("data-pmx-glass-zone")).toBe("overlays");
  expect(root?.className).toContain("surface-glass");

  await expect.element(screen.getByText("Landscape left")).toBeInTheDocument();
  await expect.element(screen.getByText("Tokyo")).toBeInTheDocument();
  await expect.element(screen.getByText("10.0.2.2:7890")).toBeInTheDocument();
  await expect.element(screen.getByText("tcp:3000 -> tcp:3000")).toBeInTheDocument();
  await expect.element(screen.getByText("Root (uid 0)")).toBeInTheDocument();

  await userEvent.click(screen.getByRole("button", { name: "Refresh device settings" }));
  expect(refresh).toHaveBeenCalledTimes(1);
});
