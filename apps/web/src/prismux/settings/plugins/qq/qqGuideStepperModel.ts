export type QqGuideStep = 1 | 2 | 3 | 4;
export type QqExpandableStep = 1 | 2 | 3;
export type QqManualStepOverride = QqExpandableStep | "collapsed" | null;

export interface QqVirtualScreenBounds {
  readonly fullWidth: number;
  readonly fullHeight: number;
  readonly cropLeft: number;
  readonly cropTop: number;
  readonly width: number;
  readonly height: number;
  readonly trimmed: boolean;
}

export type QqRealtimeStatusKind =
  | "loading"
  | "installing"
  | "starting"
  | "stopping"
  | "waiting_login"
  | "reconnecting"
  | "online"
  | "error"
  | "stopped";

export interface QqRealtimeStatusView {
  readonly kind: QqRealtimeStatusKind;
  readonly tone: "emerald" | "amber" | "destructive" | "muted";
  readonly pulse: boolean;
  readonly badgeLabel: string;
  readonly headline: string;
  readonly description: string;
  readonly step4Done: boolean;
  readonly step4Detail: string;
  readonly shouldShowVirtualScreenTrigger: boolean;
}

/**
 * Determines whether Step 2 (mode selection) should start already confirmed on initial load.
 * Step 1 is non-commercial license confirmation; Step 2 is runtime mode selection.
 * Returning users (already running, dependencies ready, or non-default mode/WSL configured)
 * start with mode confirmed; first-time users who only just accepted the license proceed to Step 2.
 */
export type QqGuideRuntimeMode =
  | "win-local"
  | "win-isolated"
  | "wsl-linux"
  | "linux-native"
  | "external-onebot";

export function computeInitialModeConfirmed(input: {
  readonly licenseAccepted: boolean;
  readonly isInstanceRunning: boolean;
  readonly allActiveDepsReady?: boolean | undefined;
  readonly activeMode?: QqGuideRuntimeMode | undefined;
  readonly wslDistro?: string | undefined;
}): boolean {
  if (input.activeMode === "external-onebot") return true;
  if (input.isInstanceRunning) return true;
  if (!input.licenseAccepted) return false;
  if (input.allActiveDepsReady === true) return true;
  if (input.activeMode && input.activeMode !== "win-local") return true;
  if (typeof input.wslDistro === "string" && input.wslDistro.trim().length > 0) return true;
  return false;
}

/**
 * Ordered 4-step onboarding state machine:
 * 1. Confirm PolyForm non-commercial license (persisted until explicitly revoked; bypassed in external-onebot mode)
 * 2. Select runtime mode (4-in-1)
 * 3. Prepare mode-specific dependencies (immediately ready in external-onebot mode)
 * 4. Start instance & scan QR / Connect external OneBot
 */
export function computeActiveGuideStep(input: {
  readonly licenseAccepted: boolean;
  readonly modeConfirmed: boolean;
  readonly allActiveDepsReady: boolean;
  readonly activeMode?: QqGuideRuntimeMode | undefined;
}): QqGuideStep {
  if (input.activeMode === "external-onebot") {
    return input.modeConfirmed ? 4 : 2;
  }
  if (!input.licenseAccepted) return 1;
  if (!input.modeConfirmed) return 2;
  if (!input.allActiveDepsReady) return 3;
  return 4;
}

export function resolveStepDrawerTarget(input: {
  readonly currentGuideStep: QqGuideStep;
  readonly manualOverride: QqManualStepOverride;
}): QqExpandableStep | null {
  if (input.manualOverride === "collapsed") return null;
  if (input.manualOverride === 1 || input.manualOverride === 2 || input.manualOverride === 3) {
    return input.manualOverride;
  }
  return input.currentGuideStep === 4 ? null : input.currentGuideStep;
}

/**
 * Prevents already-confirmed / ready setup drawers (Step 2 / Step 3) from flashing open
 * during the async gap between fast `/status` hydration and slower `/env-detect` completion.
 */
export function isGuideStateHydratedForAutoOpen(input: {
  readonly statusLoaded: boolean;
  readonly licenseAccepted: boolean;
  readonly envReportSettled: boolean;
  readonly isInstanceRunningOrOnline: boolean;
}): boolean {
  if (!input.statusLoaded) return false;
  if (!input.licenseAccepted) return true;
  if (input.isInstanceRunningOrOnline) return true;
  return input.envReportSettled;
}

export function computeNextManualOverrideOnCardClick(input: {
  readonly clickedStep: QqGuideStep;
  readonly currentlyOpenStep: QqExpandableStep | null;
}): QqManualStepOverride {
  if (input.clickedStep === 4) {
    return "collapsed";
  }
  if (input.currentlyOpenStep === input.clickedStep) {
    return "collapsed";
  }
  return input.clickedStep;
}

export function getDefaultCardOriginPercent(step: QqExpandableStep): string {
  if (step === 1) return "12.5%";
  if (step === 2) return "37.5%";
  return "62.5%";
}

/**
 * Single source of truth for QQBOT live status across Hero badge, Step 4 card,
 * and the top-left Status / QR Virtual Screen card.
 */
export function deriveQqRealtimeStatus(input: {
  readonly loaded: boolean;
  readonly phase: string;
  readonly wsConnected: boolean;
  readonly botUin: string | null;
  readonly wsUrl: string | null;
  readonly isInstalling: boolean;
  readonly installPercent?: number | undefined;
  readonly qrPhase?: string | null | undefined;
  readonly hasQrImage: boolean;
  readonly lastError?: string | null | undefined;
  readonly activeMode: QqGuideRuntimeMode;
  readonly currentGuideStep: QqGuideStep;
}): QqRealtimeStatusView {
  if (!input.loaded) {
    return {
      kind: "loading",
      tone: "muted",
      pulse: true,
      badgeLabel: "同步状态中…",
      headline: "正在读取 QQBOT 实时状态…",
      description: "正在连接 Prismux Daemon 并检测本地 QQ / WSL2 运行态。",
      step4Done: false,
      step4Detail: "同步状态中…",
      shouldShowVirtualScreenTrigger: false,
    };
  }

  if (input.isInstalling || input.phase === "installing") {
    const pct =
      typeof input.installPercent === "number" && Number.isFinite(input.installPercent)
        ? Math.max(0, Math.min(100, Math.round(input.installPercent)))
        : null;
    return {
      kind: "installing",
      tone: "amber",
      pulse: true,
      badgeLabel: pct !== null ? `部署运行时 ${pct}%` : "部署运行时…",
      headline: "正在补齐运行环境与组件…",
      description: "后台部署进行中，切换页面不会中断，完成后将自动刷新就绪状态。",
      step4Done: false,
      step4Detail: "等待依赖部署",
      shouldShowVirtualScreenTrigger: false,
    };
  }

  if (input.phase === "stopping") {
    return {
      kind: "stopping",
      tone: "amber",
      pulse: true,
      badgeLabel: "停止实例中…",
      headline: "正在停止 QQBOT 实例并回收子进程…",
      description: "正在优雅断开 OneBot v11 连接并释放虚拟屏与穿透代理端口，请稍候。",
      step4Done: false,
      step4Detail: "停止中…",
      shouldShowVirtualScreenTrigger: false,
    };
  }

  if (input.wsConnected) {
    return {
      kind: "online",
      tone: "emerald",
      pulse: true,
      badgeLabel: input.botUin ? `在线 · ${input.botUin}` : "在线运行中",
      headline: input.botUin ? `机器人 QQ ${input.botUin} 在线` : "机器人实例在线运行中",
      description:
        "OneBot v11 实时链路正常（内置心跳保活与断线自动重连），可在右侧配置主秘书路由或发起本地环回自测。",
      step4Done: true,
      step4Detail: input.botUin ? `已在线 · ${input.botUin}` : "已在线",
      shouldShowVirtualScreenTrigger: false,
    };
  }

  if (input.activeMode === "external-onebot" && !input.wsConnected) {
    return {
      kind: "stopped",
      tone: "muted",
      pulse: false,
      badgeLabel: "等待外部 OneBot 连接",
      headline: "外部 OneBot v11 模式就绪（全平台通用）",
      description:
        "请在右侧填写外部 NapCatQQ（Docker / 本机）或 Lagrange.Core 的 OneBot v11 WebSocket 地址与 Token，点击保存后自动建立连接。",
      step4Done: false,
      step4Detail: "等待外部连接",
      shouldShowVirtualScreenTrigger: false,
    };
  }

  if (input.phase === "ready" && !input.wsConnected) {
    return {
      kind: "reconnecting",
      tone: "amber",
      pulse: true,
      badgeLabel: input.botUin ? `重连中 · ${input.botUin}` : "OneBot 重连中",
      headline: input.botUin
        ? `机器人 QQ ${input.botUin} 已就绪（OneBot 重连中）`
        : "NeroNet 已就绪（OneBot 重连中）",
      description:
        "NeroNet 进程在线，但 OneBot v11 WebSocket 通道暂未连上；可点击「立即重连 OneBot」或等待 3 秒自动恢复。",
      step4Done: false,
      step4Detail: "OneBot 重连中",
      shouldShowVirtualScreenTrigger: false,
    };
  }

  if (input.phase === "waiting_login" || (input.hasQrImage && input.qrPhase !== "online")) {
    return {
      kind: "waiting_login",
      tone: "amber",
      pulse: true,
      badgeLabel: "等待扫码登录",
      headline: input.hasQrImage
        ? "虚拟屏二维码已就绪，请点击下方按钮扫码"
        : "正在拉起登录窗口并同步二维码…",
      description:
        input.activeMode === "wsl-linux"
          ? "点击下方按钮即可弹出放大化交互式 WSL 虚拟屏，扫码并勾选「自动登录」后弹窗会自动关闭。"
          : input.activeMode === "linux-native"
            ? "点击下方按钮即可弹出放大化交互式 Linux Xvfb 虚拟屏，扫码并勾选「自动登录」后弹窗会自动关闭。"
            : "点击下方按钮可放大查看登录二维码，扫码上线后将自动关闭并接通 OneBot v11。",
      step4Done: false,
      step4Detail: "等待扫码登录",
      shouldShowVirtualScreenTrigger: true,
    };
  }

  if (input.phase === "starting") {
    return {
      kind: "starting",
      tone: "amber",
      pulse: true,
      badgeLabel: "启动实例中…",
      headline: "正在启动 QQBOT 实例与虚拟屏…",
      description:
        input.activeMode === "wsl-linux"
          ? "正在 WSL2 内拉起 Xvfb 虚拟屏、Linux QQ 与 NeroNet，稍候下方将自动弹出虚拟屏扫码入口。"
          : input.activeMode === "linux-native"
            ? "正在本机 Linux 拉起 Xvfb 虚拟屏、Linux QQ 与 NeroNet，稍候下方将自动弹出虚拟屏扫码入口。"
            : "正在拉起 NeroNet 运行时并探测本地 QQ 窗口，请稍候…",
      step4Done: false,
      step4Detail: "启动中…",
      shouldShowVirtualScreenTrigger: input.hasQrImage,
    };
  }

  if (input.phase === "error") {
    return {
      kind: "error",
      tone: "destructive",
      pulse: false,
      badgeLabel: "运行异常",
      headline: "实例启动或连接异常",
      description: input.lastError?.trim() || "请检查下方运行日志或刷新环境探测后重试。",
      step4Done: false,
      step4Detail: "运行异常",
      shouldShowVirtualScreenTrigger: input.hasQrImage,
    };
  }

  return {
    kind: "stopped",
    tone: "muted",
    pulse: false,
    badgeLabel: "已停止",
    headline:
      input.currentGuideStep === 4
        ? "环境已就绪，点击右上角「启动实例」开始扫码"
        : `请先完成上方第 ${input.currentGuideStep} 步引导配置`,
    description:
      input.activeMode === "win-local"
        ? "本机 QQ 模式：启动后自动挂载本机机器人 QQ 并建立 OneBot v11 实时通道。"
        : input.activeMode === "win-isolated"
          ? "独立隔离模式：启动后以沙箱目录拉起独立 QQ 并在下方弹出二维码预览按钮，登录后自动隐藏。"
          : input.activeMode === "linux-native"
            ? "Linux 原生托管模式：启动后在本机拉起 Xvfb 虚拟屏、Linux QQ 与 NeroNet，并在下方提供交互式虚拟屏扫码。"
            : "WSL2 模式：启动后自动拉起 Xvfb 虚拟屏与 Linux QQ，需要扫码时会在下方自动弹出虚拟屏扫码按钮。",
    step4Done: false,
    step4Detail: input.currentGuideStep === 4 ? "可立即启动" : "等待前序完成",
    shouldShowVirtualScreenTrigger: false,
  };
}

export function mapVirtualScreenClickToX11(input: {
  readonly clientX: number;
  readonly clientY: number;
  readonly rectLeft: number;
  readonly rectTop: number;
  readonly rectWidth: number;
  readonly rectHeight: number;
  readonly bounds?: QqVirtualScreenBounds | null;
}): {
  readonly x: number;
  readonly y: number;
  readonly pctX: number;
  readonly pctY: number;
} | null {
  if (
    !Number.isFinite(input.rectWidth) ||
    !Number.isFinite(input.rectHeight) ||
    input.rectWidth <= 0 ||
    input.rectHeight <= 0
  ) {
    return null;
  }
  const relX = Math.max(0, Math.min(1, (input.clientX - input.rectLeft) / input.rectWidth));
  const relY = Math.max(0, Math.min(1, (input.clientY - input.rectTop) / input.rectHeight));

  const fullW = input.bounds && input.bounds.fullWidth > 0 ? input.bounds.fullWidth : 1280;
  const fullH = input.bounds && input.bounds.fullHeight > 0 ? input.bounds.fullHeight : 800;
  const cropLeft = input.bounds ? input.bounds.cropLeft : 0;
  const cropTop = input.bounds ? input.bounds.cropTop : 0;
  const viewW = input.bounds && input.bounds.width > 0 ? input.bounds.width : fullW;
  const viewH = input.bounds && input.bounds.height > 0 ? input.bounds.height : fullH;

  const x = Math.max(0, Math.min(fullW - 1, Math.round(cropLeft + relX * viewW)));
  const y = Math.max(0, Math.min(fullH - 1, Math.round(cropTop + relY * viewH)));
  return {
    x,
    y,
    pctX: Number((relX * 100).toFixed(2)),
    pctY: Number((relY * 100).toFixed(2)),
  };
}
