import {
  CaptionRenderer,
  EMPTY_CAPTION_STATE
} from "./caption-view.mjs";
import {
  CaptureSession,
  normalizeWebSocketEndpoint
} from "./capture-session.mjs";

const DEFAULT_SETTINGS = Object.freeze({
  wsUrl: "ws://127.0.0.1:8000/asr",
  sourceLanguage: "en",
  targetLanguage: "zh-CN",
  fontSize: 24,
  pipOpacity: 90,
  showOriginal: true,
  showTranslation: true
});

const extensionMode = Boolean(globalThis.chrome?.runtime?.id);
const previewMode = new URLSearchParams(location.search).has("preview") || !extensionMode;

const elements = {
  servicePill: document.querySelector("#servicePill"),
  servicePillText: document.querySelector("#servicePillText"),
  statusTitle: document.querySelector("#statusTitle"),
  statusDetail: document.querySelector("#statusDetail"),
  meterBar: document.querySelector("#meterBar"),
  meterValue: document.querySelector("#meterValue"),
  startButton: document.querySelector("#startButton"),
  stopButton: document.querySelector("#stopButton"),
  pipButton: document.querySelector("#pipButton"),
  wsUrlInput: document.querySelector("#wsUrlInput"),
  sourceLanguageSelect: document.querySelector("#sourceLanguageSelect"),
  targetLanguageSelect: document.querySelector("#targetLanguageSelect"),
  fontSizeInput: document.querySelector("#fontSizeInput"),
  pipOpacityInput: document.querySelector("#pipOpacityInput"),
  showOriginalInput: document.querySelector("#showOriginalInput"),
  showTranslationInput: document.querySelector("#showTranslationInput"),
  fontSizeValue: document.querySelector("#fontSizeValue"),
  pipOpacityValue: document.querySelector("#pipOpacityValue"),
  liveCaptions: document.querySelector("#liveCaptions"),
  controlCaptions: document.querySelector("#controlCaptions"),
  captionsView: document.querySelector('[data-view="captions"]'),
  historyFollowButton: document.querySelector("#historyFollowButton"),
  elapsedTime: document.querySelector("#elapsedTime"),
  captureHint: document.querySelector("#captureHint"),
  diagnosticLog: document.querySelector("#diagnosticLog"),
  logSummary: document.querySelector("#logSummary"),
  logOutput: document.querySelector("#logOutput"),
  copyLogButton: document.querySelector("#copyLogButton"),
  clearLogButton: document.querySelector("#clearLogButton"),
  logNavButton: document.querySelector("#logNavButton"),
  sourceNode: document.querySelector("#sourceNode"),
  asrNode: document.querySelector("#asrNode"),
  translationNode: document.querySelector("#translationNode"),
  navButtons: [...document.querySelectorAll("[data-panel]")],
  views: [...document.querySelectorAll("[data-view]")]
};

const controlRenderer = new CaptionRenderer(elements.controlCaptions, {
  maximum: 120,
  stableOnly: true,
  requireTranslation: false,
  includeLive: false,
  showPending: true
});
const liveRenderer = new CaptionRenderer(elements.liveCaptions, {
  maximum: 2,
  emptyText: "等待第一段原文…",
  stableOnly: true,
  requireTranslation: false,
  includeLive: false,
  showPending: true
});

let settings = { ...DEFAULT_SETTINGS };
let captionState = { ...EMPTY_CAPTION_STATE };
let pipWindow = null;
let pipRenderer = null;
let elapsedTimer = null;
let diagnosticEntries = [];
let captureSession = null;
let pipAutoFollow = true;
let pipRestoringScroll = false;
let historyRestoringScroll = false;
let historyRenderSignature = "";
let historyUnreadCount = 0;
let historyLastStableCount = 0;
let historyInitialized = false;

function isMacPlatform() {
  const platform =
    navigator.userAgentData?.platform ??
    navigator.platform ??
    "";
  return /mac/i.test(platform);
}

function captureGuidance() {
  return isMacPlatform()
    ? "macOS：网页声音请选择正在播放的 Chrome 标签页并启用音频；桌面应用声音需要 BlackHole 等虚拟音频设备。"
    : "Windows：桌面应用请选择“整个屏幕”，并勾选“同时共享系统音频”。";
}

function desktopCaptureSources() {
  return isMacPlatform()
    ? ["screen", "tab", "audio"]
    : ["screen", "audio"];
}

function websocketHostPermission(websocketUrl) {
  const url = new URL(normalizeWebSocketEndpoint(websocketUrl));
  const protocol = url.protocol === "wss:" ? "https:" : "http:";
  return `${protocol}//${url.hostname}/*`;
}

async function ensureWebSocketPermission(websocketUrl) {
  if (!extensionMode) return;
  const origin = websocketHostPermission(websocketUrl);
  const permissions = { origins: [origin] };
  if (await chrome.permissions.contains(permissions)) return;
  const granted = await chrome.permissions.request(permissions);
  if (!granted) {
    throw new Error(`未获得连接远程服务的权限：${origin}`);
  }
}

function logDetails(details) {
  if (details == null || details === "") return "";
  if (details instanceof Error) {
    return `${details.name}: ${details.message}${details.stack ? `\n${details.stack}` : ""}`;
  }
  if (typeof details === "string") return details;
  try {
    return JSON.stringify(details, null, 2);
  } catch {
    return String(details);
  }
}

function renderLogs() {
  elements.logSummary.textContent = `${diagnosticEntries.length} 条`;
  elements.logOutput.textContent = diagnosticEntries.length
    ? diagnosticEntries.map((entry) => {
        const details = entry.details ? `\n${entry.details}` : "";
        return `[${entry.time}] ${entry.level.toUpperCase()}  ${entry.message}${details}`;
      }).join("\n\n")
    : "尚无运行日志。";
  elements.logOutput.scrollTop = elements.logOutput.scrollHeight;
  elements.logNavButton.classList.toggle(
    "has-alert",
    diagnosticEntries.some((entry) => entry.level === "error")
  );
}

function addLog(level, message, details = "") {
  const entry = {
    time: new Date().toLocaleTimeString("zh-CN", { hour12: false }),
    level,
    message,
    details: logDetails(details)
  };
  diagnosticEntries = [...diagnosticEntries.slice(-199), entry];
  renderLogs();
  if (level === "error") {
    elements.diagnosticLog.open = true;
    setActiveView("logs");
  }
  const consoleMethod = level === "error" ? console.error : level === "warn" ? console.warn : console.log;
  consoleMethod(`[Codemote-Whisper] ${message}`, details || "");
}

function logsAsText() {
  return diagnosticEntries.map((entry) => {
    const details = entry.details ? `\n${entry.details}` : "";
    return `[${entry.time}] ${entry.level.toUpperCase()}  ${entry.message}${details}`;
  }).join("\n\n");
}

function statusClass(phase) {
  if (phase === "error" || phase === "disconnected") return "is-error";
  if (["starting", "connected", "capturing", "finalizing"].includes(phase)) return "is-live";
  return "is-idle";
}

function setActiveView(viewName) {
  const targetExists = elements.views.some((view) => view.dataset.view === viewName);
  const resolvedView = targetExists ? viewName : "live";
  for (const button of elements.navButtons) {
    const active = button.dataset.panel === resolvedView;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-selected", String(active));
  }
  for (const view of elements.views) {
    const active = view.dataset.view === resolvedView;
    view.classList.toggle("is-active", active);
    view.hidden = !active;
  }
  updateHistoryFollowButton();
  localStorage.setItem("wlk-active-panel", resolvedView);
}

function phaseTitle(state) {
  const titles = {
    idle: "准备捕获系统音频",
    starting: "正在接入系统音频",
    connected: "已连接识别服务",
    capturing: "正在实时识别",
    finalizing: "正在整理最后一段字幕",
    finished: "本次识别已完成",
    disconnected: "连接已断开",
    error: "启动失败"
  };
  return titles[state.phase] ?? "Codemote-Whisper";
}

function updateElapsedTime() {
  if (!captionState.startedAt || !["starting", "connected", "capturing", "finalizing"].includes(captionState.phase)) {
    if (captionState.phase === "idle") elements.elapsedTime.textContent = "00:00";
    return;
  }
  const elapsed = Math.max(0, Math.floor((Date.now() - captionState.startedAt) / 1000));
  const minutes = String(Math.floor(elapsed / 60)).padStart(2, "0");
  const seconds = String(elapsed % 60).padStart(2, "0");
  elements.elapsedTime.textContent = `${minutes}:${seconds}`;
}

function updateMeter(levelDb) {
  if (!Number.isFinite(levelDb)) {
    elements.meterBar.style.width = "0%";
    elements.meterValue.textContent = "-- dB";
    return;
  }
  const percentage = Math.max(0, Math.min(100, ((levelDb + 70) / 65) * 100));
  elements.meterBar.style.width = `${percentage}%`;
  elements.meterValue.textContent = `${levelDb.toFixed(1)} dB`;
}

function updatePipToolbar() {
  if (!pipWindow || pipWindow.closed) return;
  const status = pipWindow.document.querySelector("#pipStatus");
  const liveDot = pipWindow.document.querySelector(".pip-live-dot");
  if (status) status.textContent = captionState.message || phaseTitle(captionState);
  if (liveDot) {
    liveDot.style.background = statusClass(captionState.phase) === "is-error"
      ? "#9a9a9f"
      : statusClass(captionState.phase) === "is-live"
        ? "#e0e0e2"
        : "#66666b";
  }
}

function normalizedPipOpacity() {
  return Math.max(45, Math.min(100, Number(settings.pipOpacity) || 90));
}

function applyPipAppearance() {
  if (!pipWindow || pipWindow.closed) return;
  const value = normalizedPipOpacity();
  pipWindow.document.documentElement.style.setProperty(
    "--pip-opacity",
    String(value / 100)
  );
  const input = pipWindow.document.querySelector("#pipToolbarOpacityInput");
  const output = pipWindow.document.querySelector("#pipToolbarOpacityValue");
  if (input) input.value = String(value);
  if (output) output.textContent = `${value}%`;
}

function updatePipFollowState() {
  if (!pipWindow || pipWindow.closed || pipRestoringScroll) return;
  const scroll = pipWindow.document.querySelector(".pip-caption-scroll");
  const followButton = pipWindow.document.querySelector("#pipFollowButton");
  if (!scroll) return;
  const distanceFromBottom =
    scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight;
  pipAutoFollow = distanceFromBottom <= 24;
  if (followButton) followButton.hidden = pipAutoFollow;
}

function scrollPipToLatest() {
  if (!pipWindow || pipWindow.closed) return;
  const scroll = pipWindow.document.querySelector(".pip-caption-scroll");
  const followButton = pipWindow.document.querySelector("#pipFollowButton");
  pipAutoFollow = true;
  if (scroll) scroll.scrollTop = scroll.scrollHeight;
  if (followButton) followButton.hidden = true;
}

function renderPip() {
  if (!pipRenderer || !pipWindow || pipWindow.closed) return;
  const scroll = pipWindow.document.querySelector(".pip-caption-scroll");
  const previousTop = scroll?.scrollTop ?? 0;
  const shouldFollow = pipAutoFollow;
  pipRenderer.render(captionState, settings);
  applyPipAppearance();

  pipRestoringScroll = true;
  pipWindow.requestAnimationFrame(() => {
    if (scroll) {
      scroll.scrollTop = shouldFollow
        ? scroll.scrollHeight
        : Math.min(previousTop, Math.max(0, scroll.scrollHeight - scroll.clientHeight));
    }
    pipRestoringScroll = false;
    const followButton = pipWindow?.document.querySelector("#pipFollowButton");
    if (followButton) followButton.hidden = shouldFollow;
  });
}

function updateHistoryFollowState() {
  if (!elements.controlCaptions || historyRestoringScroll) return;
  const view = elements.controlCaptions;
  const distanceFromBottom =
    view.scrollHeight - view.scrollTop - view.clientHeight;
  if (distanceFromBottom <= 28) historyUnreadCount = 0;
  updateHistoryFollowButton();
}

function scrollHistoryToLatest() {
  if (!elements.controlCaptions) return;
  elements.controlCaptions.scrollTop = elements.controlCaptions.scrollHeight;
  historyUnreadCount = 0;
  updateHistoryFollowButton();
}

function historyDistanceFromBottom() {
  const view = elements.controlCaptions;
  if (!view) return 0;
  return Math.max(0, view.scrollHeight - view.scrollTop - view.clientHeight);
}

function updateHistoryFollowButton() {
  const button = elements.historyFollowButton;
  if (!button) return;
  const captionsActive =
    elements.captionsView?.classList.contains("is-active") &&
    !elements.captionsView.hidden;
  const awayFromLatest = historyDistanceFromBottom() > 28;
  button.hidden =
    !captionsActive ||
    (!awayFromLatest && historyUnreadCount === 0);
  button.textContent = historyUnreadCount > 0
    ? `↓ ${historyUnreadCount} 条新字幕`
    : "↓ 查看最新";
}

function historyScrollAnchor() {
  const view = elements.controlCaptions;
  if (!view) return null;
  const viewTop = view.getBoundingClientRect().top;
  const segments = [...view.querySelectorAll(".caption-segment")];
  const element = segments.find((segment) =>
    segment.getBoundingClientRect().bottom > viewTop + 1
  );
  if (!element) return null;
  return {
    id: element.dataset.captionId || "",
    start: element.dataset.captionStart || "",
    offset: element.getBoundingClientRect().top - viewTop
  };
}

function restoreHistoryScrollAnchor(anchor, fallbackTop) {
  const view = elements.controlCaptions;
  if (!view) return;
  if (!anchor) {
    view.scrollTop = Math.min(
      fallbackTop,
      Math.max(0, view.scrollHeight - view.clientHeight)
    );
    return;
  }

  const segments = [...view.querySelectorAll(".caption-segment")];
  const match = segments.find((segment) =>
    (anchor.id && segment.dataset.captionId === anchor.id) ||
    (anchor.start && segment.dataset.captionStart === anchor.start)
  );
  if (!match) {
    view.scrollTop = Math.min(
      fallbackTop,
      Math.max(0, view.scrollHeight - view.clientHeight)
    );
    return;
  }
  const viewTop = view.getBoundingClientRect().top;
  view.scrollTop += match.getBoundingClientRect().top - viewTop - anchor.offset;
}

function historySignature() {
  const lines = Array.isArray(captionState.stableLines)
    ? captionState.stableLines
    : [];
  return JSON.stringify({
    lines: lines.map((line) => [
      line.id,
      line.text,
      line.translation,
      line.start,
      line.end
    ]),
    fontSize: settings.fontSize,
    showOriginal: settings.showOriginal,
    showTranslation: settings.showTranslation,
    phase: captionState.phase,
    message: captionState.message
  });
}

function renderHistory() {
  const signature = historySignature();
  if (signature === historyRenderSignature) return;
  const view = elements.controlCaptions;
  const previousTop = view?.scrollTop ?? 0;
  const shouldFollow = historyDistanceFromBottom() <= 28;
  const anchor = historyScrollAnchor();
  const stableCount = Array.isArray(captionState.stableLines)
    ? captionState.stableLines.length
    : 0;
  const addedCount = historyInitialized
    ? Math.max(0, stableCount - historyLastStableCount)
    : 0;
  controlRenderer.render(captionState, settings);
  historyRenderSignature = signature;
  historyLastStableCount = stableCount;
  historyInitialized = true;

  historyRestoringScroll = true;
  requestAnimationFrame(() => {
    if (shouldFollow && view) {
      view.scrollTop = view.scrollHeight;
      historyUnreadCount = 0;
    } else {
      restoreHistoryScrollAnchor(anchor, previousTop);
      historyUnreadCount += addedCount;
    }
    historyRestoringScroll = false;
    updateHistoryFollowButton();
  });
}

function renderAll() {
  renderHistory();
  liveRenderer.render(captionState, settings);
  renderPip();
  updatePipToolbar();

  const live = ["starting", "connected", "capturing", "finalizing"].includes(captionState.phase);
  elements.servicePill.className = `service-pill ${statusClass(captionState.phase)}`;
  elements.servicePillText.textContent = live ? "识别中" : captionState.phase === "error" ? "异常" : "等待开始";
  elements.statusTitle.textContent = phaseTitle(captionState);
  elements.statusDetail.textContent = captionState.message || captureGuidance();
  elements.startButton.disabled = live;
  elements.stopButton.disabled = !live;
  elements.sourceNode.classList.toggle("is-active", live);
  elements.asrNode.classList.toggle(
    "is-active",
    ["connected", "capturing", "finalizing"].includes(captionState.phase)
  );
  elements.translationNode.classList.toggle(
    "is-active",
    ["capturing", "finalizing"].includes(captionState.phase)
  );
  updateMeter(captionState.audioLevelDb);
  updateElapsedTime();
}

function acceptCaptionState(nextState) {
  captionState = nextState;
  renderAll();
  if (extensionMode) {
    chrome.storage.session.set({
      captionRuntimeState: captionState
    }).catch((error) => {
      addLog("warn", "无法保存本次字幕状态", error);
    });
  }
}

function syncSettingsControls() {
  elements.wsUrlInput.value = settings.wsUrl;
  elements.sourceLanguageSelect.value = settings.sourceLanguage;
  elements.targetLanguageSelect.value = settings.targetLanguage;
  elements.fontSizeInput.value = String(settings.fontSize);
  elements.fontSizeValue.textContent = `${settings.fontSize}px`;
  elements.pipOpacityInput.value = String(normalizedPipOpacity());
  elements.pipOpacityValue.textContent = `${normalizedPipOpacity()}%`;
  elements.showOriginalInput.checked = settings.showOriginal;
  elements.showTranslationInput.checked = settings.showTranslation;
}

async function saveSettings() {
  if (extensionMode) {
    await chrome.storage.local.set({ captionSettings: settings });
  }
}

function readSettingsControls() {
  settings = {
    wsUrl: elements.wsUrlInput.value.trim() || DEFAULT_SETTINGS.wsUrl,
    sourceLanguage: elements.sourceLanguageSelect.value,
    targetLanguage: elements.targetLanguageSelect.value,
    fontSize: Number(elements.fontSizeInput.value),
    pipOpacity: Number(elements.pipOpacityInput.value),
    showOriginal: elements.showOriginalInput.checked,
    showTranslation: elements.showTranslationInput.checked
  };
  if (!settings.showOriginal && !settings.showTranslation) {
    settings.showTranslation = true;
    elements.showTranslationInput.checked = true;
  }
  void saveSettings();
  renderAll();
}

function chooseDesktopMedia() {
  return new Promise((resolve, reject) => {
    const sources = desktopCaptureSources();
    addLog("info", "打开屏幕共享选择器", {
      sources,
      purpose: isMacPlatform() ? "macOS 标签页音频" : "Windows 系统音频"
    });
    chrome.desktopCapture.chooseDesktopMedia(
      // Windows excludes tab capture to avoid Chromium entering the tab path
      // while a desktop app is selected. macOS cannot expose desktop-app
      // system audio here, so it keeps tab capture available.
      sources,
      async (streamId, options) => {
        const error = chrome.runtime.lastError;
        if (error) {
          addLog("error", "Chrome 屏幕采集选择器返回错误", {
            message: error.message,
            requestedSources: sources
          });
          reject(new Error(error.message));
          return;
        }
        if (!streamId) {
          addLog("warn", "用户取消了屏幕共享");
          resolve(null);
          return;
        }
        addLog("info", "已取得屏幕共享授权", {
          canRequestAudioTrack: Boolean(options?.canRequestAudioTrack)
        });
        if (!options?.canRequestAudioTrack) {
          reject(new Error(
            isMacPlatform()
              ? "共享项没有音频轨道。macOS 请改选正在播放声音的 Chrome 标签页，并启用音频共享。"
              : "共享项没有启用系统音频，请勾选“同时共享系统音频”。"
          ));
          return;
        }

        try {
          // Consume the one-time stream id immediately in the exact extension
          // page that requested it. Passing it to an offscreen renderer makes
          // Chromium abort with "Error starting tab capture" on some builds.
          const stream = await navigator.mediaDevices.getUserMedia({
            audio: {
              mandatory: {
                chromeMediaSource: "desktop",
                chromeMediaSourceId: streamId
              }
            },
            video: {
              mandatory: {
                chromeMediaSource: "desktop",
                chromeMediaSourceId: streamId
              }
            }
          });

          const audioTrack = stream.getAudioTracks()[0];
          const videoTrack = stream.getVideoTracks()[0];
          if (!audioTrack) {
            for (const track of stream.getTracks()) track.stop();
            throw new Error("屏幕共享没有返回系统音频轨道。");
          }
          videoTrack?.applyConstraints?.({ frameRate: { max: 1 } }).catch(() => {});
          addLog("info", "已在控制窗口取得系统音频轨道", {
            audioTracks: stream.getAudioTracks().length,
            videoTracks: stream.getVideoTracks().length,
            audioSettings: {
              sampleRate: audioTrack.getSettings?.().sampleRate ?? null,
              channelCount: audioTrack.getSettings?.().channelCount ?? null
            },
            displaySurface: videoTrack?.getSettings?.().displaySurface ?? null
          });
          resolve(stream);
        } catch (captureError) {
          addLog("error", "控制窗口创建系统音频流失败", captureError);
          reject(captureError);
        }
      }
    );
  });
}

async function startCapture() {
  setActiveView("live");
  elements.logNavButton.classList.remove("has-alert");
  if (previewMode) {
    captionState = demoCaptionState();
    renderAll();
    return;
  }

  elements.startButton.disabled = true;
  captionState = {
    ...captionState,
    phase: "starting",
    message: "正在准备后台音频采集"
  };
  renderAll();

  try {
    const normalizedWsUrl = normalizeWebSocketEndpoint(settings.wsUrl);
    if (normalizedWsUrl !== settings.wsUrl) {
      addLog("info", "已自动规范化 WebSocket 地址", {
        from: settings.wsUrl,
        to: normalizedWsUrl
      });
      settings = { ...settings, wsUrl: normalizedWsUrl };
      syncSettingsControls();
      await saveSettings();
    }
    await ensureWebSocketPermission(settings.wsUrl);
    addLog("info", "开始启动系统音频采集", {
      extensionVersion: chrome.runtime.getManifest().version,
      websocket: settings.wsUrl
    });
    const captureStream = await chooseDesktopMedia();
    if (!captureStream) {
      captionState = {
        ...captionState,
        phase: "idle",
        message: "已取消共享"
      };
      renderAll();
      return;
    }

    await captureSession.start({ captureStream, settings });
    addLog("info", "系统音频采集启动完成");
  } catch (error) {
    addLog("error", "启动系统音频采集失败", error);
    captionState = {
      ...captionState,
      phase: "error",
      message: error instanceof Error ? error.message : String(error)
    };
    renderAll();
  }
}

async function stopCapture() {
  if (previewMode) {
    captionState = {
      ...captionState,
      phase: "finished",
      message: "界面预览已停止",
      audioLevelDb: null
    };
    renderAll();
    return;
  }

  elements.stopButton.disabled = true;
  await captureSession.stop({ finalize: true });
}

function pipButton(document, label, title, handler) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = label;
  button.title = title;
  button.addEventListener("click", handler);
  return button;
}

function pipOpacityControl(document) {
  const control = document.createElement("label");
  control.className = "pip-opacity-control";
  control.title = "调整悬浮窗背景透明度";

  const label = document.createElement("span");
  label.textContent = "透明";
  const input = document.createElement("input");
  input.id = "pipToolbarOpacityInput";
  input.type = "range";
  input.min = "45";
  input.max = "100";
  input.step = "5";
  input.value = String(normalizedPipOpacity());
  const output = document.createElement("output");
  output.id = "pipToolbarOpacityValue";
  output.textContent = `${normalizedPipOpacity()}%`;

  input.addEventListener("input", () => {
    settings = { ...settings, pipOpacity: Number(input.value) };
    syncSettingsControls();
    applyPipAppearance();
    void saveSettings();
  });
  control.append(label, input, output);
  return control;
}

async function openPip() {
  if (pipWindow && !pipWindow.closed) {
    pipWindow.focus();
    return;
  }
  if (!("documentPictureInPicture" in window)) {
    captionState = {
      ...captionState,
      phase: "error",
      message: "当前 Chrome 不支持 Document Picture-in-Picture，请升级到 Chrome 116 或更高版本。"
    };
    renderAll();
    return;
  }

  try {
    pipWindow = await documentPictureInPicture.requestWindow({
      width: 820,
      height: 250
    });
    const pipDocument = pipWindow.document;
    pipDocument.title = "Codemote-Whisper 双语字幕";
    pipDocument.documentElement.style.background = "transparent";
    pipDocument.body.className = "pip-body";

    const stylesheet = pipDocument.createElement("link");
    stylesheet.rel = "stylesheet";
    stylesheet.href = extensionMode
      ? chrome.runtime.getURL("overlay.css")
      : new URL("overlay.css", location.href).href;
    pipDocument.head.append(stylesheet);

    const shell = pipDocument.createElement("main");
    shell.className = "pip-shell";

    const toolbar = pipDocument.createElement("header");
    toolbar.className = "pip-toolbar";
    const dot = pipDocument.createElement("span");
    dot.className = "pip-live-dot";
    const title = pipDocument.createElement("span");
    title.className = "pip-title";
    title.textContent = "Codemote-Whisper";
    const status = pipDocument.createElement("span");
    status.id = "pipStatus";
    status.className = "pip-status";
    const spacer = pipDocument.createElement("span");
    spacer.className = "pip-toolbar-spacer";
    const historyBadge = pipDocument.createElement("span");
    historyBadge.className = "pip-history-badge";
    historyBadge.textContent = "最近 10 段";

    toolbar.append(
      dot,
      title,
      status,
      spacer,
      historyBadge,
      pipOpacityControl(pipDocument),
      pipButton(pipDocument, "原", "显示或隐藏原文", () => {
        settings.showOriginal = !settings.showOriginal;
        syncSettingsControls();
        void saveSettings();
        renderAll();
      }),
      pipButton(pipDocument, "译", "显示或隐藏翻译", () => {
        settings.showTranslation = !settings.showTranslation;
        syncSettingsControls();
        void saveSettings();
        renderAll();
      }),
      pipButton(pipDocument, "A−", "减小字号", () => {
        settings.fontSize = Math.max(18, settings.fontSize - 1);
        syncSettingsControls();
        void saveSettings();
        renderAll();
      }),
      pipButton(pipDocument, "A+", "增大字号", () => {
        settings.fontSize = Math.min(36, settings.fontSize + 1);
        syncSettingsControls();
        void saveSettings();
        renderAll();
      })
    );

    const scroll = pipDocument.createElement("div");
    scroll.className = "pip-caption-scroll";
    const captionRoot = pipDocument.createElement("section");
    captionRoot.className = "caption-surface pip-caption-surface";
    scroll.append(captionRoot);
    const followButton = pipDocument.createElement("button");
    followButton.id = "pipFollowButton";
    followButton.className = "pip-follow-button";
    followButton.type = "button";
    followButton.textContent = "↓ 回到实时";
    followButton.hidden = true;
    followButton.addEventListener("click", scrollPipToLatest);
    scroll.addEventListener("scroll", updatePipFollowState, { passive: true });
    shell.append(toolbar, scroll, followButton);
    pipDocument.body.append(shell);

    pipRenderer = new CaptionRenderer(captionRoot, {
      maximum: 10,
      emptyText: "等待第一段原文…",
      stableOnly: true,
      requireTranslation: false,
      includeLive: false,
      showPending: true
    });
    pipAutoFollow = true;
    pipRestoringScroll = false;
    pipWindow.addEventListener("pagehide", () => {
      pipWindow = null;
      pipRenderer = null;
      pipAutoFollow = true;
      pipRestoringScroll = false;
    }, { once: true });
    renderAll();
  } catch (error) {
    captionState = {
      ...captionState,
      phase: "error",
      message: `无法打开悬浮字幕：${error instanceof Error ? error.message : String(error)}`
    };
    renderAll();
  }
}

function demoCaptionState() {
  const now = Date.now();
  return {
    phase: "capturing",
    message: "界面预览：正在监听系统音频",
    startedAt: now - 84000,
    updatedAt: now,
    audioLevelDb: -27.4,
    lines: [
      {
        id: "demo-1",
        speaker: 1,
        start: "1:21",
        end: "1:25",
        language: "EN",
        text: "Faker is trying to heal Caps to walk up in QE, so Skewman can flash W.",
        translation: "Faker 正在想办法给 Caps 创造进场空间，让 Skewman 可以闪现接 W。"
      },
      {
        id: "demo-2",
        speaker: 1,
        start: "1:26",
        end: "1:31",
        language: "EN",
        text: "But they completely butcher it. He lost the ward and now T1 can punish.",
        translation: "但他们把这波配合彻底打乱了。他丢掉了视野，现在 T1 有机会惩罚这个失误。"
      }
    ],
    stableLines: [
      {
        id: "demo-1",
        speaker: 1,
        start: "1:21",
        end: "1:25",
        language: "EN",
        text: "Faker is trying to heal Caps to walk up in QE, so Skewman can flash W.",
        translation: "Faker 正在想办法给 Caps 创造进场空间，让 Skewman 可以闪现接 W。"
      },
      {
        id: "demo-2",
        speaker: 1,
        start: "1:26",
        end: "1:31",
        language: "EN",
        text: "But they completely butcher it. He lost the ward and now T1 can punish.",
        translation: "但他们把这波配合彻底打乱了。他丢掉了视野，现在 T1 有机会惩罚这个失误。"
      }
    ],
    bufferTranscription: "The wave is pushing in and they have to make a decision right now.",
    bufferTranslation: "兵线正在推进，他们现在必须立刻做出决定。"
  };
}

async function initialize() {
  captureSession = new CaptureSession({
    onState: acceptCaptionState,
    onLog: addLog
  });
  if (extensionMode) {
    const stored = await chrome.storage.local.get("captionSettings");
    settings = { ...DEFAULT_SETTINGS, ...(stored.captionSettings ?? {}) };
    const runtime = await chrome.storage.session.get("captionRuntimeState");
    const previous = runtime.captionRuntimeState;
    captionState = previous
      ? {
          ...previous,
          phase: "idle",
          message: "等待开始",
          audioLevelDb: null,
          startedAt: null
        }
      : { ...EMPTY_CAPTION_STATE };
    addLog("info", "扩展控制窗口初始化完成", {
      extensionVersion: chrome.runtime.getManifest().version
    });
  } else {
    captionState = demoCaptionState();
    elements.startButton.textContent = "刷新演示字幕";
  }

  syncSettingsControls();
  elements.captureHint.textContent = captureGuidance();
  setActiveView(localStorage.getItem("wlk-active-panel") || "live");
  renderAll();
  elapsedTimer = setInterval(updateElapsedTime, 1000);
}

elements.startButton.addEventListener("click", () => void startCapture());
elements.stopButton.addEventListener("click", () => void stopCapture());
elements.pipButton.addEventListener("click", () => void openPip());
elements.controlCaptions?.addEventListener("scroll", updateHistoryFollowState, {
  passive: true
});
elements.historyFollowButton?.addEventListener("click", scrollHistoryToLatest);
for (const button of elements.navButtons) {
  button.addEventListener("click", () => {
    setActiveView(button.dataset.panel);
  });
}
elements.copyLogButton.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(logsAsText());
    const originalLabel = elements.copyLogButton.textContent;
    elements.copyLogButton.textContent = "已复制";
    setTimeout(() => {
      elements.copyLogButton.textContent = originalLabel;
    }, 1200);
  } catch (error) {
    addLog("error", "复制运行日志失败", error);
  }
});
elements.clearLogButton.addEventListener("click", () => {
  diagnosticEntries = [];
  renderLogs();
});
for (const input of [
  elements.wsUrlInput,
  elements.sourceLanguageSelect,
  elements.targetLanguageSelect,
  elements.fontSizeInput,
  elements.pipOpacityInput,
  elements.showOriginalInput,
  elements.showTranslationInput
]) {
  input.addEventListener("change", readSettingsControls);
  if (
    input === elements.fontSizeInput ||
    input === elements.pipOpacityInput
  ) {
    input.addEventListener("input", readSettingsControls);
  }
}

window.addEventListener("pagehide", () => {
  if (elapsedTimer) clearInterval(elapsedTimer);
  void captureSession?.dispose();
});

void initialize();
