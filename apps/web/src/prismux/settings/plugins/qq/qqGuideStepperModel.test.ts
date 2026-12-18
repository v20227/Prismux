import { describe, expect, it } from "vite-plus/test";
import {
  computeActiveGuideStep,
  computeInitialModeConfirmed,
  computeNextManualOverrideOnCardClick,
  deriveQqRealtimeStatus,
  getDefaultCardOriginPercent,
  isGuideStateHydratedForAutoOpen,
  mapVirtualScreenClickToX11,
  resolveStepDrawerTarget,
} from "./qqGuideStepperModel";

describe("qqGuideStepperModel", () => {
  it("guides first-time users progressively from Step 1 (License) -> Step 2 (Mode) -> Step 3 (Deps) -> Step 4 (Collapsed)", () => {
    // First-time user who has not accepted license or configured mode
    expect(computeInitialModeConfirmed({ licenseAccepted: false, isInstanceRunning: false })).toBe(
      false,
    );
    // User who just accepted license on default mode still proceeds to Step 2 (Mode selection)
    expect(
      computeInitialModeConfirmed({
        licenseAccepted: true,
        isInstanceRunning: false,
        allActiveDepsReady: false,
        activeMode: "win-local",
      }),
    ).toBe(false);
    // Returning user with saved WSL mode or running instance starts with mode already confirmed
    expect(
      computeInitialModeConfirmed({
        licenseAccepted: true,
        isInstanceRunning: false,
        activeMode: "wsl-linux",
        wslDistro: "Ubuntu-24.04",
      }),
    ).toBe(true);
    expect(computeInitialModeConfirmed({ licenseAccepted: true, isInstanceRunning: true })).toBe(
      true,
    );

    // Step 1 active before license acceptance (persisted until explicitly revoked)
    const step1 = computeActiveGuideStep({
      licenseAccepted: false,
      modeConfirmed: false,
      allActiveDepsReady: false,
    });
    expect(step1).toBe(1);
    expect(resolveStepDrawerTarget({ currentGuideStep: step1, manualOverride: null })).toBe(1);

    // After accepting non-commercial license -> advances to Step 2 (Mode selection)
    const step2 = computeActiveGuideStep({
      licenseAccepted: true,
      modeConfirmed: false,
      allActiveDepsReady: false,
    });
    expect(step2).toBe(2);
    expect(resolveStepDrawerTarget({ currentGuideStep: step2, manualOverride: null })).toBe(2);

    // After confirming mode -> advances to Step 3 (Dependencies)
    const step3 = computeActiveGuideStep({
      licenseAccepted: true,
      modeConfirmed: true,
      allActiveDepsReady: false,
    });
    expect(step3).toBe(3);
    expect(resolveStepDrawerTarget({ currentGuideStep: step3, manualOverride: null })).toBe(3);

    // Once dependencies are ready -> advances to Step 4 and collapses all setup cards
    const step4 = computeActiveGuideStep({
      licenseAccepted: true,
      modeConfirmed: true,
      allActiveDepsReady: true,
    });
    expect(step4).toBe(4);
    expect(resolveStepDrawerTarget({ currentGuideStep: step4, manualOverride: null })).toBeNull();

    // Revoking license returns immediately to Step 1
    expect(
      computeActiveGuideStep({
        licenseAccepted: false,
        modeConfirmed: true,
        allActiveDepsReady: true,
      }),
    ).toBe(1);

    // Cross-platform external-onebot bypasses NeroNet license & local dependency steps
    expect(
      computeInitialModeConfirmed({
        licenseAccepted: false,
        isInstanceRunning: false,
        activeMode: "external-onebot",
      }),
    ).toBe(true);
    expect(
      computeActiveGuideStep({
        licenseAccepted: false,
        modeConfirmed: true,
        allActiveDepsReady: false,
        activeMode: "external-onebot",
      }),
    ).toBe(4);
    const extStatus = deriveQqRealtimeStatus({
      loaded: true,
      phase: "stopped",
      wsConnected: false,
      botUin: null,
      wsUrl: "ws://127.0.0.1:3001",
      isInstalling: false,
      hasQrImage: false,
      activeMode: "external-onebot",
      currentGuideStep: 4,
    });
    expect(extStatus.badgeLabel).toContain("等待外部 OneBot");

    // Stage 2 linux-native mode follows managed onboarding & triggers Linux Xvfb virtual screen
    expect(
      computeInitialModeConfirmed({
        licenseAccepted: true,
        isInstanceRunning: false,
        activeMode: "linux-native",
      }),
    ).toBe(true);
    const linuxWaiting = deriveQqRealtimeStatus({
      loaded: true,
      phase: "waiting_login",
      wsConnected: false,
      botUin: null,
      wsUrl: "ws://127.0.0.1:3021",
      isInstalling: false,
      qrPhase: "qr_ready",
      hasQrImage: true,
      activeMode: "linux-native",
      currentGuideStep: 4,
    });
    expect(linuxWaiting.shouldShowVirtualScreenTrigger).toBe(true);
    expect(linuxWaiting.description).toContain("Linux Xvfb");
  });

  it("allows toggling any Step 1-3 card open/closed on demand and collapses all when clicking Step 4", () => {
    expect(computeNextManualOverrideOnCardClick({ clickedStep: 1, currentlyOpenStep: null })).toBe(
      1,
    );
    expect(resolveStepDrawerTarget({ currentGuideStep: 4, manualOverride: 1 })).toBe(1);

    expect(computeNextManualOverrideOnCardClick({ clickedStep: 1, currentlyOpenStep: 1 })).toBe(
      "collapsed",
    );
    expect(
      resolveStepDrawerTarget({ currentGuideStep: 2, manualOverride: "collapsed" }),
    ).toBeNull();

    expect(computeNextManualOverrideOnCardClick({ clickedStep: 3, currentlyOpenStep: 1 })).toBe(3);

    expect(computeNextManualOverrideOnCardClick({ clickedStep: 4, currentlyOpenStep: 2 })).toBe(
      "collapsed",
    );

    expect(getDefaultCardOriginPercent(1)).toBe("12.5%");
    expect(getDefaultCardOriginPercent(2)).toBe("37.5%");
    expect(getDefaultCardOriginPercent(3)).toBe("62.5%");
  });

  it("defers auto-opening Step 2/3 until env-detect settles so confirmed drawers never flash open and shut", () => {
    // Before status loads: never auto-open
    expect(
      isGuideStateHydratedForAutoOpen({
        statusLoaded: false,
        licenseAccepted: false,
        envReportSettled: false,
        isInstanceRunningOrOnline: false,
      }),
    ).toBe(false);

    // Brand-new user (license not yet accepted): Step 1 can open immediately from status alone
    expect(
      isGuideStateHydratedForAutoOpen({
        statusLoaded: true,
        licenseAccepted: false,
        envReportSettled: false,
        isInstanceRunningOrOnline: false,
      }),
    ).toBe(true);

    // Returning user, license accepted, instance stopped, env-detect still pending: hold drawer closed!
    expect(
      isGuideStateHydratedForAutoOpen({
        statusLoaded: true,
        licenseAccepted: true,
        envReportSettled: false,
        isInstanceRunningOrOnline: false,
      }),
    ).toBe(false);

    // Once env-detect settles: safe to evaluate Step 2/3/4 cleanly
    expect(
      isGuideStateHydratedForAutoOpen({
        statusLoaded: true,
        licenseAccepted: true,
        envReportSettled: true,
        isInstanceRunningOrOnline: false,
      }),
    ).toBe(true);

    // Returning user with active/online instance: already hydrated immediately (Step 4 -> stays collapsed)
    expect(
      isGuideStateHydratedForAutoOpen({
        statusLoaded: true,
        licenseAccepted: true,
        envReportSettled: false,
        isInstanceRunningOrOnline: true,
      }),
    ).toBe(true);
  });

  it("derives accurate SSOT realtime status across loading, waiting_login (triggers QR button), reconnecting, online, error & stopped", () => {
    const loading = deriveQqRealtimeStatus({
      loaded: false,
      phase: "stopped",
      wsConnected: false,
      botUin: null,
      wsUrl: null,
      isInstalling: false,
      hasQrImage: false,
      activeMode: "wsl-linux",
      currentGuideStep: 1,
    });
    expect(loading.kind).toBe("loading");
    expect(loading.step4Done).toBe(false);
    expect(loading.shouldShowVirtualScreenTrigger).toBe(false);

    const waitingLogin = deriveQqRealtimeStatus({
      loaded: true,
      phase: "waiting_login",
      wsConnected: false,
      botUin: null,
      wsUrl: "ws://127.0.0.1:3021",
      isInstalling: false,
      qrPhase: "qr_ready",
      hasQrImage: true,
      activeMode: "wsl-linux",
      currentGuideStep: 4,
    });
    expect(waitingLogin.kind).toBe("waiting_login");
    expect(waitingLogin.step4Done).toBe(false);
    expect(waitingLogin.step4Detail).toBe("等待扫码登录");
    expect(waitingLogin.shouldShowVirtualScreenTrigger).toBe(true);

    const reconnecting = deriveQqRealtimeStatus({
      loaded: true,
      phase: "ready",
      wsConnected: false,
      botUin: "3922300018",
      wsUrl: "ws://127.0.0.1:3021",
      isInstalling: false,
      qrPhase: "online",
      hasQrImage: false,
      activeMode: "wsl-linux",
      currentGuideStep: 4,
    });
    expect(reconnecting.kind).toBe("reconnecting");
    expect(reconnecting.step4Done).toBe(false);
    expect(reconnecting.step4Detail).toBe("OneBot 重连中");
    expect(reconnecting.shouldShowVirtualScreenTrigger).toBe(false);

    const online = deriveQqRealtimeStatus({
      loaded: true,
      phase: "ready",
      wsConnected: true,
      botUin: "3922300018",
      wsUrl: "ws://127.0.0.1:3021",
      isInstalling: false,
      qrPhase: "online",
      hasQrImage: false,
      activeMode: "wsl-linux",
      currentGuideStep: 4,
    });
    expect(online.kind).toBe("online");
    expect(online.step4Done).toBe(true);
    expect(online.step4Detail).toBe("已在线 · 3922300018");
    expect(online.shouldShowVirtualScreenTrigger).toBe(false);

    const stopping = deriveQqRealtimeStatus({
      loaded: true,
      phase: "stopping",
      wsConnected: true,
      botUin: "3922300018",
      wsUrl: "ws://127.0.0.1:3021",
      isInstalling: false,
      qrPhase: "idle",
      hasQrImage: false,
      activeMode: "wsl-linux",
      currentGuideStep: 4,
    });
    expect(stopping.kind).toBe("stopping");
    expect(stopping.step4Done).toBe(false);
    expect(stopping.step4Detail).toBe("停止中…");
    expect(stopping.shouldShowVirtualScreenTrigger).toBe(false);

    const externalWsOnline = deriveQqRealtimeStatus({
      loaded: true,
      phase: "stopped",
      wsConnected: true,
      botUin: null,
      wsUrl: "ws://127.0.0.1:3001",
      isInstalling: false,
      qrPhase: "idle",
      hasQrImage: false,
      activeMode: "win-local",
      currentGuideStep: 4,
    });
    expect(externalWsOnline.kind).toBe("online");
    expect(externalWsOnline.step4Done).toBe(true);
  });

  it("maps clicks on cropped virtual screen images back to exact X11 Xvfb coordinates", () => {
    const mapped = mapVirtualScreenClickToX11({
      clientX: 284,
      clientY: 354,
      rectLeft: 100,
      rectTop: 100,
      rectWidth: 368,
      rectHeight: 508,
      bounds: {
        fullWidth: 1280,
        fullHeight: 800,
        cropLeft: 456,
        cropTop: 146,
        width: 368,
        height: 508,
        trimmed: true,
      },
    });
    expect(mapped).toEqual({
      x: 640,
      y: 400,
      pctX: 50,
      pctY: 50,
    });

    const clamped = mapVirtualScreenClickToX11({
      clientX: -50,
      clientY: 9999,
      rectLeft: 0,
      rectTop: 0,
      rectWidth: 200,
      rectHeight: 200,
      bounds: null,
    });
    expect(clamped).toEqual({ x: 0, y: 799, pctX: 0, pctY: 100 });

    expect(
      mapVirtualScreenClickToX11({
        clientX: 10,
        clientY: 10,
        rectLeft: 0,
        rectTop: 0,
        rectWidth: 0,
        rectHeight: 100,
      }),
    ).toBeNull();
  });
});
