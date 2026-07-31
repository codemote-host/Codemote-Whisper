import {
  EMPTY_CAPTION_STATE,
  normalizeServerMessage
} from "./caption-view.mjs";

const CHUNK_DURATION_MS = 100;
const CONNECT_TIMEOUT_MS = 15000;
const FINALIZE_TIMEOUT_MS = 8000;
const DEFAULT_WEBSOCKET_URL = "ws://127.0.0.1:8000/asr";

function preferredMimeType() {
  const candidates = [
    "audio/webm;codecs=opus",
    "audio/webm"
  ];
  return candidates.find((candidate) => MediaRecorder.isTypeSupported(candidate)) ?? "";
}

export function normalizeWebSocketEndpoint(value) {
  let endpoint = String(value ?? "").trim() || DEFAULT_WEBSOCKET_URL;
  if (!/^[a-z][a-z\d+.-]*:\/\//i.test(endpoint)) {
    endpoint = `ws://${endpoint}`;
  }

  const url = new URL(endpoint);
  if (url.protocol === "http:") {
    url.protocol = "ws:";
  } else if (url.protocol === "https:") {
    url.protocol = "wss:";
  } else if (url.protocol !== "ws:" && url.protocol !== "wss:") {
    throw new Error("服务地址仅支持 ws://、wss://、http:// 或 https://。");
  }
  if (!url.pathname || url.pathname === "/") {
    url.pathname = "/asr";
  }
  url.hash = "";
  return url.toString();
}

function buildWebSocketUrl(settings) {
  const url = new URL(normalizeWebSocketEndpoint(settings.wsUrl));
  url.searchParams.set("language", settings.sourceLanguage || "en");
  url.searchParams.set("target_language", settings.targetLanguage || "zh-CN");
  url.searchParams.set("mode", "full");
  return url.toString();
}

function stopTracks(stream) {
  for (const track of stream?.getTracks?.() ?? []) {
    try {
      track.stop();
    } catch {
      // The track may already have ended.
    }
  }
}

export class CaptureSession {
  constructor({ onState, onLog }) {
    this.onState = onState;
    this.onLog = onLog;
    this.state = { ...EMPTY_CAPTION_STATE };
    this.captureStream = null;
    this.audioStream = null;
    this.recorder = null;
    this.socket = null;
    this.analyserContext = null;
    this.analyserSource = null;
    this.analyser = null;
    this.analyserTimer = null;
    this.generation = 0;
    this.stoppingPromise = null;
  }

  log(level, message, details = "") {
    this.onLog?.(level, message, details);
  }

  publish(patch = {}) {
    this.state = {
      ...this.state,
      ...patch,
      updatedAt: Date.now()
    };
    this.onState?.(this.state);
  }

  async start({ captureStream, settings }) {
    this.generation += 1;
    const generation = this.generation;

    if (this.recorder || this.captureStream || this.socket) {
      await this.stop({ finalize: false });
    }

    this.captureStream = captureStream;
    this.state = {
      ...EMPTY_CAPTION_STATE,
      phase: "starting",
      message: "正在接入系统音频",
      startedAt: Date.now(),
      updatedAt: Date.now()
    };
    this.onState?.(this.state);

    try {
      const audioTrack = captureStream.getAudioTracks()[0];
      if (!audioTrack) {
        throw new Error("屏幕共享没有返回系统音频轨道。");
      }

      this.audioStream = new MediaStream([audioTrack]);
      const captureEnded = () => {
        if (generation === this.generation) {
          void this.stop({ finalize: true });
        }
      };
      audioTrack.addEventListener("ended", captureEnded, { once: true });
      captureStream.getVideoTracks()[0]?.addEventListener("ended", captureEnded, { once: true });

      await this.startLevelMeter(generation);
      await this.openSocket(settings, generation);
      this.startRecorder(generation);
      this.publish({
        phase: "capturing",
        message: "正在监听系统音频"
      });
    } catch (error) {
      this.log("error", "本页系统音频采集启动失败", error);
      this.socket?.close();
      this.socket = null;
      this.recorder = null;
      await this.cleanupMedia();
      this.publish({
        phase: "error",
        message: error instanceof Error ? error.message : String(error),
        audioLevelDb: null
      });
      throw error;
    }
  }

  async startLevelMeter(generation) {
    try {
      this.analyserContext = new AudioContext();
      this.analyserSource = this.analyserContext.createMediaStreamSource(this.audioStream);
      this.analyser = this.analyserContext.createAnalyser();
      this.analyser.fftSize = 512;
      this.analyser.smoothingTimeConstant = 0.75;
      this.analyserSource.connect(this.analyser);
      await this.analyserContext.resume().catch(() => {});

      const samples = new Uint8Array(this.analyser.fftSize);
      this.analyserTimer = setInterval(() => {
        if (generation !== this.generation || !this.analyser) return;
        this.analyser.getByteTimeDomainData(samples);
        let sumSquares = 0;
        for (const sample of samples) {
          const normalized = (sample - 128) / 128;
          sumSquares += normalized * normalized;
        }
        const rms = Math.sqrt(sumSquares / Math.max(samples.length, 1));
        const audioLevelDb = Math.max(-100, 20 * Math.log10(Math.max(rms, 1e-5)));
        this.publish({ audioLevelDb: Math.round(audioLevelDb * 10) / 10 });
      }, 500);
    } catch (error) {
      this.log("warn", "实时音量计初始化失败", error);
    }
  }

  openSocket(settings, generation) {
    return new Promise((resolve, reject) => {
      const url = buildWebSocketUrl(settings);
      this.log("info", "正在连接 WhisperLiveKit WebSocket", { url });
      const candidate = new WebSocket(url);
      this.socket = candidate;
      let settled = false;

      const timeout = setTimeout(() => {
        if (settled) return;
        settled = true;
        candidate.close();
        this.log("error", "WhisperLiveKit WebSocket 连接超时", { url });
        reject(new Error("连接 WhisperLiveKit 超时，请检查服务地址与网络。"));
      }, CONNECT_TIMEOUT_MS);

      candidate.addEventListener("open", () => {
        this.log("info", "WhisperLiveKit WebSocket 已连接", { url });
        this.publish({
          phase: "connected",
          message: "已连接，正在初始化识别"
        });
      });

      candidate.addEventListener("message", (event) => {
        if (generation !== this.generation) return;
        let data;
        try {
          data = JSON.parse(event.data);
        } catch {
          return;
        }

        if (data.type === "config") {
          this.log("info", "收到 WhisperLiveKit 输入配置", {
            useAudioWorklet: Boolean(data.useAudioWorklet),
            vacEnabled: Boolean(data.vacEnabled),
            vadEnabled: Boolean(data.vadEnabled),
            mode: data.mode || "full"
          });
          if (data.useAudioWorklet) {
            const error = new Error("当前后端要求 PCM 输入，扩展需要 MediaRecorder/WebM 模式。");
            if (!settled) {
              settled = true;
              clearTimeout(timeout);
              reject(error);
            }
            return;
          }
          if (!settled) {
            settled = true;
            clearTimeout(timeout);
            resolve();
          }
          return;
        }

        this.state = normalizeServerMessage(data, this.state);
        this.onState?.(this.state);
      });

      candidate.addEventListener("error", () => {
        this.log("error", "WhisperLiveKit WebSocket 连接失败", { url });
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        reject(new Error(`无法连接 ${url}，请检查服务地址、端口和网络。`));
      });

      candidate.addEventListener("close", () => {
        this.log("info", "WhisperLiveKit WebSocket 已关闭");
        clearTimeout(timeout);
        if (generation !== this.generation) return;
        if (this.state.phase !== "finished" && this.state.phase !== "idle") {
          this.publish({
            phase: "disconnected",
            message: "识别连接已断开"
          });
        }
      });
    });
  }

  startRecorder(generation) {
    const mimeType = preferredMimeType();
    this.recorder = mimeType
      ? new MediaRecorder(this.audioStream, { mimeType })
      : new MediaRecorder(this.audioStream);

    this.recorder.addEventListener("dataavailable", (event) => {
      if (
        generation === this.generation &&
        event.data?.size > 0 &&
        this.socket?.readyState === WebSocket.OPEN
      ) {
        this.socket.send(event.data);
      }
    });
    this.recorder.start(CHUNK_DURATION_MS);
    this.log("info", "MediaRecorder 已启动", {
      mimeType: this.recorder.mimeType || mimeType || "browser-default",
      chunkDurationMs: CHUNK_DURATION_MS
    });
  }

  async stop({ finalize = true } = {}) {
    if (this.stoppingPromise) return this.stoppingPromise;
    this.stoppingPromise = this.stopOnce({ finalize });
    try {
      await this.stoppingPromise;
    } finally {
      this.stoppingPromise = null;
    }
  }

  async stopOnce({ finalize = true } = {}) {
    const generation = this.generation;
    this.log("info", "正在停止系统音频采集", { finalize });

    if (this.recorder && this.recorder.state !== "inactive") {
      await new Promise((resolve) => {
        this.recorder.addEventListener("stop", resolve, { once: true });
        this.recorder.stop();
      });
    }
    this.recorder = null;

    if (finalize && this.socket?.readyState === WebSocket.OPEN) {
      await new Promise((resolve) => {
        const timeout = setTimeout(resolve, FINALIZE_TIMEOUT_MS);
        const handler = (event) => {
          try {
            if (JSON.parse(event.data).type === "ready_to_stop") {
              clearTimeout(timeout);
              this.socket?.removeEventListener("message", handler);
              resolve();
            }
          } catch {
            // Ignore non-JSON payloads.
          }
        };
        this.socket?.addEventListener("message", handler);
        this.socket?.send(new Blob([], { type: "audio/webm" }));
        this.publish({
          phase: "finalizing",
          message: "正在整理最后一段字幕"
        });
      });
    }

    if (generation === this.generation) {
      this.socket?.close();
      this.socket = null;
    }
    await this.cleanupMedia();
    this.publish({
      phase: finalize ? "finished" : "idle",
      message: finalize ? "已停止，字幕处理完成" : "等待开始",
      audioLevelDb: null
    });
  }

  async cleanupMedia() {
    if (this.analyserTimer) {
      clearInterval(this.analyserTimer);
      this.analyserTimer = null;
    }
    try {
      this.analyserSource?.disconnect();
    } catch {
      // Already disconnected.
    }
    this.analyserSource = null;
    this.analyser = null;
    if (this.analyserContext && this.analyserContext.state !== "closed") {
      await this.analyserContext.close().catch(() => {});
    }
    this.analyserContext = null;
    stopTracks(this.audioStream);
    stopTracks(this.captureStream);
    this.audioStream = null;
    this.captureStream = null;
  }

  async dispose() {
    await this.stop({ finalize: false }).catch(() => {});
  }
}
