import http from "http";
import { EventEmitter } from "events";
import { deflateSync } from "zlib";

const logEmitter = new EventEmitter();
logEmitter.setMaxListeners(50);

let _task: string = "";
let _lastScreenshot: string | null = null;
let _lastUrl: string = "";
let _agentReady: boolean = false;
let _sessionStarted: boolean = false;
let _promptCallback: ((prompt: string, alwaysRemember: string) => void) | null = null;
let _stopCallback: (() => void) | null = null;
let _clearCacheCallback: (() => Promise<void>) | null = null;
let _getNotesCallback: (() => import("./memory.js").Note[]) | null = null;
let _deleteNoteCallback: ((titleOrId: string) => boolean) | null = null;
let _saveNoteCallback: ((originalId: string | null, title: string, content: string) => void) | null = null;
let _getAlwaysRememberCallback: (() => string) | null = null;
let _setAlwaysRememberCallback: ((text: string) => void) | null = null;
let _suppressCapture = false;
let _getTasksCallback: (() => import("./memory.js").ScheduledTask[]) | null = null;
let _deleteTaskCallback: ((id: string) => boolean) | null = null;
let _saveTaskCallback: ((originalId: string | null, title: string, prompt: string, schedule: string) => void) | null = null;
let _toggleTaskCallback: ((id: string, enabled: boolean) => boolean) | null = null;
let _getTimezoneCallback: (() => string) | null = null;
let _setTimezoneCallback: ((tz: string) => void) | null = null;
let _getGoalsCallback: (() => import("./memory.js").Goal[]) | null = null;
let _saveGoalCallback: ((partial: Partial<import("./memory.js").Goal> & { title: string }) => void) | null = null;
let _deleteGoalCallback: ((id: string) => boolean) | null = null;
let _toggleGoalCallback: ((id: string) => boolean) | null = null;
let _completeGoalCallback: ((id: string) => boolean) | null = null;
let _setNoteEmbeddingCallback: ((id: string, embedding: number[]) => boolean) | null = null;
let _getDueGoalsCallback: (() => import("./memory.js").Goal[]) | null = null;
let _checkGoalConditionsCallback: (() => string[]) | null = null;
let _getDownloadsCallback: (() => import("./memory.js").DownloadEntry[]) | null = null;
let _deleteDownloadCallback: ((id: string) => import("./memory.js").DownloadEntry | null) | null = null;
let _listProfilesCallback: (() => import("./memory.js").ProfileMeta[]) | null = null;
let _createProfileCallback: ((name: string, copy: boolean) => string) | null = null;
let _switchProfileCallback: ((id: string) => boolean) | null = null;
let _deleteProfileCallback: ((id: string) => boolean) | null = null;
let _getCurrentProfileCallback: (() => { id: string; name: string }) | null = null;
let _renameProfileCallback: ((id: string, name: string) => boolean) | null = null;

// User intervention state (consumed once by orchestrator)
let _pendingIntervention: { message: string; action: "fixed" | "pause_goal" } | null = null;

// Orchestrator pause state
let _orchestratorPaused = false;

// Orchestrator decision log (last 20)
type OrchestratorDecisionEntry = { task: string; reasoning: string; goalTitle: string; timestamp: string };
const _orchestratorDecisions: OrchestratorDecisionEntry[] = [];

// Orchestrator state
let _orchestratorConnected = false;
let _orchestratorReasoning = "";
let _orchestratorCurrentGoal = "";
let _orchestratorLastHeartbeat = 0;

type InteractEvent =
  | { type: "click"; x: number; y: number; button: "left" | "right" | "middle" }
  | { type: "type"; text: string }
  | { type: "key"; key: string }
  | { type: "scroll"; x: number; y: number; deltaX: number; deltaY: number };

let _interactCallback: ((event: InteractEvent) => void) | null = null;

export function onInteractReceived(cb: (event: InteractEvent) => void) {
  _interactCallback = cb;
}

export function onGetTasksReceived(cb: () => import("./memory.js").ScheduledTask[]): void { _getTasksCallback = cb; }
export function onDeleteTaskReceived(cb: (id: string) => boolean): void { _deleteTaskCallback = cb; }
export function onSaveTaskReceived(cb: (originalId: string | null, title: string, prompt: string, schedule: string) => void): void { _saveTaskCallback = cb; }
export function onToggleTaskReceived(cb: (id: string, enabled: boolean) => boolean): void { _toggleTaskCallback = cb; }
export function onGetTimezoneReceived(cb: () => string): void { _getTimezoneCallback = cb; }
export function onSetTimezoneReceived(cb: (tz: string) => void): void { _setTimezoneCallback = cb; }
export function onGetGoalsReceived(cb: () => import("./memory.js").Goal[]): void { _getGoalsCallback = cb; }
export function onSaveGoalReceived(cb: (partial: Partial<import("./memory.js").Goal> & { title: string }) => void): void { _saveGoalCallback = cb; }
export function onDeleteGoalReceived(cb: (id: string) => boolean): void { _deleteGoalCallback = cb; }
export function onToggleGoalReceived(cb: (id: string) => boolean): void { _toggleGoalCallback = cb; }
export function onCompleteGoalReceived(cb: (id: string) => boolean): void { _completeGoalCallback = cb; }
export function onSetNoteEmbeddingReceived(cb: (id: string, embedding: number[]) => boolean): void { _setNoteEmbeddingCallback = cb; }
export function onGetDueGoalsReceived(cb: () => import("./memory.js").Goal[]): void { _getDueGoalsCallback = cb; }
export function onCheckGoalConditionsReceived(cb: () => string[]): void { _checkGoalConditionsCallback = cb; }
export function onGetDownloadsReceived(cb: () => import("./memory.js").DownloadEntry[]): void { _getDownloadsCallback = cb; }
export function onDeleteDownloadReceived(cb: (id: string) => import("./memory.js").DownloadEntry | null): void { _deleteDownloadCallback = cb; }
export function onListProfilesReceived(cb: () => import("./memory.js").ProfileMeta[]): void { _listProfilesCallback = cb; }
export function onCreateProfileReceived(cb: (name: string, copy: boolean) => string): void { _createProfileCallback = cb; }
export function onSwitchProfileReceived(cb: (id: string) => boolean): void { _switchProfileCallback = cb; }
export function onDeleteProfileReceived(cb: (id: string) => boolean): void { _deleteProfileCallback = cb; }
export function onGetCurrentProfileReceived(cb: () => { id: string; name: string }): void { _getCurrentProfileCallback = cb; }
export function onRenameProfileReceived(cb: (id: string, name: string) => boolean): void { _renameProfileCallback = cb; }

export function setSessionInfo(sessionId: string, task: string) {
  _task = task;
  _sessionStarted = true;
  logEmitter.emit("event", { type: "task", data: task });
  logEmitter.emit("event", { type: "session", data: sessionId });
}

export function sendScreenshot(base64Jpeg: string) {
  _lastScreenshot = base64Jpeg;
  logEmitter.emit("event", { type: "screenshot", data: base64Jpeg });
}

export function onPromptReceived(cb: (prompt: string, alwaysRemember: string) => void) {
  _promptCallback = cb;
}

export function onStopReceived(cb: () => void) {
  _stopCallback = cb;
}

export function onClearCacheReceived(cb: () => Promise<void>) {
  _clearCacheCallback = cb;
}

export function onGetNotesReceived(cb: () => import("./memory.js").Note[]) {
  _getNotesCallback = cb;
}

export function onDeleteNoteReceived(cb: (titleOrId: string) => boolean) {
  _deleteNoteCallback = cb;
}

export function onSaveNoteReceived(cb: (originalId: string | null, title: string, content: string) => void) {
  _saveNoteCallback = cb;
}

export function onGetAlwaysRememberReceived(cb: () => string) {
  _getAlwaysRememberCallback = cb;
}

export function onSetAlwaysRememberReceived(cb: (text: string) => void) {
  _setAlwaysRememberCallback = cb;
}

export function uiLog(message: string) {
  _suppressCapture = true;
  console.log(message);
  _suppressCapture = false;
  const clean = message.replace(/\n/g, " ");
  logEmitter.emit("event", { type: "log", data: clean });
  logEmitter.emit("event", { type: "thought", data: clean });
}

export function uiWarn(message: string) {
  _suppressCapture = true;
  console.warn(message);
  _suppressCapture = false;
  const clean = message.replace(/\n/g, " ");
  logEmitter.emit("event", { type: "warn", data: clean });
  logEmitter.emit("event", { type: "thought", data: clean });
}

export function uiError(message: string) {
  console.error(message);
  logEmitter.emit("event", { type: "error", data: message.replace(/\n/g, " ") });
}

export function uiThought(message: string) {
  const clean = message.replace(/\n/g, " ").trim();
  if (clean.length < 4) return;
  logEmitter.emit("event", { type: "thought", data: clean });
}

export function uiVerbose(message: string) {
  const clean = message.replace(/\n/g, " ").trim();
  if (clean.length < 4) return;
  logEmitter.emit("event", { type: "verbose", data: clean });
}

export function uiUrl(url: string) {
  if (url === _lastUrl) return;
  _lastUrl = url;
  logEmitter.emit("event", { type: "url", data: url });
}

export function uiToast(type: "success" | "fail", message: string) {
  logEmitter.emit("event", { type: "toast", data: JSON.stringify({ type, message }) });
}

export function uiTaskStart() {
  logEmitter.emit("event", { type: "taskstart", data: "" });
}

export function shouldCapture(): boolean {
  return !_suppressCapture;
}

// --- PWA assets (generated once at startup) ---
const _CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c;
  }
  return t;
})();
function _crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) crc = _CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
function _pngChunk(type: string, data: Buffer): Buffer {
  const typeB = Buffer.from(type, "ascii");
  const len = Buffer.allocUnsafe(4); len.writeUInt32BE(data.length, 0);
  const crcB = Buffer.allocUnsafe(4); crcB.writeUInt32BE(_crc32(Buffer.concat([typeB, data])), 0);
  return Buffer.concat([len, typeB, data, crcB]);
}
function _makeSolidPng(width: number, height: number, r: number, g: number, b: number): Buffer {
  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const row = Buffer.allocUnsafe(1 + width * 3);
  row[0] = 0;
  for (let x = 0; x < width; x++) { row[1 + x * 3] = r; row[2 + x * 3] = g; row[3 + x * 3] = b; }
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    _pngChunk("IHDR", ihdr),
    _pngChunk("IDAT", deflateSync(raw)),
    _pngChunk("IEND", Buffer.alloc(0)),
  ]);
}
const _ICON_192 = _makeSolidPng(192, 192, 0x5c, 0x35, 0xcc);
const _ICON_512 = _makeSolidPng(512, 512, 0x5c, 0x35, 0xcc);
const _SCREENSHOT_MOBILE = _makeSolidPng(390, 844, 0x5c, 0x35, 0xcc);
const _SCREENSHOT_DESKTOP = _makeSolidPng(1280, 720, 0x5c, 0x35, 0xcc);
const _MANIFEST = JSON.stringify({
  id: "/",
  name: "Gemini Browser Agent",
  short_name: "GeminiAgent",
  start_url: "/",
  display: "standalone",
  background_color: "#f5f5f5",
  theme_color: "#5c35cc",
  icons: [
    { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
    { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
  ],
  screenshots: [
    { src: "/screenshot-mobile.png", sizes: "390x844", type: "image/png" },
    { src: "/screenshot-desktop.png", sizes: "1280x720", type: "image/png", form_factor: "wide" },
  ],
});
const _SW_JS = `self.addEventListener('fetch',e=>e.respondWith(fetch(e.request)));`;

const HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Gemini Browser Agent</title>
  <link rel="manifest" href="/manifest.json">
  <meta name="theme-color" content="#5c35cc">
  <script>if('serviceWorker'in navigator)navigator.serviceWorker.register('/sw.js');</script>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      background: #f5f5f5; color: #1a1a1a;
      font-family: 'Segoe UI', system-ui, sans-serif;
      height: 100vh; display: flex; flex-direction: column; overflow: hidden;
    }
    header {
      background: #ffffff; padding: 8px 18px;
      border-bottom: 1px solid #d0d0e0;
      display: flex; align-items: center; gap: 10px; flex-shrink: 0;
    }
    .status-dot {
      width: 9px; height: 9px; border-radius: 50%;
      background: #aaa; transition: background 0.4s; flex-shrink: 0;
    }
    .status-dot.active { background: #2e7d32; box-shadow: 0 0 6px #4caf50; }
    .status-dot.busy   { background: #e65100; box-shadow: 0 0 6px #ff9800; animation: pulse-dot 1.5s ease-in-out infinite; }
    .status-dot.done   { background: #999; }
    @keyframes pulse-dot {
      0%, 100% { box-shadow: 0 0 4px #ff9800; } 50% { box-shadow: 0 0 14px #ff9800; }
    }
    h1 { font-size: 14px; font-weight: 600; color: #1a1a1a; white-space: nowrap; }
    .url-display {
      font-size: 11px; color: #888; flex: 1; min-width: 0;
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
      font-family: 'Consolas', monospace;
    }
    .action-counter {
      font-size: 11px; color: #888; white-space: nowrap; flex-shrink: 0;
      display: none; font-variant-numeric: tabular-nums;
    }
    .action-counter.visible { display: block; }
    .live-badge {
      font-size: 10px; font-weight: 700; color: #2e7d32;
      background: #e8f5e9; border: 1px solid #a5d6a7;
      padding: 2px 7px; border-radius: 10px;
      letter-spacing: 0.5px; display: none; flex-shrink: 0;
    }
    .live-badge.visible { display: block; }
    .progress-bar { height: 2px; background: #e0e0e0; flex-shrink: 0; overflow: hidden; }
    .progress-fill { height: 100%; background: #5c35cc; width: 0%; transition: width 0.4s ease; }
    .progress-fill.indeterminate {
      width: 35% !important;
      animation: progress-slide 1.6s ease-in-out infinite;
    }
    @keyframes progress-slide {
      0%   { transform: translateX(-300%); }
      100% { transform: translateX(450%); }
    }
    .main { display: flex; flex: 1; overflow: hidden; }
    .browser-panel {
      flex: 1; background: #e8e8e8;
      display: flex; align-items: center; justify-content: center;
      overflow: hidden; position: relative;
    }
    #screen { max-width: 100%; max-height: 100%; object-fit: contain; display: none; }
    .placeholder {
      display: flex; flex-direction: column; align-items: center;
      justify-content: center; gap: 14px; color: #999; position: absolute;
    }
    .placeholder.hidden { display: none; }
    .spinner {
      width: 32px; height: 32px; border: 3px solid #ddd; border-top-color: #5c35cc;
      border-radius: 50%; animation: spin 0.8s linear infinite;
    }
    @keyframes spin { to { transform: rotate(360deg); } }
    .placeholder p { font-size: 14px; }
    .toast-overlay {
      position: absolute; bottom: 16px; left: 50%; transform: translateX(-50%);
      padding: 8px 20px; border-radius: 20px; font-size: 13px; font-weight: 600;
      pointer-events: none; opacity: 0; transition: opacity 0.3s;
      white-space: nowrap; z-index: 10;
    }
    .toast-overlay.success { background: #e8f5e9; color: #2e7d32; border: 1px solid #a5d6a7; }
    .toast-overlay.fail    { background: #ffebee; color: #c62828; border: 1px solid #ef9a9a; }
    .toast-overlay.show    { opacity: 1; }
    .orch-feed {
      background: #ffffff; border-top: 1px solid #d0d0e0;
      flex-shrink: 0; max-height: 160px; overflow-y: auto;
      scrollbar-width: thin; scrollbar-color: #ccc transparent;
    }
    .orch-feed-header {
      font-size: 10px; font-weight: 700; color: #aaa;
      text-transform: uppercase; letter-spacing: 0.8px;
      padding: 6px 14px 4px; position: sticky; top: 0;
      background: #ffffff; border-bottom: 1px solid #f0f0f0;
    }
    .orch-feed-list { display: flex; flex-direction: column; padding: 4px 0; }
    .orch-feed-line {
      font-size: 11.5px; font-family: 'Consolas', 'Fira Code', monospace;
      padding: 2px 14px; line-height: 1.5; display: flex; gap: 8px;
      word-break: break-word;
    }
    .orch-feed-line.age-0 { color: #2a2a5a; }
    .orch-feed-line.age-1 { color: #555; }
    .orch-feed-line.age-2 { color: #888; }
    .orch-feed-line.age-3 { color: #aaa; }
    .orch-feed-ts { color: #bbb; font-size: 10px; flex-shrink: 0; padding-top: 1px; }
    footer {
      background: #ffffff; border-top: 1px solid #d0d0e0;
      padding: 10px 14px; display: flex; gap: 8px; flex-shrink: 0;
    }
    #prompt-input {
      flex: 1; background: #f5f5f5; border: 1px solid #d0d0e0;
      color: #1a1a1a; padding: 8px 12px; border-radius: 6px;
      font-size: 13px; outline: none; transition: border-color 0.2s;
    }
    #prompt-input:focus { border-color: #5c35cc; }
    #prompt-input:disabled { opacity: 0.4; cursor: not-allowed; }
    #send-btn {
      background: #5c35cc; color: #fff; border: none;
      padding: 8px 18px; border-radius: 6px; font-size: 13px;
      font-weight: 600; cursor: pointer; white-space: nowrap; transition: background 0.2s;
    }
    #send-btn:hover:not(:disabled) { background: #7c55ec; }
    #send-btn:disabled { background: #ddd; color: #aaa; cursor: not-allowed; }
    .btn-danger {
      background: #ffebee; color: #c62828; border: 1px solid #ef9a9a;
      padding: 8px 14px; border-radius: 6px; font-size: 12px;
      font-weight: 600; cursor: pointer; white-space: nowrap; transition: background 0.2s;
    }
    .btn-danger:hover:not(:disabled) { background: #ffcdd2; }
    .btn-danger:disabled { opacity: 0.35; cursor: not-allowed; }
    .btn-warn {
      background: #fff8e1; color: #e65100; border: 1px solid #ffcc02;
      padding: 8px 14px; border-radius: 6px; font-size: 12px;
      font-weight: 600; cursor: pointer; white-space: nowrap; transition: background 0.2s;
    }
    .btn-warn:hover:not(:disabled) { background: #fff3cd; }
    .btn-warn:disabled { opacity: 0.35; cursor: not-allowed; }
    .btn-primary {
      background: #5c35cc; color: #fff; border: 1px solid #4a2ab0;
      padding: 8px 14px; border-radius: 6px; font-size: 12px;
      font-weight: 600; cursor: pointer; white-space: nowrap; transition: background 0.2s;
    }
    .btn-primary:hover { background: #4a2ab0; }
    .intervention-modal {
      display: none; position: fixed; inset: 0; z-index: 102;
      background: rgba(0,0,0,0.45);
      align-items: center; justify-content: center;
    }
    .intervention-modal.open { display: flex; }
    .intervention-card {
      background: #fff; border-radius: 10px; border: 1px solid #d0d0e0;
      width: 440px; max-height: 72vh; display: flex; flex-direction: column;
      overflow: hidden; box-shadow: 0 8px 32px rgba(0,0,0,0.18);
    }
    @media (max-width: 640px) {
      .intervention-card { width: 100%; border-radius: 12px 12px 0 0; }
      .intervention-modal { align-items: flex-end; }
    }
    .btn-neutral {
      background: #f5f5f5; color: #666; border: 1px solid #d0d0e0;
      padding: 8px 14px; border-radius: 6px; font-size: 12px;
      font-weight: 600; cursor: pointer; white-space: nowrap; transition: background 0.2s;
    }
    .btn-neutral:hover { background: #e8e8e8; color: #333; }
    .interact-btn {
      background: #f0f0f0; color: #555; border: 1px solid #d0d0e0;
      padding: 3px 10px; border-radius: 5px; font-size: 11px;
      font-weight: 600; cursor: pointer; white-space: nowrap;
      transition: background 0.2s, color 0.2s, border-color 0.2s;
    }
    .interact-btn:hover { background: #e0e0e0; }
    .interact-btn.active { background: #ede7f6; color: #5e35b1; border-color: #d4cafc; }
    .browser-panel.interact-active { outline: 2px solid #7c55ec; outline-offset: -2px; }
    #interact-capture {
      position: fixed; left: -9999px; top: -9999px; width: 1px; height: 1px; opacity: 0;
      border: none; padding: 0; background: transparent;
      font-size: 16px; color: transparent; caret-color: transparent; outline: none;
    }
    .notes-modal {
      display: none; position: fixed; inset: 0; z-index: 101;
      background: rgba(0,0,0,0.45);
      align-items: center; justify-content: center;
    }
    .notes-modal.open { display: flex; }
    .notes-card {
      background: #fff; border-radius: 10px; border: 1px solid #d0d0e0;
      width: 500px; max-height: 72vh; display: flex; flex-direction: column;
      overflow: hidden; box-shadow: 0 8px 32px rgba(0,0,0,0.18);
    }
    .notes-modal-header {
      padding: 13px 16px; border-bottom: 1px solid #d0d0e0;
      display: flex; align-items: center; justify-content: space-between;
      font-weight: 700; font-size: 13px; flex-shrink: 0;
    }
    .notes-modal-header span { color: #1a1a1a; }
    .notes-x {
      background: none; border: none; font-size: 22px; color: #bbb;
      cursor: pointer; line-height: 1; padding: 0 2px; transition: color 0.2s;
    }
    .notes-x:hover { color: #555; }
    .notes-body {
      overflow-y: auto; max-height: 55vh; padding: 12px 14px;
      display: flex; flex-direction: column; gap: 10px;
      scrollbar-width: thin; scrollbar-color: #ccc transparent;
    }
    .notes-empty { color: #aaa; text-align: center; padding: 28px 0; font-size: 13px; }
    .note-item { border: 1px solid #e8e8e8; border-radius: 6px; overflow: hidden; flex-shrink: 0; }
    .note-header {
      background: #f8f8f8; padding: 7px 10px;
      display: flex; align-items: center; gap: 8px;
      border-bottom: 1px solid #e8e8e8;
    }
    .note-title { font-size: 12px; font-weight: 700; flex: 1; color: #1a1a1a; }
    .note-date { font-size: 10px; color: #aaa; flex-shrink: 0; font-family: 'Consolas', monospace; }
    .note-del {
      background: none; border: none; color: #ccc; font-size: 18px;
      cursor: pointer; line-height: 1; padding: 0 3px; flex-shrink: 0; transition: color 0.2s;
    }
    .note-del:hover { color: #c62828; }
    .note-content {
      padding: 8px 10px; color: #444; white-space: pre-wrap;
      word-break: break-word; font-size: 12px; line-height: 1.55;
      max-height: 120px; overflow-y: auto; scrollbar-width: thin; scrollbar-color: #ccc transparent;
    }
    .note-edit {
      background: none; border: 1px solid transparent; color: #bbb; font-size: 11px;
      cursor: pointer; padding: 2px 6px; border-radius: 4px; flex-shrink: 0;
      transition: all 0.15s; font-weight: 600; letter-spacing: 0.2px;
    }
    .note-edit:hover { color: #5c35cc; border-color: #d4cafc; background: #f3f0ff; }
    .notes-editor {
      padding: 10px 14px 12px; border-bottom: 1px solid #d0d0e0;
      display: flex; flex-direction: column; gap: 7px; flex-shrink: 0;
      background: #fafafa;
    }
    .notes-editor.hidden { display: none; }
    .notes-editor-heading {
      font-size: 11px; font-weight: 700; color: #888;
      text-transform: uppercase; letter-spacing: 0.7px;
    }
    .notes-editor input, .notes-editor textarea {
      width: 100%; padding: 7px 10px; border: 1px solid #d0d0e0;
      border-radius: 5px; font-size: 12px; outline: none; font-family: inherit;
      transition: border-color 0.2s, box-shadow 0.2s; background: #fff; color: #1a1a1a;
    }
    .notes-editor input:focus, .notes-editor textarea:focus { border-color: #5c35cc; box-shadow: 0 0 0 2px #ede7f6; }
    .notes-editor input.invalid { border-color: #ef9a9a; animation: shake 0.3s ease; }
    .notes-editor textarea { resize: vertical; overflow-y: auto; min-height: 68px; max-height: 200px; }
    .notes-editor-btns { display: flex; gap: 7px; justify-content: flex-end; }
    .note-save-btn {
      background: #5c35cc; color: #fff; border: none;
      padding: 6px 16px; border-radius: 5px; font-size: 12px;
      font-weight: 600; cursor: pointer; transition: background 0.2s;
    }
    .note-save-btn:hover:not(:disabled) { background: #7c55ec; }
    .note-save-btn:disabled { background: #a08be0; cursor: default; }
    .note-cancel-btn {
      background: #f5f5f5; color: #666; border: 1px solid #d0d0e0;
      padding: 6px 14px; border-radius: 5px; font-size: 12px;
      font-weight: 600; cursor: pointer; transition: background 0.2s;
    }
    .note-cancel-btn:hover { background: #e8e8e8; }
    .note-del-confirm { background: #ffebee !important; color: #c62828 !important; border-color: #ef9a9a !important; }
    @keyframes shake {
      0%,100% { transform: translateX(0); }
      25%      { transform: translateX(-5px); }
      75%      { transform: translateX(5px); }
    }
    .tasks-modal {
      display: none; position: fixed; inset: 0; z-index: 101;
      background: rgba(0,0,0,0.45);
      align-items: center; justify-content: center;
    }
    .tasks-modal.open { display: flex; }
    .tasks-card {
      background: #fff; border-radius: 10px; border: 1px solid #d0d0e0;
      width: 560px; max-height: 72vh; display: flex; flex-direction: column;
      overflow: hidden; box-shadow: 0 8px 32px rgba(0,0,0,0.18);
    }
    .task-item { border: 1px solid #e8e8e8; border-radius: 6px; overflow: hidden; flex-shrink: 0; }
    .task-header {
      background: #f8f8f8; padding: 7px 10px;
      display: flex; align-items: center; gap: 8px;
      border-bottom: 1px solid #e8e8e8;
    }
    .task-title { font-size: 12px; font-weight: 700; flex: 1; color: #1a1a1a; }
    .task-schedule { font-size: 10px; color: #888; flex-shrink: 0; font-family: 'Consolas', monospace; max-width: 160px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .task-toggle {
      font-size: 10px; font-weight: 700; padding: 2px 8px; border-radius: 10px;
      border: 1px solid transparent; cursor: pointer; flex-shrink: 0; transition: all 0.15s;
    }
    .task-toggle.on  { background: #e8f5e9; color: #2e7d32; border-color: #a5d6a7; }
    .task-toggle.off { background: #f5f5f5; color: #999; border-color: #d0d0e0; }
    .task-toggle:hover { opacity: 0.75; }
    .task-body { padding: 7px 10px; color: #555; font-size: 11px; line-height: 1.5; word-break: break-word; max-height: 120px; overflow-y: auto; scrollbar-width: thin; scrollbar-color: #ccc transparent; }
    .task-del {
      background: none; border: none; color: #ccc; font-size: 18px;
      cursor: pointer; line-height: 1; padding: 0 3px; flex-shrink: 0; transition: color 0.2s;
    }
    .task-del:hover { color: #c62828; }
    .task-del-confirm { color: #c62828 !important; }
    .task-edit {
      background: none; border: 1px solid transparent; color: #bbb; font-size: 11px;
      cursor: pointer; padding: 2px 6px; border-radius: 4px; flex-shrink: 0;
      transition: all 0.15s; font-weight: 600; letter-spacing: 0.2px;
    }
    .task-edit:hover { color: #5c35cc; border-color: #d4cafc; background: #f3f0ff; }
    .tz-row {
      padding: 8px 14px; display: flex; align-items: center; gap: 8px;
      border-top: 1px solid #eee; flex-shrink: 0; background: #fafafa;
    }
    .tz-label { font-size: 11px; color: #888; white-space: nowrap; }
    .tz-input {
      flex: 1; font-size: 11px; padding: 5px 8px;
      border: 1px solid #d0d0e0; border-radius: 4px; outline: none;
      transition: border-color 0.2s; font-family: 'Consolas', monospace;
    }
    .tz-input:focus { border-color: #5c35cc; box-shadow: 0 0 0 2px #ede7f6; }
    .tz-saved { font-size: 10px; color: #2e7d32; flex-shrink: 0; opacity: 0; transition: opacity 0.3s; }
    .tz-saved.show { opacity: 1; }
    @media (max-width: 640px) {
      .tasks-card { width: 100% !important; max-height: 90vh; max-height: 90dvh; border-radius: 12px 12px 0 0; }
      .tasks-modal { align-items: flex-end; }
    }
    @media (max-width: 640px) {
      body { height: auto; min-height: 100vh; min-height: 100dvh; overflow-y: auto; }
      header { padding: 8px 12px; }
      .url-display { display: none; }
      .main { flex-direction: column; flex: none; overflow: visible; }
      .browser-panel { min-height: 180px; height: 55vw; flex: none; }
      #screen { cursor: default; }
      footer { flex-wrap: wrap; padding: 8px 10px 12px; gap: 6px; }
      #prompt-input { font-size: 16px; }
      #stop-btn { padding: 8px 12px; }
      #clear-logs-btn, #clear-context-btn, #notes-btn, #tasks-btn, #goals-btn, #stuck-btn, #orch-log-btn { flex: 1; font-size: 11px; padding: 8px 4px; }
      .notes-modal { align-items: flex-end; }
      .notes-card { width: 100% !important; max-height: 90vh; max-height: 90dvh; border-radius: 12px 12px 0 0; }
      .interact-btn { padding: 5px 12px; font-size: 12px; min-height: 32px; }
    }
    .always-remember-strip {
      background: #fffbf0; border-top: 1px solid #ffe082; flex-shrink: 0;
    }
    .always-remember-header {
      padding: 5px 14px; font-size: 10px; font-weight: 700; color: #a07000;
      text-transform: uppercase; letter-spacing: 0.8px;
      cursor: pointer; display: flex; align-items: center; justify-content: space-between;
      user-select: none;
    }
    .always-remember-header:hover { background: #fff3cd; }
    .always-remember-toggle { font-size: 13px; transition: transform 0.2s; display: inline-block; }
    .always-remember-toggle.open { transform: rotate(90deg); }
    .always-remember-body { padding: 0 14px 8px; display: none; }
    .always-remember-body.open { display: block; }
    #always-remember-input {
      width: 100%; background: #fffef5; border: 1px solid #ffe082;
      color: #1a1a1a; padding: 6px 10px; border-radius: 5px;
      font-size: 12px; font-family: inherit; resize: vertical; outline: none;
      min-height: 52px; max-height: 160px; overflow-y: auto; transition: border-color 0.2s;
    }
    #always-remember-input:focus { border-color: #f9a825; box-shadow: 0 0 0 2px #fff3cd; }
    .orchestrator-badge {
      font-size: 10px; font-weight: 700; padding: 2px 8px; border-radius: 10px;
      letter-spacing: 0.4px; flex-shrink: 0; display: none;
      border: 1px solid transparent; cursor: default;
    }
    .orchestrator-badge.connected {
      display: inline-block; background: #e8f5e9; color: #2e7d32; border-color: #a5d6a7;
    }
    .orchestrator-badge.disconnected {
      display: inline-block; background: #f5f5f5; color: #999; border-color: #d0d0e0;
    }
    .orch-pause-btn.paused { background: #fff3cd; color: #e65100; border-color: #ffe082; }
    .profile-badge {
      font-size: 10px; font-weight: 600; padding: 2px 8px; border-radius: 10px;
      background: #ede9ff; color: #5c35cc; border: 1px solid #c4b5fd;
      cursor: pointer; flex-shrink: 0; white-space: nowrap;
    }
    .profile-badge:hover { background: #ddd6fe; }
    .profiles-modal {
      position: fixed; inset: 0; background: rgba(0,0,0,0.35);
      display: none; align-items: center; justify-content: center; z-index: 500;
    }
    .profiles-modal.open { display: flex; }
    .profiles-card {
      background: #fff; border-radius: 12px; width: 380px; max-height: 70vh;
      box-shadow: 0 8px 40px rgba(0,0,0,0.18); display: flex; flex-direction: column; overflow: hidden;
    }
    .profile-list { flex: 1; overflow-y: auto; padding: 8px 0; }
    .profile-item {
      display: flex; align-items: center; gap: 8px;
      padding: 9px 14px; cursor: pointer; transition: background 0.15s;
    }
    .profile-item:hover { background: #f5f3ff; }
    .profile-item.current { background: #ede9ff; }
    .profile-name { flex: 1; font-size: 13px; color: #1a1a1a; }
    .profile-item.current .profile-name { font-weight: 600; color: #5c35cc; }
    .profile-current-dot { width: 7px; height: 7px; border-radius: 50%; background: #5c35cc; flex-shrink: 0; }
    .profile-rename-btn, .profile-del-btn {
      background: none; border: none; cursor: pointer; font-size: 12px;
      padding: 2px 5px; border-radius: 4px; color: #999;
    }
    .profile-rename-btn:hover { color: #5c35cc; background: #ede9ff; }
    .profile-del-btn:hover { color: #c00; background: #ffeaea; }
    .profile-create-bar {
      padding: 10px 14px; border-top: 1px solid #eee;
      display: flex; gap: 6px; align-items: center;
    }
    .profile-create-bar input {
      flex: 1; font-size: 12px; padding: 6px 8px;
      border: 1px solid #d0d0e0; border-radius: 6px; outline: none; font-family: inherit;
    }
    .profile-create-bar input:focus { border-color: #5c35cc; }
    .stuck-toast {
      position: fixed; bottom: 64px; left: 50%; transform: translateX(-50%);
      background: #fff8e1; color: #e65100; border: 1px solid #ffe082;
      border-radius: 8px; padding: 8px 14px; font-size: 12px; font-weight: 600;
      box-shadow: 0 4px 16px rgba(0,0,0,0.12); display: flex; align-items: center; gap: 10px;
      z-index: 200; opacity: 0; transition: opacity 0.3s; pointer-events: none;
    }
    .stuck-toast.show { opacity: 1; pointer-events: auto; }
    .stuck-toast button { background: #e65100; color: #fff; border: none; border-radius: 5px; padding: 3px 10px; font-size: 11px; font-weight: 700; cursor: pointer; }
    .orch-log-entry { border: 1px solid #eee; border-radius: 6px; padding: 7px 10px; background: #fafafa; }
    .orch-log-entry .olt { font-size: 10px; color: #bbb; }
    .orch-log-entry .olg { font-size: 10px; font-weight: 700; color: #5c35cc; }
    .orch-log-entry .olr { font-size: 11px; color: #555; margin: 2px 0; }
    .orch-log-entry .olx { font-size: 11px; font-weight: 600; color: #1a1a1a; word-break: break-word; }
    .goals-modal {
      display: none; position: fixed; inset: 0; z-index: 101;
      background: rgba(0,0,0,0.45);
      align-items: center; justify-content: center;
    }
    .goals-modal.open { display: flex; }
    .goals-card {
      background: #fff; border-radius: 10px; border: 1px solid #d0d0e0;
      width: 540px; max-height: 72vh; display: flex; flex-direction: column;
      overflow: hidden; box-shadow: 0 8px 32px rgba(0,0,0,0.18);
    }
    .goal-item { border: 1px solid #e8e8e8; border-radius: 6px; overflow: hidden; flex-shrink: 0; }
    .goal-header {
      background: #f8f8f8; padding: 7px 10px;
      display: flex; align-items: center; gap: 8px;
      border-bottom: 1px solid #e8e8e8;
    }
    .goal-priority {
      font-size: 10px; font-weight: 700; padding: 1px 6px; border-radius: 8px;
      flex-shrink: 0; letter-spacing: 0.3px;
    }
    .goal-priority.p5 { background: #ffebee; color: #c62828; }
    .goal-priority.p4 { background: #fff3e0; color: #bf6000; }
    .goal-priority.p3 { background: #e3f2fd; color: #1565c0; }
    .goal-priority.p2 { background: #f3e5f5; color: #6a1b9a; }
    .goal-priority.p1 { background: #f5f5f5; color: #777; }
    .goal-title { font-size: 12px; font-weight: 700; flex: 1; color: #1a1a1a; }
    .goal-status {
      font-size: 10px; font-weight: 700; padding: 2px 8px; border-radius: 10px;
      border: 1px solid transparent; flex-shrink: 0;
    }
    .goal-status.active   { background: #e8f5e9; color: #2e7d32; border-color: #a5d6a7; }
    .goal-status.paused   { background: #f5f5f5; color: #999; border-color: #d0d0e0; }
    .goal-status.completed { background: #ede7f6; color: #5e35b1; border-color: #d4cafc; }
    .goal-body { padding: 7px 10px; color: #555; font-size: 11px; line-height: 1.5; word-break: break-word; max-height: 120px; overflow-y: auto; scrollbar-width: thin; scrollbar-color: #ccc transparent; }
    .goal-progress { margin-top: 4px; font-size: 10px; color: #888; font-style: italic; }
    .goal-del {
      background: none; border: none; color: #ccc; font-size: 18px;
      cursor: pointer; line-height: 1; padding: 0 3px; flex-shrink: 0; transition: color 0.2s;
    }
    .goal-del:hover { color: #c62828; }
    .goal-del-confirm { color: #c62828 !important; }
    .goal-edit {
      background: none; border: 1px solid transparent; color: #bbb; font-size: 11px;
      cursor: pointer; padding: 2px 6px; border-radius: 4px; flex-shrink: 0;
      transition: all 0.15s; font-weight: 600; letter-spacing: 0.2px;
    }
    .goal-edit:hover { color: #5c35cc; border-color: #d4cafc; background: #f3f0ff; }
    .goal-complete-btn {
      background: none; border: 1px solid transparent; color: #bbb; font-size: 11px;
      cursor: pointer; padding: 2px 6px; border-radius: 4px; flex-shrink: 0;
      transition: all 0.15s; font-weight: 600;
    }
    .goal-complete-btn:hover { color: #2e7d32; border-color: #a5d6a7; background: #e8f5e9; }
    .goals-filter-tabs {
      display: flex; gap: 4px; padding: 8px 14px 0;
      border-bottom: 1px solid #eee; flex-shrink: 0; background: #fafafa;
    }
    .goals-tab {
      font-size: 11px; font-weight: 700; padding: 5px 12px; border-radius: 6px 6px 0 0;
      cursor: pointer; color: #999; background: transparent; border: none;
      border-bottom: 2px solid transparent; transition: all 0.15s;
    }
    .goals-tab.active { color: #5c35cc; border-bottom-color: #5c35cc; background: #f3f0ff; }
    .goals-tab:hover:not(.active) { color: #555; }
    .goals-editor-priority {
      display: flex; gap: 6px; align-items: center;
    }
    .goals-editor-priority label { font-size: 11px; color: #888; white-space: nowrap; }
    .goals-editor-priority input[type=range] { flex: 1; }
    .goals-editor-priority .priority-val {
      font-size: 12px; font-weight: 700; width: 18px; text-align: center; flex-shrink: 0;
    }
    @media (max-width: 640px) {
      .goals-card { width: 100% !important; max-height: 90vh; max-height: 90dvh; border-radius: 12px 12px 0 0; }
      .goals-modal { align-items: flex-end; }
    }
  </style>
</head>
<body>
  <header>
    <div class="status-dot" id="dot"></div>
    <h1>Gemini Browser Agent</h1>
    <span class="url-display" id="url-display"></span>
    <span class="action-counter" id="action-counter">~<span id="action-num">0</span> actions</span>
    <span class="live-badge" id="live-badge">LIVE</span>
    <span class="profile-badge" id="profile-badge" title="Active profile — click to switch">Default</span>
    <span class="orchestrator-badge disconnected" id="orchestrator-badge" title="Orchestrator agent status">Orchestrator</span>
    <button class="interact-btn" id="orch-pause-btn" title="Pause/resume the orchestrator loop" style="display:none">⏸ Pause</button>
    <button class="interact-btn" id="interact-btn" title="Toggle interact mode — click and type directly in the browser preview">Interact</button>
  </header>
  <div class="progress-bar"><div class="progress-fill" id="progress-fill"></div></div>
  <div class="main">
    <div class="browser-panel">
      <div class="placeholder" id="placeholder">
        <div class="spinner"></div>
        <p>Waiting for browser session...</p>
      </div>
      <img id="screen" alt="browser view" />
      <div class="toast-overlay" id="toast-overlay"></div>
      <div class="stuck-toast" id="stuck-toast">⚠ Agent may be stuck <button id="stuck-toast-btn">Report</button></div>
      <input id="interact-capture" type="text" autocomplete="off" autocorrect="off" autocapitalize="none" spellcheck="false" placeholder="Type here..." />
    </div>
  </div>
  <div class="orch-feed">
    <div class="orch-feed-header">Orchestrator</div>
    <div class="orch-feed-list" id="orch-feed-list"></div>
  </div>
  <div class="always-remember-strip" id="always-remember-strip">
    <div class="always-remember-header" id="always-remember-header">
      <span>Always Remember</span>
      <span class="always-remember-toggle" id="always-remember-toggle">›</span>
    </div>
    <div class="always-remember-body" id="always-remember-body">
      <textarea id="always-remember-input" placeholder="Context sent with every prompt — e.g. 'My name is Alex, I prefer concise results.'" rows="2"></textarea>
    </div>
  </div>
  <footer>
    <input id="prompt-input" type="text" placeholder="Type a task for the agent..." disabled />
    <button id="send-btn" disabled>Send</button>
    <button class="btn-danger" id="stop-btn" disabled>Stop</button>
    <button class="btn-neutral" id="clear-logs-btn">Clear Logs</button>
    <button class="btn-neutral" id="clear-context-btn" title="Clear conversation history, cookies, and cache">Clear Context</button>
    <button class="btn-neutral" id="notes-btn" title="View agent notes">Notes</button>
    <button class="btn-neutral" id="tasks-btn" title="Manage scheduled tasks">Schedule</button>
    <button class="btn-neutral" id="goals-btn" title="Manage orchestrator goals">Goals</button>
    <button class="btn-warn" id="stuck-btn" disabled title="Signal that CUA is stuck or blocked">Stuck?</button>
    <button class="btn-neutral" id="orch-log-btn" title="View orchestrator decision log">Orch Log</button>
    <button class="btn-neutral" id="profiles-btn" title="Switch agent profiles">Profiles</button>
  </footer>
  <div class="intervention-modal" id="intervention-modal">
    <div class="intervention-card">
      <div class="notes-modal-header">
        <span>Report a Blocker</span>
        <button class="notes-x" id="intervention-close">&#x00D7;</button>
      </div>
      <div style="padding:14px 16px;display:flex;flex-direction:column;gap:10px">
        <p style="font-size:12px;color:#555;line-height:1.5">Describe what happened or what you fixed. The orchestrator will use this to decide how to continue.</p>
        <textarea id="intervention-message" rows="3" placeholder="e.g. Login page appeared, I logged in manually. / Captcha blocked CUA, I solved it." style="font-size:12px;padding:8px;border:1px solid #d0d0e0;border-radius:5px;resize:vertical;outline:none;font-family:inherit;max-height:180px;overflow-y:auto"></textarea>
        <div style="display:flex;gap:8px;justify-content:flex-end">
          <button class="btn-neutral" id="intervention-pause">Pause this goal</button>
          <button class="btn-primary" id="intervention-fixed">I fixed it, continue</button>
        </div>
      </div>
    </div>
  </div>
  <div class="intervention-modal" id="orch-log-modal">
    <div class="intervention-card" style="width:520px;max-height:72vh;display:flex;flex-direction:column">
      <div class="notes-modal-header">
        <span>Orchestrator Decision Log</span>
        <button class="notes-x" id="orch-log-close">&#x00D7;</button>
      </div>
      <div id="orch-log-body" style="flex:1;overflow-y:auto;padding:10px 14px;font-size:11px;color:#555;display:flex;flex-direction:column;gap:8px">
        <p style="color:#bbb;text-align:center;margin:20px 0">No decisions recorded yet.</p>
      </div>
    </div>
  </div>
  <div class="profiles-modal" id="profiles-modal">
    <div class="profiles-card">
      <div class="notes-modal-header">
        <span>Profiles</span>
        <button class="notes-x" id="profiles-close">&#x00D7;</button>
      </div>
      <div class="profile-list" id="profiles-list">
        <p style="color:#bbb;text-align:center;padding:20px;font-size:12px">Loading...</p>
      </div>
      <div class="profile-create-bar">
        <input id="profile-new-name" type="text" placeholder="New profile name..." autocomplete="off" />
        <button class="btn-neutral" id="profile-fork-btn" title="Copy current goals, notes &amp; memory into a new profile" style="font-size:11px;padding:5px 9px">Fork</button>
        <button class="btn-primary" id="profile-create-btn" title="Start a blank new profile" style="font-size:11px;padding:5px 9px">New</button>
      </div>
    </div>
  </div>
  <div class="tasks-modal" id="tasks-modal">
    <div class="tasks-card">
      <div class="notes-modal-header">
        <span>Scheduled Tasks</span>
        <div style="display:flex;align-items:center;gap:8px">
          <button class="btn-neutral" id="tasks-new-btn" style="font-size:11px;padding:4px 10px">+ New</button>
          <button class="notes-x" id="tasks-close">&#x00D7;</button>
        </div>
      </div>
      <div class="notes-editor hidden" id="tasks-editor">
        <div class="notes-editor-heading" id="tasks-editor-heading">New Scheduled Task</div>
        <input type="text" id="task-title-input" placeholder="Task name" autocomplete="off" />
        <textarea id="task-prompt-input" placeholder="Instruction for the agent..." rows="3" style="resize:vertical;min-height:60px;max-height:200px;overflow-y:auto"></textarea>
        <input type="text" id="task-schedule-input" placeholder="e.g.  every day at 9am  |  every monday at 8am  |  2026-04-15 at 14:00" autocomplete="off" />
        <div class="notes-editor-btns">
          <button class="note-cancel-btn" id="task-cancel-btn">Cancel</button>
          <button class="note-save-btn" id="task-save-btn">Save</button>
        </div>
      </div>
      <div class="notes-body" id="tasks-body"></div>
      <div class="tz-row">
        <span class="tz-label">Timezone:</span>
        <input type="text" class="tz-input" id="tz-input" placeholder="e.g. America/New_York" list="tz-list" autocomplete="off" />
        <datalist id="tz-list">
          <option value="UTC"/>
          <option value="America/New_York"/>
          <option value="America/Chicago"/>
          <option value="America/Denver"/>
          <option value="America/Los_Angeles"/>
          <option value="America/Anchorage"/>
          <option value="Pacific/Honolulu"/>
          <option value="Europe/London"/>
          <option value="Europe/Paris"/>
          <option value="Europe/Berlin"/>
          <option value="Europe/Moscow"/>
          <option value="Asia/Dubai"/>
          <option value="Asia/Kolkata"/>
          <option value="Asia/Bangkok"/>
          <option value="Asia/Singapore"/>
          <option value="Asia/Tokyo"/>
          <option value="Asia/Shanghai"/>
          <option value="Australia/Sydney"/>
          <option value="Pacific/Auckland"/>
        </datalist>
        <span class="tz-saved" id="tz-saved">Saved ✓</span>
      </div>
    </div>
  </div>
  <div class="notes-modal" id="notes-modal">
    <div class="notes-card">
      <div class="notes-modal-header">
        <span>Agent Notes</span>
        <div style="display:flex;align-items:center;gap:8px">
          <button class="btn-neutral" id="notes-new-btn" style="font-size:11px;padding:4px 10px">+ New</button>
          <button class="notes-x" id="notes-close">&#x00D7;</button>
        </div>
      </div>
      <div class="notes-editor hidden" id="notes-editor">
        <div class="notes-editor-heading" id="notes-editor-heading">New Note</div>
        <input type="text" id="note-title-input" placeholder="Title" autocomplete="off" />
        <textarea id="note-content-input" placeholder="Content..." rows="4"></textarea>
        <div class="notes-editor-btns">
          <button class="note-cancel-btn" id="note-cancel-btn">Cancel</button>
          <button class="note-save-btn" id="note-save-btn">Save</button>
        </div>
      </div>
      <div class="notes-body" id="notes-body"></div>
    </div>
  </div>
  <div class="goals-modal" id="goals-modal">
    <div class="goals-card">
      <div class="notes-modal-header">
        <span>Orchestrator Goals</span>
        <div style="display:flex;align-items:center;gap:8px">
          <button class="btn-neutral" id="goals-new-btn" style="font-size:11px;padding:4px 10px">+ New</button>
          <button class="notes-x" id="goals-close">&#x00D7;</button>
        </div>
      </div>
      <div class="notes-editor hidden" id="goals-editor">
        <div class="notes-editor-heading" id="goals-editor-heading">New Goal</div>
        <input type="text" id="goal-title-input" placeholder="Goal title" autocomplete="off" />
        <textarea id="goal-desc-input" placeholder="Description — what should the orchestrator accomplish?" rows="3" style="resize:vertical;min-height:60px;max-height:200px;overflow-y:auto"></textarea>
        <div class="goals-editor-priority">
          <label>Priority:</label>
          <input type="range" id="goal-priority-input" min="1" max="5" value="3" />
          <span class="priority-val" id="goal-priority-val">3</span>
        </div>
        <div class="notes-editor-btns">
          <button class="note-cancel-btn" id="goal-cancel-btn">Cancel</button>
          <button class="note-save-btn" id="goal-save-btn">Save</button>
        </div>
      </div>
      <div class="goals-filter-tabs">
        <button class="goals-tab active" data-filter="active">Active</button>
        <button class="goals-tab" data-filter="paused">Paused</button>
        <button class="goals-tab" data-filter="completed">Completed</button>
        <button class="goals-tab" data-filter="all">All</button>
      </div>
      <div class="notes-body" id="goals-body"></div>
    </div>
  </div>
  <script>
    // ── Elements ──────────────────────────────────────────
    const orchFeedList   = document.getElementById('orch-feed-list');
    const dotEl          = document.getElementById('dot');
    const urlEl          = document.getElementById('url-display');
    const actionCounterEl = document.getElementById('action-counter');
    const actionNumEl    = document.getElementById('action-num');
    const badgeEl        = document.getElementById('live-badge');
    const screenEl       = document.getElementById('screen');
    const placeholderEl  = document.getElementById('placeholder');
    const inputEl        = document.getElementById('prompt-input');
    const sendBtn        = document.getElementById('send-btn');
    const stopBtn        = document.getElementById('stop-btn');
    const progressFill   = document.getElementById('progress-fill');
    const toastEl        = document.getElementById('toast-overlay');
    // ── State ─────────────────────────────────────────────
    let actionCount = 0;
    let toastTimer = null;
    const promptHistory = [];
    let historyIndex = -1;
    let pendingInput = '';

    // ── Orchestrator feed ─────────────────────────────────
    function addOrchFeedLine(text) {
      const clean = text.trim();
      if (!clean) return;
      for (const el of orchFeedList.children) {
        const age = Math.min(parseInt(el.dataset.age || '0') + 1, 3);
        el.dataset.age = age;
        el.className = 'orch-feed-line age-' + age;
      }
      const ts = new Date().toLocaleTimeString('en', { hour12: false });
      const line = document.createElement('div');
      line.dataset.age = '0';
      line.className = 'orch-feed-line age-0';
      line.title = clean;
      const tsSpan = document.createElement('span');
      tsSpan.className = 'orch-feed-ts';
      tsSpan.textContent = ts;
      const textSpan = document.createElement('span');
      textSpan.textContent = clean;
      line.appendChild(tsSpan);
      line.appendChild(textSpan);
      orchFeedList.insertBefore(line, orchFeedList.firstChild);
      while (orchFeedList.children.length > 50) orchFeedList.removeChild(orchFeedList.lastChild);
    }

    // ── Toast ─────────────────────────────────────────────
    function showToast(type, message) {
      if (toastTimer) clearTimeout(toastTimer);
      toastEl.textContent = (type === 'success' ? '\\u2713 ' : '\\u2717 ') + message;
      toastEl.className = 'toast-overlay ' + type + ' show';
      toastTimer = setTimeout(() => toastEl.classList.remove('show'), 3500);
    }

    // ── Ready state ───────────────────────────────────────
    function setReady(ready) {
      inputEl.disabled = !ready;
      sendBtn.disabled = !ready;
      stopBtn.disabled = ready;
      stuckBtnEl.disabled = ready;
      if (ready) {
        dotEl.className = 'status-dot active';
        actionCounterEl.classList.remove('visible');
        progressFill.classList.remove('indeterminate');
        progressFill.style.width = '0%';
      } else {
        dotEl.className = 'status-dot busy';
        actionCounterEl.classList.add('visible');
        progressFill.classList.add('indeterminate');
      }
    }

    // ── Prompt + history ──────────────────────────────────
    async function sendPrompt() {
      const text = inputEl.value.trim();
      if (!text) return;
      promptHistory.unshift(text);
      historyIndex = -1;
      pendingInput = '';
      actionCount = 0;
      actionNumEl.textContent = '0';
      inputEl.value = '';
      const alwaysRemember = (document.getElementById('always-remember-input')).value.trim();
      try {
        await fetch('/prompt', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ prompt: text, alwaysRemember }),
        });
      } catch (e) {
        setReady(true);
      }
    }

    sendBtn.addEventListener('click', sendPrompt);
    inputEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        sendPrompt();
      } else if (e.key === 'ArrowUp' && !e.shiftKey) {
        e.preventDefault();
        if (historyIndex === -1) pendingInput = inputEl.value;
        if (historyIndex < promptHistory.length - 1) {
          historyIndex++;
          inputEl.value = promptHistory[historyIndex];
          inputEl.setSelectionRange(inputEl.value.length, inputEl.value.length);
        }
      } else if (e.key === 'ArrowDown' && !e.shiftKey) {
        e.preventDefault();
        if (historyIndex > 0) {
          historyIndex--;
          inputEl.value = promptHistory[historyIndex];
        } else if (historyIndex === 0) {
          historyIndex = -1;
          inputEl.value = pendingInput;
        }
        inputEl.setSelectionRange(inputEl.value.length, inputEl.value.length);
      }
    });

    // ── Buttons ───────────────────────────────────────────
    stopBtn.addEventListener('click', async () => {
      await fetch('/stop', { method: 'POST' });
    });

    // ── Stuck? / Blocker modal ────────────────────────────
    const stuckBtnEl         = document.getElementById('stuck-btn');
    const interventionModalEl = document.getElementById('intervention-modal');
    const interventionClose  = document.getElementById('intervention-close');
    const interventionMsg    = document.getElementById('intervention-message');
    const interventionFixed  = document.getElementById('intervention-fixed');
    const interventionPause  = document.getElementById('intervention-pause');

    stuckBtnEl.addEventListener('click', () => {
      interventionMsg.value = '';
      interventionModalEl.classList.add('open');
      interventionMsg.focus();
    });
    interventionClose.addEventListener('click', () => interventionModalEl.classList.remove('open'));
    interventionModalEl.addEventListener('click', (e) => {
      if (e.target === interventionModalEl) interventionModalEl.classList.remove('open');
    });

    async function submitIntervention(action) {
      const message = interventionMsg.value.trim();
      if (!message) { interventionMsg.focus(); return; }
      interventionModalEl.classList.remove('open');
      await fetch('/user-intervention', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message, action }),
      });
    }
    interventionFixed.addEventListener('click', () => submitIntervention('fixed'));
    interventionPause.addEventListener('click', () => submitIntervention('pause_goal'));

    document.getElementById('clear-logs-btn').addEventListener('click', () => {
      orchFeedList.innerHTML = '';
    });

    document.getElementById('clear-context-btn').addEventListener('click', async () => {
      await fetch('/clear-cache', { method: 'POST' });
    });

    // ── Interact mode ─────────────────────────────────────
    let interactMode = false;
    const interactBtnEl     = document.getElementById('interact-btn');
    const browserPanelEl    = document.querySelector('.browser-panel');
    const interactCaptureEl = document.getElementById('interact-capture');

    interactBtnEl.addEventListener('click', () => {
      interactMode = !interactMode;
      interactBtnEl.classList.toggle('active', interactMode);
      browserPanelEl.classList.toggle('interact-active', interactMode);
      screenEl.style.cursor = interactMode ? 'crosshair' : 'default';
    });

    async function sendInteract(event) {
      try {
        await fetch('/interact', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(event),
        });
      } catch (_e) {}
    }

    function screenCoords(e) {
      const rect = screenEl.getBoundingClientRect();
      const scaleX = (screenEl.naturalWidth || rect.width) / rect.width;
      const scaleY = (screenEl.naturalHeight || rect.height) / rect.height;
      return {
        x: Math.round((e.clientX - rect.left) * scaleX),
        y: Math.round((e.clientY - rect.top) * scaleY),
      };
    }

    screenEl.addEventListener('click', (e) => {
      if (!interactMode) return;
      const { x, y } = screenCoords(e);
      sendInteract({ type: 'click', x, y, button: 'left' });
    });

    screenEl.addEventListener('contextmenu', (e) => {
      if (!interactMode) return;
      e.preventDefault();
      const { x, y } = screenCoords(e);
      sendInteract({ type: 'click', x, y, button: 'right' });
    });

    screenEl.addEventListener('wheel', (e) => {
      if (!interactMode) return;
      e.preventDefault();
      const { x, y } = screenCoords(e);
      sendInteract({ type: 'scroll', x, y, deltaX: e.deltaX, deltaY: e.deltaY });
    }, { passive: false });

    interactCaptureEl.addEventListener('keydown', (e) => {
      if (!interactMode) return;
      const specialKeys = [
        'Enter','Backspace','Delete','Escape','Tab',
        'ArrowUp','ArrowDown','ArrowLeft','ArrowRight',
        'Home','End','PageUp','PageDown',
        'F1','F2','F3','F4','F5','F6','F7','F8','F9','F10','F11','F12',
      ];
      if (specialKeys.includes(e.key)) {
        e.preventDefault();
        sendInteract({ type: 'key', key: e.key });
      } else if ((e.ctrlKey || e.metaKey) && e.key.length === 1) {
        e.preventDefault();
        sendInteract({ type: 'key', key: (e.ctrlKey ? 'Control+' : 'Meta+') + e.key });
      }
      // printable chars: let through to the 'input' event (handles desktop + mobile IME)
    });

    // 'input' event handles printable chars on both desktop and mobile keyboards
    interactCaptureEl.addEventListener('input', () => {
      if (!interactMode) return;
      const text = interactCaptureEl.value;
      if (text) {
        sendInteract({ type: 'type', text });
        interactCaptureEl.value = '';
      }
    });

    // ── Touch support (mobile) ────────────────────────────
    let _touchStartX = 0, _touchStartY = 0;
    let _touchLastX = 0, _touchLastY = 0;
    let _longPressTimer = null;
    let _touchMoved = false;

    function touchCoords(touch) {
      const rect = screenEl.getBoundingClientRect();
      const scaleX = (screenEl.naturalWidth || rect.width) / rect.width;
      const scaleY = (screenEl.naturalHeight || rect.height) / rect.height;
      return {
        x: Math.round((touch.clientX - rect.left) * scaleX),
        y: Math.round((touch.clientY - rect.top) * scaleY),
      };
    }

    screenEl.addEventListener('touchstart', (e) => {
      if (!interactMode) return;
      e.preventDefault();
      const touch = e.touches[0];
      _touchStartX = _touchLastX = touch.clientX;
      _touchStartY = _touchLastY = touch.clientY;
      _touchMoved = false;
      const capturedTouch = { clientX: touch.clientX, clientY: touch.clientY };
      _longPressTimer = setTimeout(() => {
        _longPressTimer = null;
        const { x, y } = touchCoords(capturedTouch);
        sendInteract({ type: 'click', x, y, button: 'right' });
        if (navigator.vibrate) navigator.vibrate(50);
      }, 600);
    }, { passive: false });

    screenEl.addEventListener('touchmove', (e) => {
      if (!interactMode) return;
      e.preventDefault();
      if (_longPressTimer) { clearTimeout(_longPressTimer); _longPressTimer = null; }
      _touchMoved = true;
      const touch = e.touches[0];
      const deltaX = (_touchLastX - touch.clientX) * 2;
      const deltaY = (_touchLastY - touch.clientY) * 2;
      _touchLastX = touch.clientX;
      _touchLastY = touch.clientY;
      const { x, y } = touchCoords(touch);
      sendInteract({ type: 'scroll', x, y, deltaX, deltaY });
    }, { passive: false });

    screenEl.addEventListener('touchend', (e) => {
      if (!interactMode) return;
      e.preventDefault();
      if (_longPressTimer) {
        clearTimeout(_longPressTimer);
        _longPressTimer = null;
        if (!_touchMoved) {
          const touch = e.changedTouches[0];
          const { x, y } = touchCoords(touch);
          sendInteract({ type: 'click', x, y, button: 'left' });
        }
      }
    }, { passive: false });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && interactMode) {
        interactMode = false;
        interactBtnEl.classList.remove('active');
        browserPanelEl.classList.remove('interact-active');
        screenEl.style.cursor = 'default';
      }
    });

    // ── SSE ───────────────────────────────────────────────
    const es = new EventSource('/events');

    es.addEventListener('session', () => {
      badgeEl.classList.add('visible');
      placeholderEl.querySelector('p').textContent = 'Starting browser...';
    });
    es.addEventListener('screenshot', (e) => {
      placeholderEl.classList.add('hidden');
      screenEl.style.display = 'block';
      screenEl.src = 'data:image/jpeg;base64,' + e.data;
    });
    es.addEventListener('url',      (e) => { urlEl.textContent = e.data; });
    es.addEventListener('taskstart', () => { actionCount = 0; actionNumEl.textContent = '0'; });
    es.addEventListener('toast', (e) => {
      try { const d = JSON.parse(e.data); showToast(d.type, d.message); } catch {}
    });
    es.addEventListener('ready', () => setReady(true));
    es.addEventListener('busy',  () => setReady(false));

    // ── Auto-stuck detection ──────────────────────────────
    const recentLogLines = [];
    const stuckToastEl  = document.getElementById('stuck-toast');
    const stuckToastBtn = document.getElementById('stuck-toast-btn');
    let stuckToastTimer = null;
    let lastStuckAlert  = 0;

    function checkForStuck(msg) {
      recentLogLines.push(msg);
      if (recentLogLines.length > 12) recentLogLines.shift();
      if (recentLogLines.length < 5) return;
      // Count how many of the last 5 messages are identical
      const last5 = recentLogLines.slice(-5);
      const counts = {};
      for (const m of last5) counts[m] = (counts[m] || 0) + 1;
      const maxRepeat = Math.max(...Object.values(counts));
      if (maxRepeat >= 3 && Date.now() - lastStuckAlert > 30000) {
        lastStuckAlert = Date.now();
        stuckToastEl.classList.add('show');
        if (stuckToastTimer) clearTimeout(stuckToastTimer);
        stuckToastTimer = setTimeout(() => stuckToastEl.classList.remove('show'), 15000);
      }
    }
    stuckToastBtn.addEventListener('click', () => {
      stuckToastEl.classList.remove('show');
      interventionMsg.value = '';
      interventionModalEl.classList.add('open');
      interventionMsg.focus();
    });

    es.addEventListener('log',     (e) => { checkForStuck(e.data); });
    es.addEventListener('warn',    (e) => { checkForStuck(e.data); });
    es.addEventListener('error',   (e) => { checkForStuck(e.data); });
    es.onerror = () => {
      dotEl.className = 'status-dot done';
      badgeEl.classList.remove('visible');
      setReady(false);
    };

    // ── Notes modal ───────────────────────────────────────
    const notesModalEl     = document.getElementById('notes-modal');
    const notesBodyEl      = document.getElementById('notes-body');
    const notesEditorEl    = document.getElementById('notes-editor');
    const notesEditorHeading = document.getElementById('notes-editor-heading');
    const noteTitleInput   = document.getElementById('note-title-input');
    const noteContentInput = document.getElementById('note-content-input');
    const noteSaveBtn      = document.getElementById('note-save-btn');
    let editingOriginalId  = null;

    function escHtml(s) {
      return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
    }

    // Auto-resize textarea to fit content
    function autoResize() {
      noteContentInput.style.height = 'auto';
      noteContentInput.style.height = noteContentInput.scrollHeight + 'px';
    }
    noteContentInput.addEventListener('input', autoResize);

    function showEditor(originalId, title, content) {
      editingOriginalId = originalId ?? null;
      notesEditorHeading.textContent = originalId ? 'Editing: ' + (title || 'note') : 'New Note';
      noteTitleInput.value   = title ?? '';
      noteContentInput.value = content ?? '';
      noteSaveBtn.textContent = 'Save';
      noteSaveBtn.disabled = false;
      notesEditorEl.classList.remove('hidden');
      setTimeout(autoResize, 0);
      noteTitleInput.focus();
    }

    function hideEditor() {
      notesEditorEl.classList.add('hidden');
      noteTitleInput.value   = '';
      noteContentInput.value = '';
      noteTitleInput.classList.remove('invalid');
      editingOriginalId = null;
    }

    async function refreshNotes() {
      notesBodyEl.innerHTML = '<p class="notes-empty">Loading\\u2026</p>';
      try {
        const res  = await fetch('/notes');
        const data = await res.json();
        if (!data.length) {
          notesBodyEl.innerHTML = '<p class="notes-empty">No notes yet. The agent saves notes automatically, or click + New to add one.</p>';
          return;
        }
        notesBodyEl.innerHTML = data.map(n =>
          '<div class="note-item">' +
            '<div class="note-header">' +
              '<span class="note-title">' + escHtml(n.title) + '</span>' +
              '<span class="note-date">' + escHtml(n.createdAt) + '</span>' +
              (n.versions && n.versions.length > 0 ? '<span style="font-size:9px;font-weight:700;background:#f3f0ff;color:#5e35b1;border:1px solid #d4cafc;border-radius:8px;padding:1px 5px;flex-shrink:0">v' + (n.versions.length + 1) + '</span>' : '') +
              '<button class="note-edit" data-id="' + escHtml(n.id) + '" data-title="' + escHtml(n.title) + '" data-content="' + escHtml(n.content) + '">Edit</button>' +
              '<button class="note-del" data-id="' + escHtml(n.id) + '" title="Delete note">&#x00D7;</button>' +
            '</div>' +
            '<div class="note-content">' + escHtml(n.content) + '</div>' +
          '</div>'
        ).join('');

        notesBodyEl.querySelectorAll('.note-edit').forEach(btn => {
          btn.addEventListener('click', () => {
            showEditor(btn.dataset.id, btn.dataset.title, btn.dataset.content);
          });
        });

        // Two-step delete: first click arms it (turns red + changes label), second click confirms
        notesBodyEl.querySelectorAll('.note-del').forEach(btn => {
          let armed = false;
          let armTimer = null;
          btn.addEventListener('click', async () => {
            if (!armed) {
              armed = true;
              btn.classList.add('note-del-confirm');
              btn.title = 'Click again to confirm delete';
              armTimer = setTimeout(() => {
                armed = false;
                btn.classList.remove('note-del-confirm');
                btn.title = 'Delete note';
              }, 2500);
              return;
            }
            clearTimeout(armTimer);
            await fetch('/notes/delete', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ id: btn.dataset.id }),
            });
            await refreshNotes();
          });
        });
      } catch (e) {
        notesBodyEl.innerHTML = '<p class="notes-empty">Error loading notes.</p>';
      }
    }

    document.getElementById('notes-new-btn').addEventListener('click', () => showEditor(null, '', ''));
    document.getElementById('note-cancel-btn').addEventListener('click', hideEditor);

    noteSaveBtn.addEventListener('click', async () => {
      const title   = noteTitleInput.value.trim();
      const content = noteContentInput.value.trim();
      if (!title) {
        noteTitleInput.classList.add('invalid');
        noteTitleInput.focus();
        noteTitleInput.addEventListener('input', () => noteTitleInput.classList.remove('invalid'), { once: true });
        return;
      }
      noteSaveBtn.disabled = true;
      noteSaveBtn.textContent = 'Saving\\u2026';
      await fetch('/notes/save', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ originalId: editingOriginalId, title, content }),
      });
      noteSaveBtn.textContent = 'Saved \\u2713';
      setTimeout(async () => { hideEditor(); await refreshNotes(); }, 600);
    });

    // Ctrl/Cmd+Enter saves from textarea
    noteContentInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); noteSaveBtn.click(); }
    });

    document.getElementById('notes-btn').addEventListener('click', async () => {
      notesModalEl.classList.add('open');
      await refreshNotes();
    });

    document.getElementById('notes-close').addEventListener('click', () => {
      hideEditor(); notesModalEl.classList.remove('open');
    });

    notesModalEl.addEventListener('click', (e) => {
      if (e.target === notesModalEl) { hideEditor(); notesModalEl.classList.remove('open'); }
    });

    es.addEventListener('notes-updated', async () => {
      if (notesModalEl.classList.contains('open')) await refreshNotes();
    });

    // ── Scheduled Tasks modal ─────────────────────────────
    const tasksModalEl       = document.getElementById('tasks-modal');
    const tasksBodyEl        = document.getElementById('tasks-body');
    const tasksEditorEl      = document.getElementById('tasks-editor');
    const tasksEditorHeading = document.getElementById('tasks-editor-heading');
    const taskTitleInput     = document.getElementById('task-title-input');
    const taskPromptInput    = document.getElementById('task-prompt-input');
    const taskScheduleInput  = document.getElementById('task-schedule-input');
    const taskSaveBtn        = document.getElementById('task-save-btn');
    const tzInput            = document.getElementById('tz-input');
    const tzSaved            = document.getElementById('tz-saved');
    let taskEditingId        = null;
    let tzSavedTimer         = null;

    function showTaskEditor(originalId, title, prompt, schedule) {
      taskEditingId = originalId ?? null;
      tasksEditorHeading.textContent = originalId ? 'Editing: ' + (title || 'task') : 'New Scheduled Task';
      taskTitleInput.value    = title ?? '';
      taskPromptInput.value   = prompt ?? '';
      taskScheduleInput.value = schedule ?? '';
      taskSaveBtn.textContent = 'Save';
      taskSaveBtn.disabled = false;
      tasksEditorEl.classList.remove('hidden');
      taskTitleInput.focus();
    }

    function hideTaskEditor() {
      tasksEditorEl.classList.add('hidden');
      taskTitleInput.value    = '';
      taskPromptInput.value   = '';
      taskScheduleInput.value = '';
      taskTitleInput.classList.remove('invalid');
      taskScheduleInput.classList.remove('invalid');
      taskEditingId = null;
    }

    async function refreshTasks() {
      tasksBodyEl.innerHTML = '<p class="notes-empty">Loading\\u2026</p>';
      try {
        const res  = await fetch('/tasks');
        const data = await res.json();
        if (!data.length) {
          tasksBodyEl.innerHTML = '<p class="notes-empty">No scheduled tasks yet. Click + New or ask the agent to schedule something.</p>';
          return;
        }
        tasksBodyEl.innerHTML = data.map(t =>
          '<div class="task-item">' +
            '<div class="task-header">' +
              '<span class="task-title">' + escHtml(t.title) + '</span>' +
              '<span class="task-schedule">' + escHtml(t.schedule) + '</span>' +
              '<button class="task-toggle ' + (t.enabled ? 'on' : 'off') + '" data-id="' + escHtml(t.id) + '" data-enabled="' + t.enabled + '">' + (t.enabled ? 'ON' : 'OFF') + '</button>' +
              '<button class="task-edit" data-id="' + escHtml(t.id) + '" data-title="' + escHtml(t.title) + '" data-prompt="' + escHtml(t.prompt) + '" data-schedule="' + escHtml(t.schedule) + '">Edit</button>' +
              '<button class="task-del" data-id="' + escHtml(t.id) + '" title="Delete task">&#x00D7;</button>' +
            '</div>' +
            '<div class="task-body">' + escHtml(t.prompt.length > 120 ? t.prompt.slice(0, 120) + '\\u2026' : t.prompt) + '</div>' +
          '</div>'
        ).join('');

        tasksBodyEl.querySelectorAll('.task-toggle').forEach(btn => {
          btn.addEventListener('click', async () => {
            const newEnabled = btn.dataset.enabled === 'true' ? false : true;
            await fetch('/tasks/toggle', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ id: btn.dataset.id, enabled: newEnabled }),
            });
            await refreshTasks();
          });
        });

        tasksBodyEl.querySelectorAll('.task-edit').forEach(btn => {
          btn.addEventListener('click', () => {
            showTaskEditor(btn.dataset.id, btn.dataset.title, btn.dataset.prompt, btn.dataset.schedule);
          });
        });

        tasksBodyEl.querySelectorAll('.task-del').forEach(btn => {
          let armed = false;
          let armTimer = null;
          btn.addEventListener('click', async () => {
            if (!armed) {
              armed = true;
              btn.classList.add('task-del-confirm');
              btn.title = 'Click again to confirm delete';
              armTimer = setTimeout(() => {
                armed = false;
                btn.classList.remove('task-del-confirm');
                btn.title = 'Delete task';
              }, 2500);
              return;
            }
            clearTimeout(armTimer);
            await fetch('/tasks/delete', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ id: btn.dataset.id }),
            });
            await refreshTasks();
          });
        });
      } catch (_e) {
        tasksBodyEl.innerHTML = '<p class="notes-empty">Error loading tasks.</p>';
      }
    }

    document.getElementById('tasks-new-btn').addEventListener('click', () => showTaskEditor(null, '', '', ''));
    document.getElementById('task-cancel-btn').addEventListener('click', hideTaskEditor);

    taskSaveBtn.addEventListener('click', async () => {
      const title    = taskTitleInput.value.trim();
      const prompt   = taskPromptInput.value.trim();
      const schedule = taskScheduleInput.value.trim();
      if (!title) {
        taskTitleInput.classList.add('invalid');
        taskTitleInput.focus();
        taskTitleInput.addEventListener('input', () => taskTitleInput.classList.remove('invalid'), { once: true });
        return;
      }
      if (!schedule) {
        taskScheduleInput.classList.add('invalid');
        taskScheduleInput.focus();
        taskScheduleInput.addEventListener('input', () => taskScheduleInput.classList.remove('invalid'), { once: true });
        return;
      }
      taskSaveBtn.disabled = true;
      taskSaveBtn.textContent = 'Saving\\u2026';
      await fetch('/tasks/save', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ originalId: taskEditingId, title, prompt, schedule }),
      });
      taskSaveBtn.textContent = 'Saved \\u2713';
      setTimeout(async () => { hideTaskEditor(); await refreshTasks(); }, 600);
    });

    document.getElementById('tasks-btn').addEventListener('click', async () => {
      tasksModalEl.classList.add('open');
      // Load current timezone
      try {
        const res = await fetch('/timezone');
        const { tz } = await res.json();
        tzInput.value = tz || '';
      } catch (_e) {}
      await refreshTasks();
    });

    document.getElementById('tasks-close').addEventListener('click', () => {
      hideTaskEditor(); tasksModalEl.classList.remove('open');
    });

    tasksModalEl.addEventListener('click', (e) => {
      if (e.target === tasksModalEl) { hideTaskEditor(); tasksModalEl.classList.remove('open'); }
    });

    es.addEventListener('tasks-updated', async () => {
      if (tasksModalEl.classList.contains('open')) await refreshTasks();
    });

    tzInput.addEventListener('change', async () => {
      const tz = tzInput.value.trim();
      if (!tz) return;
      try {
        await fetch('/timezone', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ tz }),
        });
        if (tzSavedTimer) clearTimeout(tzSavedTimer);
        tzSaved.classList.add('show');
        tzSavedTimer = setTimeout(() => tzSaved.classList.remove('show'), 2000);
      } catch (_e) {}
    });

    // ── Always Remember ───────────────────────────────────
    const arHeader = document.getElementById('always-remember-header');
    const arBody   = document.getElementById('always-remember-body');
    const arToggle = document.getElementById('always-remember-toggle');
    const arInput  = document.getElementById('always-remember-input');
    let arSaveTimer = null;

    fetch('/always-remember').then(r => r.json()).then(({ text }) => {
      arInput.value = text || '';
      if (arInput.value.trim()) {
        arBody.classList.add('open');
        arToggle.classList.add('open');
      }
    }).catch(() => {});

    arHeader.addEventListener('click', () => {
      const open = arBody.classList.toggle('open');
      arToggle.classList.toggle('open', open);
      if (open) setTimeout(() => arInput.focus(), 50);
    });

    arInput.addEventListener('input', () => {
      if (arSaveTimer) clearTimeout(arSaveTimer);
      arSaveTimer = setTimeout(() => {
        fetch('/always-remember', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: arInput.value }),
        }).catch(() => {});
      }, 600);
    });

    // ── Orchestrator badge + pause toggle ────────────────
    const orchBadgeEl   = document.getElementById('orchestrator-badge');
    const orchPauseBtn  = document.getElementById('orch-pause-btn');
    let orchPaused      = false;

    function setOrchPaused(paused) {
      orchPaused = paused;
      orchPauseBtn.textContent = paused ? '▶ Resume' : '⏸ Pause';
      orchPauseBtn.classList.toggle('paused', paused);
      orchPauseBtn.title = paused ? 'Resume the orchestrator loop' : 'Pause the orchestrator loop';
    }

    orchPauseBtn.addEventListener('click', async () => {
      const next = !orchPaused;
      try {
        await fetch('/orchestrator-pause', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ paused: next }),
        });
        setOrchPaused(next);
      } catch (_e) {}
    });

    es.addEventListener('orchestrator-paused', (e) => {
      try { setOrchPaused(JSON.parse(e.data).paused); } catch (_e) {}
    });

    es.addEventListener('orchestrator-status', (e) => {
      try {
        const d = JSON.parse(e.data);
        if (d.connected) {
          orchBadgeEl.className = 'orchestrator-badge connected';
          orchBadgeEl.title = d.reasoning
            ? 'Orchestrator: ' + d.reasoning.slice(0, 120) + (d.currentGoal ? ' | Goal: ' + d.currentGoal : '')
            : 'Orchestrator agent is connected';
          orchPauseBtn.style.display = 'inline-block';
          if (d.reasoning) addOrchFeedLine(d.reasoning);
        } else {
          orchBadgeEl.className = 'orchestrator-badge disconnected';
          orchBadgeEl.title = 'Orchestrator agent disconnected';
          orchPauseBtn.style.display = 'none';
        }
      } catch (_e) {}
    });

    // ── Orchestrator decision log ─────────────────────────
    const orchLogBtn    = document.getElementById('orch-log-btn');
    const orchLogModal  = document.getElementById('orch-log-modal');
    const orchLogClose  = document.getElementById('orch-log-close');
    const orchLogBody   = document.getElementById('orch-log-body');

    async function refreshOrchLog() {
      try {
        const data = await fetch('/orchestrator-decisions').then(r => r.json());
        if (!data.length) {
          orchLogBody.innerHTML = '<p style="color:#bbb;text-align:center;margin:20px 0">No decisions recorded yet.</p>';
          return;
        }
        orchLogBody.innerHTML = data.map(d =>
          '<div class="orch-log-entry">' +
            '<div style="display:flex;justify-content:space-between;margin-bottom:3px">' +
              '<span class="olg">' + escHtml(d.goalTitle || '—') + '</span>' +
              '<span class="olt">' + escHtml((d.timestamp||'').slice(11,19)) + '</span>' +
            '</div>' +
            '<div class="olr">Reasoning: ' + escHtml((d.reasoning||'').slice(0,120)) + '</div>' +
            '<div class="olx">→ ' + escHtml((d.task||'').slice(0,150)) + '</div>' +
          '</div>'
        ).join('');
      } catch (_e) {}
    }

    orchLogBtn.addEventListener('click', async () => {
      await refreshOrchLog();
      orchLogModal.classList.add('open');
    });
    orchLogClose.addEventListener('click', () => orchLogModal.classList.remove('open'));
    orchLogModal.addEventListener('click', (e) => {
      if (e.target === orchLogModal) orchLogModal.classList.remove('open');
    });
    es.addEventListener('orchestrator-decision', async () => {
      if (orchLogModal.classList.contains('open')) await refreshOrchLog();
    });

    // ── Goals modal ───────────────────────────────────────
    const goalsModalEl     = document.getElementById('goals-modal');
    const goalsBodyEl      = document.getElementById('goals-body');
    const goalsEditorEl    = document.getElementById('goals-editor');
    const goalsEditorHeading = document.getElementById('goals-editor-heading');
    const goalTitleInput   = document.getElementById('goal-title-input');
    const goalDescInput    = document.getElementById('goal-desc-input');
    const goalPriorityInput = document.getElementById('goal-priority-input');
    const goalPriorityVal  = document.getElementById('goal-priority-val');
    const goalSaveBtn      = document.getElementById('goal-save-btn');
    let goalEditingId      = null;
    let goalsFilter        = 'active';

    goalPriorityInput.addEventListener('input', () => {
      goalPriorityVal.textContent = goalPriorityInput.value;
    });

    function showGoalEditor(originalId, title, desc, priority) {
      goalEditingId = originalId ?? null;
      goalsEditorHeading.textContent = originalId ? 'Editing: ' + (title || 'goal') : 'New Goal';
      goalTitleInput.value   = title ?? '';
      goalDescInput.value    = desc ?? '';
      goalPriorityInput.value = String(priority ?? 3);
      goalPriorityVal.textContent = String(priority ?? 3);
      goalSaveBtn.textContent = 'Save';
      goalSaveBtn.disabled = false;
      goalsEditorEl.classList.remove('hidden');
      goalTitleInput.focus();
    }

    function hideGoalEditor() {
      goalsEditorEl.classList.add('hidden');
      goalTitleInput.value  = '';
      goalDescInput.value   = '';
      goalPriorityInput.value = '3';
      goalPriorityVal.textContent = '3';
      goalTitleInput.classList.remove('invalid');
      goalEditingId = null;
    }

    function priorityClass(p) {
      return 'p' + Math.min(5, Math.max(1, Math.round(p)));
    }

    async function refreshGoals() {
      goalsBodyEl.innerHTML = '<p class="notes-empty">Loading\\u2026</p>';
      try {
        const res  = await fetch('/goals');
        const all  = await res.json();
        const data = goalsFilter === 'all' ? all : all.filter(g => g.status === goalsFilter);
        if (!data.length) {
          goalsBodyEl.innerHTML = '<p class="notes-empty">No ' + (goalsFilter === 'all' ? '' : goalsFilter + ' ') + 'goals yet.</p>';
          return;
        }
        const sorted = [...data].sort((a, b) => b.priority - a.priority);
        goalsBodyEl.innerHTML = sorted.map(g => {
          const completedSteps = (g.steps || []).filter(s => s.completed).length;
          const totalSteps = (g.steps || []).length;
          const historyCount = (g.history || []).length;
          // Compute consecutive failures
          let consecFails = 0;
          const attempts = (g.attempts || []);
          for (let i = attempts.length - 1; i >= 0; i--) {
            if (!attempts[i].success) consecFails++;
            else break;
          }
          const failBadge = consecFails >= 2
            ? '<span style="font-size:9px;font-weight:700;background:#ffebee;color:#c62828;border:1px solid #ef9a9a;border-radius:8px;padding:1px 5px;flex-shrink:0" title="' + consecFails + ' consecutive failures">' + consecFails + ' fails</span>'
            : '';
          return '<div class="goal-item">' +
            '<div class="goal-header">' +
              '<span class="goal-priority ' + priorityClass(g.priority) + '">P' + g.priority + '</span>' +
              '<span class="goal-title">' + escHtml(g.title) + '</span>' +
              failBadge +
              (g.schedule ? '<span style="font-size:9px;font-weight:700;background:#e3f2fd;color:#1565c0;border:1px solid #90caf9;border-radius:8px;padding:1px 5px;flex-shrink:0" title="' + escHtml(g.schedule) + '">⏰</span>' : '') +
              (g.activationCondition ? '<span style="font-size:9px;font-weight:700;background:#fff3e0;color:#bf6000;border:1px solid #ffe082;border-radius:8px;padding:1px 5px;flex-shrink:0" title="Condition: ' + escHtml(g.activationCondition.type) + ' → ' + escHtml(g.activationCondition.target) + '">⚡</span>' : '') +
              '<span class="goal-status ' + escHtml(g.status) + '">' + escHtml(g.status) + '</span>' +
              (g.status !== 'completed' ? '<button class="goal-complete-btn" data-id="' + escHtml(g.id) + '" title="Mark as completed">\\u2713</button>' : '') +
              '<button class="goal-edit" data-id="' + escHtml(g.id) + '" data-title="' + escHtml(g.title) + '" data-desc="' + escHtml(g.description || '') + '" data-priority="' + g.priority + '">Edit</button>' +
              '<button class="goal-del" data-id="' + escHtml(g.id) + '" title="Delete goal">&#x00D7;</button>' +
            '</div>' +
            '<div class="goal-body">' +
              escHtml(g.description || '') +
              (totalSteps > 0 ? '<div style="margin-top:5px;font-size:10px;color:#888">' +
                '<div style="display:flex;align-items:center;gap:6px">' +
                  '<div style="flex:1;height:4px;background:#e8e8e8;border-radius:2px;overflow:hidden">' +
                    '<div style="height:100%;background:#5c35cc;width:' + Math.round(completedSteps/totalSteps*100) + '%"></div>' +
                  '</div>' +
                  '<span>' + completedSteps + '/' + totalSteps + ' steps</span>' +
                '</div>' +
              '</div>' : '') +
              (g.progress ? '<div class="goal-progress">Progress: ' + escHtml(g.progress.slice(0, 200)) + '</div>' : '') +
              (historyCount > 0 ? '<button class="goal-history-btn" data-id="' + escHtml(g.id) + '" style="margin-top:4px;font-size:10px;background:none;border:none;color:#aaa;cursor:pointer;padding:0;text-decoration:underline">' + historyCount + ' events</button>' +
                '<div class="goal-history-panel" id="hist-' + escHtml(g.id) + '" style="display:none;margin-top:4px;font-size:10px;color:#777;max-height:120px;overflow-y:auto">' +
                  (g.history || []).slice(-10).reverse().map(e =>
                    '<div style="padding:2px 0;border-bottom:1px solid #f0f0f0">' +
                      '<span style="color:#bbb">' + escHtml((e.timestamp||'').slice(0,16)) + '</span> ' +
                      '<strong>' + escHtml(e.event||'') + '</strong>: ' + escHtml((e.details||'').slice(0,80)) +
                    '</div>'
                  ).join('') +
                '</div>'
              : '') +
            '</div>' +
          '</div>';
        }).join('');

        goalsBodyEl.querySelectorAll('.goal-edit').forEach(btn => {
          btn.addEventListener('click', () => {
            showGoalEditor(btn.dataset.id, btn.dataset.title, btn.dataset.desc, parseInt(btn.dataset.priority));
          });
        });

        goalsBodyEl.querySelectorAll('.goal-complete-btn').forEach(btn => {
          btn.addEventListener('click', async () => {
            await fetch('/goals/complete', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ id: btn.dataset.id }),
            });
            await refreshGoals();
          });
        });

        goalsBodyEl.querySelectorAll('.goal-history-btn').forEach(btn => {
          btn.addEventListener('click', () => {
            const panel = document.getElementById('hist-' + btn.dataset.id);
            if (panel) {
              const open = panel.style.display === 'none';
              panel.style.display = open ? 'block' : 'none';
              btn.textContent = open
                ? btn.textContent.replace('events', 'events ▲')
                : btn.textContent.replace(' ▲', '');
            }
          });
        });

        goalsBodyEl.querySelectorAll('.goal-del').forEach(btn => {
          let armed = false;
          let armTimer = null;
          btn.addEventListener('click', async () => {
            if (!armed) {
              armed = true;
              btn.classList.add('goal-del-confirm');
              btn.title = 'Click again to confirm delete';
              armTimer = setTimeout(() => {
                armed = false;
                btn.classList.remove('goal-del-confirm');
                btn.title = 'Delete goal';
              }, 2500);
              return;
            }
            clearTimeout(armTimer);
            await fetch('/goals/delete', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ id: btn.dataset.id }),
            });
            await refreshGoals();
          });
        });
      } catch (_e) {
        goalsBodyEl.innerHTML = '<p class="notes-empty">Error loading goals.</p>';
      }
    }

    document.getElementById('goals-new-btn').addEventListener('click', () => showGoalEditor(null, '', '', 3));
    document.getElementById('goal-cancel-btn').addEventListener('click', hideGoalEditor);

    goalSaveBtn.addEventListener('click', async () => {
      const title = goalTitleInput.value.trim();
      const desc  = goalDescInput.value.trim();
      const priority = parseInt(goalPriorityInput.value);
      if (!title) {
        goalTitleInput.classList.add('invalid');
        goalTitleInput.focus();
        goalTitleInput.addEventListener('input', () => goalTitleInput.classList.remove('invalid'), { once: true });
        return;
      }
      goalSaveBtn.disabled = true;
      goalSaveBtn.textContent = 'Saving\\u2026';
      const body = goalEditingId ? { id: goalEditingId, title, description: desc, priority } : { title, description: desc, priority };
      await fetch('/goals/save', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      goalSaveBtn.textContent = 'Saved \\u2713';
      setTimeout(async () => { hideGoalEditor(); await refreshGoals(); }, 600);
    });

    document.getElementById('goals-btn').addEventListener('click', async () => {
      goalsModalEl.classList.add('open');
      await refreshGoals();
    });

    document.getElementById('goals-close').addEventListener('click', () => {
      hideGoalEditor(); goalsModalEl.classList.remove('open');
    });

    goalsModalEl.addEventListener('click', (e) => {
      if (e.target === goalsModalEl) { hideGoalEditor(); goalsModalEl.classList.remove('open'); }
    });

    document.querySelectorAll('.goals-tab').forEach(tab => {
      tab.addEventListener('click', async () => {
        document.querySelectorAll('.goals-tab').forEach(t => t.classList.remove('active'));
        tab.classList.add('active');
        goalsFilter = tab.dataset.filter;
        await refreshGoals();
      });
    });

    es.addEventListener('goals-updated', async () => {
      if (goalsModalEl.classList.contains('open')) await refreshGoals();
    });

    // ── Profiles modal ─────────────────────────────────────
    const profilesModal = document.getElementById('profiles-modal');
    const profilesList  = document.getElementById('profiles-list');
    const profileBadge  = document.getElementById('profile-badge');
    let _currentProfileId = '';

    async function refreshProfiles() {
      const [profiles, current] = await Promise.all([
        fetch('/profiles').then(r => r.json()),
        fetch('/profiles/current').then(r => r.json()),
      ]);
      _currentProfileId = current.id;
      profileBadge.textContent = current.name;
      if (!profiles.length) {
        profilesList.innerHTML = '<p style="color:#bbb;text-align:center;padding:20px;font-size:12px">No saved profiles yet.</p>';
        return;
      }
      profilesList.innerHTML = profiles.map(p => \`
        <div class="profile-item \${p.id === _currentProfileId ? 'current' : ''}" data-id="\${p.id}">
          \${p.id === _currentProfileId ? '<span class="profile-current-dot"></span>' : '<span style="width:7px;flex-shrink:0"></span>'}
          <span class="profile-name">\${p.name}</span>
          <button class="profile-rename-btn" data-id="\${p.id}" title="Rename">✎</button>
          \${p.id !== _currentProfileId ? \`<button class="profile-del-btn" data-id="\${p.id}" title="Delete">✕</button>\` : ''}
        </div>
      \`).join('');
      profilesList.querySelectorAll('.profile-item').forEach(item => {
        item.addEventListener('click', async (e) => {
          if (e.target.closest('.profile-rename-btn, .profile-del-btn')) return;
          const id = item.dataset.id;
          if (id === _currentProfileId) return;
          item.style.opacity = '0.5';
          await fetch('/profiles/switch', { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({ id }) });
          await refreshProfiles();
        });
      });
      profilesList.querySelectorAll('.profile-rename-btn').forEach(btn => {
        btn.addEventListener('click', async (e) => {
          e.stopPropagation();
          const id = btn.dataset.id;
          const cur = profiles.find(p => p.id === id);
          const name = prompt('Rename profile:', cur?.name ?? '');
          if (!name || !name.trim()) return;
          await fetch('/profiles/rename', { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({ id, name: name.trim() }) });
          await refreshProfiles();
        });
      });
      profilesList.querySelectorAll('.profile-del-btn').forEach(btn => {
        btn.addEventListener('click', async (e) => {
          e.stopPropagation();
          if (!confirm('Delete this profile? This cannot be undone.')) return;
          await fetch('/profiles/delete', { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({ id: btn.dataset.id }) });
          await refreshProfiles();
        });
      });
    }

    async function createProfile(copy) {
      const nameInput = document.getElementById('profile-new-name');
      const name = nameInput.value.trim();
      if (!name) { nameInput.focus(); nameInput.style.borderColor = '#c00'; setTimeout(() => nameInput.style.borderColor = '', 1200); return; }
      await fetch('/profiles/create', { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({ name, copy }) });
      nameInput.value = '';
      await refreshProfiles();
    }

    document.getElementById('profiles-btn').addEventListener('click', async () => {
      profilesModal.classList.add('open');
      await refreshProfiles();
    });
    profileBadge.addEventListener('click', async () => {
      profilesModal.classList.add('open');
      await refreshProfiles();
    });
    document.getElementById('profiles-close').addEventListener('click', () => profilesModal.classList.remove('open'));
    profilesModal.addEventListener('click', e => { if (e.target === profilesModal) profilesModal.classList.remove('open'); });
    document.getElementById('profile-create-btn').addEventListener('click', () => createProfile(false));
    document.getElementById('profile-fork-btn').addEventListener('click', () => createProfile(true));
    document.getElementById('profile-new-name').addEventListener('keydown', e => { if (e.key === 'Enter') createProfile(false); });

    es.addEventListener('profile-switched', async (e) => {
      const data = JSON.parse(e.data);
      profileBadge.textContent = data.name;
      _currentProfileId = data.id;
      if (profilesModal.classList.contains('open')) await refreshProfiles();
    });

    // Init profile badge
    fetch('/profiles/current').then(r => r.json()).then(c => { profileBadge.textContent = c.name; _currentProfileId = c.id; }).catch(() => {});
  </script>
</body>
</html>`;


export function uiNotesUpdated() {
  logEmitter.emit("event", { type: "notes-updated", data: "" });
}

export function uiTasksUpdated() {
  logEmitter.emit("event", { type: "tasks-updated", data: "" });
}

export function uiGoalsUpdated() {
  logEmitter.emit("event", { type: "goals-updated", data: "" });
}

export function uiDownloadsUpdated() {
  logEmitter.emit("event", { type: "downloads-updated", data: "" });
}

export function uiProfileSwitched(id: string, name: string) {
  logEmitter.emit("event", { type: "profile-switched", data: JSON.stringify({ id, name }) });
}

export function uiOrchestratorStatus(connected: boolean, reasoning?: string, currentGoal?: string) {
  _orchestratorConnected = connected;
  _orchestratorReasoning = reasoning ?? "";
  _orchestratorCurrentGoal = currentGoal ?? "";
  logEmitter.emit("event", { type: "orchestrator-status", data: JSON.stringify({ connected, reasoning: reasoning ?? "", currentGoal: currentGoal ?? "" }) });
}

export function setAgentReady(ready: boolean) {
  _agentReady = ready;
  logEmitter.emit("event", { type: ready ? "ready" : "busy", data: "" });
}

export function startUIServer(preferredPort = 3000): Promise<void> {
  return new Promise((resolve, reject) => {
    const clients: http.ServerResponse[] = [];

    const server = http.createServer((req, res) => {
      if (req.url === "/events") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
        });
        res.write(": connected\n\n");
        if (_sessionStarted) res.write(`event: session\ndata: local\n\n`);
        if (_lastUrl) res.write(`event: url\ndata: ${_lastUrl}\n\n`);
        if (_lastScreenshot) res.write(`event: screenshot\ndata: ${_lastScreenshot}\n\n`);
        res.write(`event: ${_agentReady ? "ready" : "busy"}\ndata:\n\n`);

        clients.push(res);
        req.on("close", () => {
          const idx = clients.indexOf(res);
          if (idx !== -1) clients.splice(idx, 1);
        });
        return;
      }

      if (req.method === "POST" && req.url === "/prompt") {
        let body = "";
        let bodySize = 0;
        req.on("data", (chunk: Buffer) => {
          bodySize += chunk.length;
          if (bodySize > 10240) { res.writeHead(413); res.end(); return; }
          body += chunk;
        });
        req.on("end", () => {
          if (res.writableEnded) return;
          try {
            const { prompt, alwaysRemember = "" } = JSON.parse(body) as { prompt: string; alwaysRemember?: string };
            if (prompt && _promptCallback) {
              _promptCallback(prompt, alwaysRemember);
            }
          } catch {
            // ignore malformed body
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end('{"ok":true}');
        });
        return;
      }

      if (req.method === "POST" && req.url === "/stop") {
        logEmitter.emit("event", { type: "user_stopped", data: "" });
        if (_stopCallback) _stopCallback();
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end('{"ok":true}');
        return;
      }

      if (req.method === "POST" && req.url === "/user-intervention") {
        let body = "";
        req.on("data", (chunk: Buffer) => { body += chunk; });
        req.on("end", () => {
          try {
            const { message, action } = JSON.parse(body) as { message: string; action: "fixed" | "pause_goal" };
            if (message && (action === "fixed" || action === "pause_goal")) {
              _pendingIntervention = { message, action };
              logEmitter.emit("event", { type: "user_intervention", data: JSON.stringify({ message, action }) });
            }
          } catch { /* ignore malformed */ }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end('{"ok":true}');
        });
        return;
      }

      if (req.method === "GET" && req.url === "/user-intervention") {
        const intervention = _pendingIntervention;
        _pendingIntervention = null; // consume once
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ intervention }));
        return;
      }

      if (req.method === "GET" && req.url === "/notes") {
        const notes = _getNotesCallback ? _getNotesCallback() : [];
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(notes));
        return;
      }

      if (req.method === "POST" && req.url === "/notes/delete") {
        let body = "";
        req.on("data", (chunk: Buffer) => { body += chunk; });
        req.on("end", () => {
          try {
            const { id } = JSON.parse(body) as { id: string };
            if (id && _deleteNoteCallback) _deleteNoteCallback(id);
          } catch { /* ignore malformed */ }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end('{"ok":true}');
        });
        return;
      }

      if (req.method === "POST" && req.url === "/notes/save") {
        let body = "";
        req.on("data", (chunk: Buffer) => { body += chunk; });
        req.on("end", () => {
          try {
            const { originalId, title, content } = JSON.parse(body) as { originalId?: string; title: string; content: string };
            if (title && _saveNoteCallback) _saveNoteCallback(originalId ?? null, title, content);
          } catch { /* ignore malformed */ }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end('{"ok":true}');
        });
        return;
      }

      if (req.method === "GET" && req.url === "/always-remember") {
        const text = _getAlwaysRememberCallback ? _getAlwaysRememberCallback() : "";
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ text }));
        return;
      }

      if (req.method === "POST" && req.url === "/always-remember") {
        let body = "";
        req.on("data", (chunk: Buffer) => { body += chunk; });
        req.on("end", () => {
          try {
            const { text } = JSON.parse(body) as { text: string };
            if (_setAlwaysRememberCallback) _setAlwaysRememberCallback(text ?? "");
          } catch { /* ignore malformed */ }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end('{"ok":true}');
        });
        return;
      }

      if (req.method === "POST" && req.url === "/interact") {
        let body = "";
        let bodySize = 0;
        req.on("data", (chunk: Buffer) => {
          bodySize += chunk.length;
          if (bodySize > 4096) { res.writeHead(413); res.end(); return; }
          body += chunk;
        });
        req.on("end", () => {
          if (res.writableEnded) return;
          try {
            const event = JSON.parse(body) as InteractEvent;
            if (_interactCallback) _interactCallback(event);
          } catch { /* ignore malformed */ }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end('{"ok":true}');
        });
        return;
      }

      if (req.method === "GET" && req.url === "/tasks") {
        const tasks = _getTasksCallback ? _getTasksCallback() : [];
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(tasks));
        return;
      }

      if (req.method === "POST" && req.url === "/tasks/delete") {
        let body = "";
        req.on("data", (chunk: Buffer) => { body += chunk; });
        req.on("end", () => {
          try {
            const { id } = JSON.parse(body) as { id: string };
            if (id && _deleteTaskCallback) _deleteTaskCallback(id);
          } catch { /* ignore malformed */ }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end('{"ok":true}');
        });
        return;
      }

      if (req.method === "POST" && req.url === "/tasks/save") {
        let body = "";
        req.on("data", (chunk: Buffer) => { body += chunk; });
        req.on("end", () => {
          try {
            const { originalId, title, prompt, schedule } = JSON.parse(body) as { originalId?: string; title: string; prompt: string; schedule: string };
            if (title && schedule && _saveTaskCallback) _saveTaskCallback(originalId ?? null, title, prompt ?? "", schedule);
          } catch { /* ignore malformed */ }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end('{"ok":true}');
        });
        return;
      }

      if (req.method === "POST" && req.url === "/tasks/toggle") {
        let body = "";
        req.on("data", (chunk: Buffer) => { body += chunk; });
        req.on("end", () => {
          try {
            const { id, enabled } = JSON.parse(body) as { id: string; enabled: boolean };
            if (id && _toggleTaskCallback) _toggleTaskCallback(id, enabled);
          } catch { /* ignore malformed */ }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end('{"ok":true}');
        });
        return;
      }

      if (req.method === "GET" && req.url === "/timezone") {
        const tz = _getTimezoneCallback ? _getTimezoneCallback() : "UTC";
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ tz }));
        return;
      }

      if (req.method === "POST" && req.url === "/timezone") {
        let body = "";
        req.on("data", (chunk: Buffer) => { body += chunk; });
        req.on("end", () => {
          try {
            const { tz } = JSON.parse(body) as { tz: string };
            if (tz && _setTimezoneCallback) _setTimezoneCallback(tz);
          } catch { /* ignore malformed */ }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end('{"ok":true}');
        });
        return;
      }

      if (req.method === "GET" && req.url === "/status") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ busy: !_agentReady }));
        return;
      }

      if (req.method === "POST" && req.url === "/orchestrator-heartbeat") {
        let body = "";
        req.on("data", (chunk: Buffer) => { body += chunk; });
        req.on("end", () => {
          try {
            const { reasoning, currentGoal } = JSON.parse(body) as { reasoning?: string; currentGoal?: string };
            _orchestratorLastHeartbeat = Date.now();
            const wasConnected = _orchestratorConnected;
            _orchestratorConnected = true;
            _orchestratorReasoning = reasoning ?? _orchestratorReasoning;
            _orchestratorCurrentGoal = currentGoal ?? _orchestratorCurrentGoal;
            if (!wasConnected || reasoning !== undefined || currentGoal !== undefined) {
              logEmitter.emit("event", { type: "orchestrator-status", data: JSON.stringify({ connected: true, reasoning: _orchestratorReasoning, currentGoal: _orchestratorCurrentGoal }) });
            }
          } catch { /* ignore malformed */ }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end('{"ok":true}');
        });
        return;
      }

      if (req.method === "GET" && req.url === "/orchestrator-paused") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ paused: _orchestratorPaused }));
        return;
      }

      if (req.method === "POST" && req.url === "/orchestrator-pause") {
        let body = "";
        req.on("data", (chunk: Buffer) => { body += chunk; });
        req.on("end", () => {
          try {
            const parsed = JSON.parse(body) as { paused?: boolean };
            _orchestratorPaused = parsed.paused !== undefined ? parsed.paused : !_orchestratorPaused;
          } catch {
            _orchestratorPaused = !_orchestratorPaused;
          }
          logEmitter.emit("event", { type: "orchestrator-paused", data: JSON.stringify({ paused: _orchestratorPaused }) });
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ paused: _orchestratorPaused }));
        });
        return;
      }

      if (req.method === "POST" && req.url === "/orchestrator-decision") {
        let body = "";
        req.on("data", (chunk: Buffer) => { body += chunk; });
        req.on("end", () => {
          try {
            const entry = JSON.parse(body) as OrchestratorDecisionEntry;
            if (entry.task) {
              _orchestratorDecisions.push({ ...entry, timestamp: new Date().toISOString() });
              if (_orchestratorDecisions.length > 20) _orchestratorDecisions.shift();
              logEmitter.emit("event", { type: "orchestrator-decision", data: JSON.stringify(entry) });
            }
          } catch { /* ignore malformed */ }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end('{"ok":true}');
        });
        return;
      }

      if (req.method === "GET" && req.url === "/orchestrator-decisions") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify([..._orchestratorDecisions].reverse()));
        return;
      }

      if (req.method === "GET" && req.url === "/goals") {
        const goals = _getGoalsCallback ? _getGoalsCallback() : [];
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(goals));
        return;
      }

      if (req.method === "POST" && req.url === "/goals/save") {
        let body = "";
        req.on("data", (chunk: Buffer) => { body += chunk; });
        req.on("end", () => {
          try {
            const partial = JSON.parse(body) as Partial<import("./memory.js").Goal> & { title: string };
            if (partial.title && _saveGoalCallback) _saveGoalCallback(partial);
          } catch { /* ignore malformed */ }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end('{"ok":true}');
        });
        return;
      }

      if (req.method === "POST" && req.url === "/goals/delete") {
        let body = "";
        req.on("data", (chunk: Buffer) => { body += chunk; });
        req.on("end", () => {
          try {
            const { id } = JSON.parse(body) as { id: string };
            if (id && _deleteGoalCallback) _deleteGoalCallback(id);
          } catch { /* ignore malformed */ }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end('{"ok":true}');
        });
        return;
      }

      if (req.method === "POST" && req.url === "/goals/toggle") {
        let body = "";
        req.on("data", (chunk: Buffer) => { body += chunk; });
        req.on("end", () => {
          try {
            const { id } = JSON.parse(body) as { id: string };
            if (id && _toggleGoalCallback) _toggleGoalCallback(id);
          } catch { /* ignore malformed */ }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end('{"ok":true}');
        });
        return;
      }

      if (req.method === "GET" && req.url === "/goals/due") {
        const due = _getDueGoalsCallback ? _getDueGoalsCallback() : [];
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(due));
        return;
      }

      if (req.method === "GET" && req.url === "/goals/conditions") {
        const ids = _checkGoalConditionsCallback ? _checkGoalConditionsCallback() : [];
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(ids));
        return;
      }

      if (req.method === "POST" && req.url === "/notes/embed") {
        let body = "";
        req.on("data", (chunk: Buffer) => { body += chunk; });
        req.on("end", () => {
          try {
            const { id, embedding } = JSON.parse(body) as { id: string; embedding: number[] };
            if (id && Array.isArray(embedding) && _setNoteEmbeddingCallback) _setNoteEmbeddingCallback(id, embedding);
          } catch { /* ignore malformed */ }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end('{"ok":true}');
        });
        return;
      }

      if (req.method === "GET" && req.url?.match(/^\/goals\/[^/]+\/history$/)) {
        const id = req.url.split("/")[2];
        const goals = _getGoalsCallback ? _getGoalsCallback() : [];
        const goal = goals.find((g) => g.id === id);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(goal?.history ?? []));
        return;
      }

      if (req.method === "GET" && req.url?.match(/^\/goals\/[^/]+\/steps$/)) {
        const id = req.url.split("/")[2];
        const goals = _getGoalsCallback ? _getGoalsCallback() : [];
        const goal = goals.find((g) => g.id === id);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(goal?.steps ?? []));
        return;
      }

      if (req.method === "GET" && req.url?.match(/^\/notes\/[^/]+\/versions$/)) {
        const id = req.url.split("/")[2];
        const notes = _getNotesCallback ? _getNotesCallback() : [];
        const note = notes.find((n) => n.id === id);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(note?.versions ?? []));
        return;
      }

      if (req.method === "POST" && req.url === "/goals/complete") {
        let body = "";
        req.on("data", (chunk: Buffer) => { body += chunk; });
        req.on("end", () => {
          try {
            const { id } = JSON.parse(body) as { id: string };
            if (id && _completeGoalCallback) _completeGoalCallback(id);
          } catch { /* ignore malformed */ }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end('{"ok":true}');
        });
        return;
      }

      if (req.method === "POST" && req.url === "/clear-cache") {
        const respond = () => {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end('{"ok":true}');
        };
        if (_clearCacheCallback) {
          _clearCacheCallback().then(respond).catch(respond);
        } else {
          respond();
        }
        return;
      }

      if (req.method === "GET" && req.url === "/manifest.json") {
        res.writeHead(200, { "Content-Type": "application/manifest+json" });
        res.end(_MANIFEST);
        return;
      }

      if (req.method === "GET" && req.url === "/sw.js") {
        res.writeHead(200, { "Content-Type": "text/javascript" });
        res.end(_SW_JS);
        return;
      }

      if (req.method === "GET" && req.url === "/icon-192.png") {
        res.writeHead(200, { "Content-Type": "image/png" });
        res.end(_ICON_192);
        return;
      }

      if (req.method === "GET" && req.url === "/icon-512.png") {
        res.writeHead(200, { "Content-Type": "image/png" });
        res.end(_ICON_512);
        return;
      }

      if (req.method === "GET" && req.url === "/screenshot-mobile.png") {
        res.writeHead(200, { "Content-Type": "image/png" });
        res.end(_SCREENSHOT_MOBILE);
        return;
      }

      if (req.method === "GET" && req.url === "/screenshot-desktop.png") {
        res.writeHead(200, { "Content-Type": "image/png" });
        res.end(_SCREENSHOT_DESKTOP);
        return;
      }

      if (req.method === "GET" && req.url === "/downloads") {
        const downloads = _getDownloadsCallback ? _getDownloadsCallback() : [];
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(downloads));
        return;
      }

      if (req.method === "POST" && req.url === "/downloads/delete") {
        let body = "";
        req.on("data", (chunk: Buffer) => { body += chunk; });
        req.on("end", () => {
          try {
            const { id } = JSON.parse(body) as { id: string };
            if (id && _deleteDownloadCallback) _deleteDownloadCallback(id);
          } catch { /* ignore malformed */ }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end('{"ok":true}');
        });
        return;
      }

      if (req.method === "GET" && req.url === "/profiles") {
        const profiles = _listProfilesCallback ? _listProfilesCallback() : [];
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(profiles));
        return;
      }

      if (req.method === "GET" && req.url === "/profiles/current") {
        const current = _getCurrentProfileCallback ? _getCurrentProfileCallback() : { id: "default", name: "Default" };
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(current));
        return;
      }

      if (req.method === "POST" && req.url === "/profiles/create") {
        let body = "";
        req.on("data", (chunk: Buffer) => { body += chunk; });
        req.on("end", () => {
          try {
            const { name, copy } = JSON.parse(body) as { name: string; copy: boolean };
            const id = (_createProfileCallback && name) ? _createProfileCallback(name, copy ?? false) : "";
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: true, id }));
          } catch { res.writeHead(400); res.end('{"ok":false}'); }
        });
        return;
      }

      if (req.method === "POST" && req.url === "/profiles/switch") {
        let body = "";
        req.on("data", (chunk: Buffer) => { body += chunk; });
        req.on("end", () => {
          try {
            const { id } = JSON.parse(body) as { id: string };
            const ok = (_switchProfileCallback && id) ? _switchProfileCallback(id) : false;
            if (ok && _getCurrentProfileCallback) {
              const current = _getCurrentProfileCallback();
              uiProfileSwitched(current.id, current.name);
            }
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok }));
          } catch { res.writeHead(400); res.end('{"ok":false}'); }
        });
        return;
      }

      if (req.method === "POST" && req.url === "/profiles/delete") {
        let body = "";
        req.on("data", (chunk: Buffer) => { body += chunk; });
        req.on("end", () => {
          try {
            const { id } = JSON.parse(body) as { id: string };
            const ok = (_deleteProfileCallback && id) ? _deleteProfileCallback(id) : false;
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok }));
          } catch { res.writeHead(400); res.end('{"ok":false}'); }
        });
        return;
      }

      if (req.method === "POST" && req.url === "/profiles/rename") {
        let body = "";
        req.on("data", (chunk: Buffer) => { body += chunk; });
        req.on("end", () => {
          try {
            const { id, name } = JSON.parse(body) as { id: string; name: string };
            const ok = (_renameProfileCallback && id && name) ? _renameProfileCallback(id, name) : false;
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok }));
          } catch { res.writeHead(400); res.end('{"ok":false}'); }
        });
        return;
      }

      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(HTML);
    });

    logEmitter.on("event", ({ type, data }: { type: string; data: string }) => {
      const payload = `event: ${type}\ndata: ${data}\n\n`;
      for (const client of clients) {
        client.write(payload);
      }
    });

    let currentPort = preferredPort;

    const tryListen = (port: number) => {
      currentPort = port;
      server.listen(port, () => {
        console.log(`\n  UI running at http://localhost:${port}\n`);
        resolve();
      });
    };

    server.on("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "EADDRINUSE") {
        console.warn(`Port ${currentPort} in use, trying ${currentPort + 1}...`);
        server.close(() => tryListen(currentPort + 1));
      } else {
        reject(err);
      }
    });

    tryListen(preferredPort);
  });
}

// ── In-process hooks for orchestrator (replaces HTTP inter-process calls) ─────

/** Subscribe to all agent events emitted by logEmitter. Returns an unsubscribe fn. */
export function onAgentEvent(cb: (type: string, data: string) => void): () => void {
  const handler = (ev: { type: string; data: string }) => cb(ev.type, ev.data);
  logEmitter.on("event", handler);
  return () => logEmitter.off("event", handler);
}

/** Read orchestrator pause state directly (replaces GET /orchestrator-paused). */
export function getOrchestratorPaused(): boolean { return _orchestratorPaused; }

/** Get orchestrator heartbeat state (replaces GET /orchestrator-heartbeat). */
export function getOrchestratorHeartbeat(): { reasoning: string; currentGoal: string } {
  return { reasoning: _orchestratorReasoning, currentGoal: _orchestratorCurrentGoal };
}

/** Record an orchestrator decision directly (replaces POST /orchestrator-decision). */
export function recordOrchestratorDecision(entry: Omit<OrchestratorDecisionEntry, "timestamp">): void {
  _orchestratorDecisions.push({ ...entry, timestamp: new Date().toISOString() });
  if (_orchestratorDecisions.length > 20) _orchestratorDecisions.shift();
}

/** Trigger a stop directly (replaces POST /stop). Emits user_stopped first so
 *  waitForTaskCompleteWithInterrupt resolves with userStopped:true before the
 *  subsequent ready event from setAgentBusy(false). */
export function triggerStop(): void {
  logEmitter.emit("event", { type: "user_stopped", data: "" });
  _stopCallback?.();
}
