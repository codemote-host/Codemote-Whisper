import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const root = new URL("../", import.meta.url);
const [
  manifest,
  controlScript,
  controlHtml,
  controlCss,
  overlayCss,
  captureSessionScript,
  defaultLauncher,
  sportsLauncher
] = await Promise.all([
  readFile(new URL("manifest.json", root), "utf8").then(JSON.parse),
  readFile(new URL("control.mjs", root), "utf8"),
  readFile(new URL("control.html", root), "utf8"),
  readFile(new URL("control.css", root), "utf8"),
  readFile(new URL("overlay.css", root), "utf8"),
  readFile(new URL("capture-session.mjs", root), "utf8"),
  readFile(new URL("../Start-WhisperLiveKit.ps1", root), "utf8"),
  readFile(new URL("../Start-WhisperLiveKit-Sports.ps1", root), "utf8")
]);

assert.equal(manifest.name, "Codemote-Whisper");
assert.equal(manifest.version, "1.6.8");
assert.match(controlHtml, /<title>Codemote-Whisper<\/title>/);
assert.match(controlHtml, /<h1>Codemote-Whisper<\/h1>/);
assert.match(controlScript, /pipDocument\.title = "Codemote-Whisper 双语字幕"/);
assert.doesNotMatch(JSON.stringify(manifest.permissions), /offscreen/);
assert.deepEqual(
  manifest.optional_host_permissions,
  ["http://*/*", "https://*/*"]
);
assert.match(manifest.content_security_policy.extension_pages, /\bws:\s+wss:/);
assert.deepEqual(
  Object.keys(manifest.action.default_icon).sort(),
  ["16", "32", "48", "128"].sort()
);

assert.match(
  controlScript,
  /isMacPlatform\(\)\s*\?\s*\["screen", "tab", "audio"\]\s*:\s*\["screen", "audio"\]/
);
assert.match(
  controlScript,
  /chrome\.desktopCapture\.chooseDesktopMedia\([\s\S]{0,300}?sources,/
);
assert.match(controlScript, /chrome\.permissions\.request/);

for (const id of [
  "servicePillText",
  "liveCaptions",
  "historyFollowButton",
  "fontSizeValue",
  "pipOpacityInput",
  "pipOpacityValue",
  "diagnosticLog",
  "logSummary",
  "logOutput",
  "copyLogButton",
  "clearLogButton",
  "logNavButton",
  "sourceNode",
  "asrNode",
  "translationNode"
]) {
  assert.match(controlHtml, new RegExp(`id="${id}"`));
  assert.match(controlScript, new RegExp(`#${id}`));
}

for (const [, selector] of controlScript.matchAll(
  /(?<![\w.])document\.querySelector\("(#[^"]+)"\)/g
)) {
  assert.match(
    controlHtml,
    new RegExp(`id="${selector.slice(1)}"`),
    `${selector} should exist in control.html`
  );
}

for (const panel of ["live", "captions", "settings", "logs"]) {
  assert.match(controlHtml, new RegExp(`data-panel="${panel}"`));
  assert.match(controlHtml, new RegExp(`data-view="${panel}"`));
}
assert.match(controlHtml, /class="panel-tabs"/);
assert.match(controlHtml, /aria-label="实时字幕"/);
assert.match(controlHtml, /aria-label="完整字幕"/);
assert.match(controlHtml, /aria-label="设置"/);
assert.match(controlHtml, /aria-label="运行日志"/);
assert.match(controlCss, /\.panel-tab\s*\{[\s\S]*?width:\s*34px/);
assert.match(controlCss, /\.app-frame\s*\{[\s\S]*?border-radius:\s*28px/);
assert.match(controlCss, /\.control-caption-surface\s*\{[\s\S]*?overflow-y:\s*auto/);
assert.match(controlCss, /\.control-caption-surface\s*\{[\s\S]*?scroll-behavior:\s*auto/);
assert.match(controlCss, /\.control-caption-surface\s*\{[\s\S]*?overflow-anchor:\s*none/);
assert.match(controlCss, /--type-micro:\s*11px/);
assert.match(controlCss, /--type-caption:\s*12px/);
assert.match(controlCss, /--type-title:\s*21px/);
assert.match(overlayCss, /font-size:\s*max\(12px,\s*calc\(var\(--caption-font-size\)/);
assert.doesNotMatch(controlScript, /historyAutoFollow/);
assert.match(controlScript, /historyUnreadCount/);
assert.match(controlScript, /historyScrollAnchor/);
assert.match(controlScript, /restoreHistoryScrollAnchor/);
assert.match(
  controlScript,
  /const shouldFollow = historyDistanceFromBottom\(\) <= 28/
);
assert.match(
  controlScript,
  /if \(shouldFollow && view\)\s*\{\s*view\.scrollTop = view\.scrollHeight/
);

assert.match(controlScript, /navigator\.mediaDevices\.getUserMedia/);
assert.match(controlScript, /await captureSession\.start/);
assert.match(controlScript, /function setActiveView/);
assert.match(controlScript, /liveRenderer\.render/);
assert.match(controlScript, /maximum:\s*10/);
assert.match(controlScript, /pipFollowButton/);
assert.match(controlScript, /pipToolbarOpacityInput/);
assert.match(overlayCss, /scrollbar-width:\s*thin/);
assert.match(overlayCss, /nth-last-child\(-n \+ 2\)/);
assert.doesNotMatch(controlHtml, /map-menu|route-map|map-roads/i);
assert.doesNotMatch(controlCss, /map-menu|route-map|map-roads/i);
assert.doesNotMatch(controlScript, /mapRenderer/);
assert.doesNotMatch(
  `${controlCss}\n${overlayCss}`,
  /#(?:a678e8|bd8cff|bc8aef|9260cc|ad7be8|8259be|c796ff)\b/i
);
assert.match(captureSessionScript, /new MediaRecorder/);
assert.match(captureSessionScript, /new WebSocket/);
assert.match(captureSessionScript, /function normalizeWebSocketEndpoint/);
assert.match(
  defaultLauncher,
  /\$serverArgs = @\([\s\S]*?"--host", "0\.0\.0\.0"/
);
assert.match(
  sportsLauncher,
  /\$serverArgs = @\([\s\S]*?"--host", "0\.0\.0\.0"/
);

console.log("extension contract tests passed");
