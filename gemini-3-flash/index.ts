// Stagehand + Browserbase: Gemini 3 Flash Example - See README.md for full documentation

import "dotenv/config";
import { mkdirSync, statSync, unlinkSync } from "fs";
import { resolve } from "path";
import { config } from "./config.js";

const PROFILE_DIR = resolve("./browser-profile");
import { Stagehand } from "@browserbasehq/stagehand";
import { loadMemory, addHistory, addFact, clearSession, clearAll, extractFacts, extractNoteOperations, addNote, deleteNote, getAllNotes, getAlwaysRemember, setAlwaysRemember, buildSystemContext, extractTaskOperations, addScheduledTask, deleteScheduledTask, enableScheduledTask, getAllScheduledTasks, markTaskRan, getDueTasks, getTimezone, setTimezone, getGoals, saveGoal, deleteGoal, setGoalStatus, setNoteEmbedding, getDueGoals, checkGoalConditions, markGoalScheduleActivated, addDownload, getAllDownloads, deleteDownload, getActiveGoals } from "./memory.js";
import {
  startUIServer,
  setSessionInfo,
  sendScreenshot,
  onPromptReceived,
  onStopReceived,
  onClearCacheReceived,
  onGetNotesReceived,
  onDeleteNoteReceived,
  onSaveNoteReceived,
  onGetAlwaysRememberReceived,
  onSetAlwaysRememberReceived,
  onInteractReceived,
  onGetTasksReceived,
  onDeleteTaskReceived,
  onSaveTaskReceived,
  onToggleTaskReceived,
  onGetTimezoneReceived,
  onSetTimezoneReceived,
  onGetGoalsReceived,
  onSaveGoalReceived,
  onDeleteGoalReceived,
  onToggleGoalReceived,
  onCompleteGoalReceived,
  onSetNoteEmbeddingReceived,
  onGetDueGoalsReceived,
  onCheckGoalConditionsReceived,
  onGetDownloadsReceived,
  onDeleteDownloadReceived,
  uiNotesUpdated,
  uiTasksUpdated,
  uiGoalsUpdated,
  uiDownloadsUpdated,
  setAgentReady,
  uiLog,
  uiWarn,
  uiError,
  uiThought,
  uiVerbose,
  uiUrl,
  uiToast,
  uiTaskStart,
  shouldCapture,
} from "./ui.js";

// Retry a fn up to maxAttempts times with exponential backoff.
// Only retries on transient errors (rate limits, network issues, 5xx).
async function withRetry<T>(
  fn: () => Promise<T>,
  { maxAttempts = 3, baseDelayMs = 2000 }: { maxAttempts?: number; baseDelayMs?: number } = {},
): Promise<T> {
  const isTransient = (err: unknown): boolean => {
    const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
    return (
      msg.includes("rate limit") ||
      msg.includes("429") ||
      msg.includes("503") ||
      msg.includes("502") ||
      msg.includes("network") ||
      msg.includes("timeout") ||
      msg.includes("econnreset") ||
      msg.includes("socket hang up")
    );
  };

  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (attempt === maxAttempts || !isTransient(err)) {
        throw err;
      }
      const delay = baseDelayMs * 2 ** (attempt - 1);
      uiWarn(`Attempt ${attempt} failed (transient). Retrying in ${delay}ms... ${err instanceof Error ? err.message : err}`);
      await new Promise((res) => setTimeout(res, delay));
    }
  }
  throw lastError;
}

await startUIServer(config.port);

async function main() {
  mkdirSync(PROFILE_DIR, { recursive: true });
  mkdirSync(resolve("./downloads"), { recursive: true });
  loadMemory();

  // Register memory callbacks immediately so the UI can read/write
  // alwaysRemember even before stagehand finishes initializing.
  onGetAlwaysRememberReceived(() => getAlwaysRemember());
  onSetAlwaysRememberReceived((text) => setAlwaysRemember(text));

  // Capture Stagehand's verbose console output and route it to the thought strip.
  // uiLog/uiWarn set _suppressCapture=true before calling console.log so their
  // messages don't double-appear as thoughts.
  function _captureArgs(args: unknown[]): void {
    if (!shouldCapture()) return;
    const msg = args.map((a) => {
      if (typeof a === "string") return a;
      try { return JSON.stringify(a); } catch { return String(a); }
    }).join(" ").trim();
    if (msg) { uiThought(msg); uiVerbose(msg); }
  }

  const _origLog = console.log.bind(console);
  console.log = (...args: unknown[]) => { _origLog(...args); _captureArgs(args); };

  const _origWarn = console.warn.bind(console);
  console.warn = (...args: unknown[]) => { _origWarn(...args); _captureArgs(args); };

  const _origError = console.error.bind(console);
  console.error = (...args: unknown[]) => { _origError(...args); _captureArgs(args); };

  const _origInfo = console.info.bind(console);
  console.info = (...args: unknown[]) => { _origInfo(...args); _captureArgs(args); };

  const _origDebug = console.debug.bind(console);
  console.debug = (...args: unknown[]) => { _origDebug(...args); _captureArgs(args); };

  // Intercept pino's direct stdout writes.
  // pino-pretty outputs multi-line log entries, so we buffer lines until the next
  // entry header, then parse the assembled block for agent tool calls and aisdk responses.
  const _origWrite = process.stdout.write.bind(process.stdout);
  const LOG_ENTRY_RE = /^\[[\d-]+ [\d:.]+ [+-]\d{4}\]/;
  let _logLines: string[] = [];

  function _processEntry(lines: string[]): void {
    if (!shouldCapture() || lines.length === 0) return;
    const header = lines[0];
    const body = lines.slice(1).join("\n");

    const categoryMatch = body.match(/\bcategory:\s*"([^"]+)"/);
    const category = categoryMatch?.[1];

    if (category === "agent") {
      const msgMatch = header.match(/\w+:\s+(.+)$/);
      const msg = msgMatch?.[1]?.trim() ?? header.trim();

      // Find the line containing "arguments:" and extract the value
      let args: string | null = null;
      const argLineIdx = lines.findIndex((l, i) => i > 0 && /^\s+arguments:/.test(l));
      if (argLineIdx !== -1) {
        const afterColon = lines[argLineIdx].replace(/^\s+arguments:\s*/, "").trim();
        if (afterColon.startsWith('"')) {
          // Quoted string — JSON.parse to unescape, fall back to stripping quotes
          try { args = JSON.parse(afterColon); } catch { args = afterColon.replace(/^"|"$/g, "").replace(/\\"/g, '"'); }
        } else if (afterColon.startsWith("{")) {
          // Object spanning multiple lines — collect until braces balance
          const objLines = [afterColon];
          let depth = (afterColon.match(/\{/g) || []).length - (afterColon.match(/\}/g) || []).length;
          for (let j = argLineIdx + 1; j < lines.length && depth > 0; j++) {
            objLines.push(lines[j].trim());
            depth += (lines[j].match(/\{/g) || []).length - (lines[j].match(/\}/g) || []).length;
          }
          try {
            const obj = JSON.parse(objLines.join("")) as Record<string, unknown>;
            args = Object.entries(obj).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join(", ");
          } catch { args = objLines.join(" "); }
        }
      }

      uiThought(args ? `${msg} → ${args}` : msg);
      uiVerbose(args ? `${msg} → ${args}` : msg);

    } else if (category === "aisdk") {
      const responseIdx = body.indexOf("response: {");
      if (responseIdx === -1) return;
      const jsonStart = body.indexOf("{", responseIdx);
      try {
        // Extract balanced JSON object
        let depth = 0, end = -1;
        for (let i = jsonStart; i < body.length; i++) {
          if (body[i] === "{") depth++;
          else if (body[i] === "}") { if (--depth === 0) { end = i; break; } }
        }
        if (end === -1) return;
        const response = JSON.parse(body.slice(jsonStart, end + 1)) as {
          object?: { method?: string; arguments?: unknown[]; description?: string };
          usage?: { inputTokens?: number; outputTokens?: number; totalTokens?: number; reasoningTokens?: number };
        };
        if (response.object) {
          const { method, arguments: a, description } = response.object;
          const argStr = Array.isArray(a) && a.length ? `(${a.map((x) => JSON.stringify(x)).join(", ")})` : "";
          uiThought(`  ↳ ${method}${argStr} on "${description}"`);
          uiVerbose(`  ↳ ${method}${argStr} on "${description}"`);
        }
        if (response.usage) {
          const { inputTokens: i, outputTokens: o, reasoningTokens: r, totalTokens: t } = response.usage;
          uiThought(`  tokens: ${t} (in:${i} out:${o}${r ? ` reason:${r}` : ""})`);
          uiVerbose(`  tokens: ${t} (in:${i} out:${o}${r ? ` reason:${r}` : ""})`);
        }
      } catch { /* malformed — skip */ }
    } else {
      // All other categories — emit the header line as a plain thought so
      // everything appearing in the server console is visible in the UI.
      const msgMatch = header.match(/\w+:\s+(.+)$/);
      const msg = (msgMatch?.[1] ?? header).trim();
      if (msg) { uiThought(`[${category ?? "log"}] ${msg}`); uiVerbose(`[${category ?? "log"}] ${msg}`); }
    }
  }

  // Intercept stderr (some libraries write directly there).
  const _origStderrWrite = process.stderr.write.bind(process.stderr);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (process.stderr as any).write = function (chunk: unknown, ...rest: unknown[]): boolean {
    const result = (_origStderrWrite as (...a: unknown[]) => boolean)(chunk, ...rest);
    if (shouldCapture()) {
      try {
        const str = typeof chunk === "string" ? chunk : Buffer.isBuffer(chunk) ? chunk.toString("utf8") : null;
        if (str) {
          const msg = str.trim();
          if (msg) { uiThought(msg); uiVerbose(msg); }
        }
      } catch { /* ignore */ }
    }
    return result;
  };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (process.stdout as any).write = function (chunk: unknown, ...rest: unknown[]): boolean {
    const result = (_origWrite as (...a: unknown[]) => boolean)(chunk, ...rest);
    try {
      const str = typeof chunk === "string" ? chunk : Buffer.isBuffer(chunk) ? chunk.toString("utf8") : null;
      if (str) {
        for (const rawLine of str.split("\n")) {
          if (LOG_ENTRY_RE.test(rawLine)) {
            _processEntry(_logLines);
            _logLines = [rawLine];
          } else {
            _logLines.push(rawLine);
          }
          // Emit every non-empty line directly to the verbose console strip,
          // regardless of whether it matches the pino-pretty header format.
          const trimmed = rawLine.trim();
          if (trimmed) uiVerbose(trimmed);
        }
      }
    } catch { /* ignore */ }
    return result;
  };

  const stagehand = new Stagehand({
    env: "LOCAL",
    model: "google/gemini-2.0-flash",
    verbose: config.browser.verbose,
    experimental: true,
    disableAPI: true,
    logger: (logLine: { message?: string; level?: number; category?: string; auxiliary?: Record<string, { value: unknown; type: string }> }) => {
      let msg = logLine.message ?? "";
      if (logLine.auxiliary) {
        for (const [key, { value }] of Object.entries(logLine.auxiliary)) {
          const val = typeof value === "object" && value !== null ? JSON.stringify(value) : String(value ?? "");
          if (val) msg += ` | ${key}: ${val}`;
        }
      }
      msg = msg.trim();
      if (msg) { uiVerbose(msg); uiThought(msg); }
    },
    localBrowserLaunchOptions: {
      headless: config.browser.headless,
      args: [`--window-size=${config.browser.windowWidth},${config.browser.windowHeight}`],
      userDataDir: PROFILE_DIR,
      acceptDownloads: true,
      downloadsPath: resolve("./downloads"),
    },
  });

  let screenshotInterval: ReturnType<typeof setInterval> | null = null;
  let schedulerInterval: ReturnType<typeof setInterval> | null = null;

  try {
    await withRetry(() => stagehand.init(), { maxAttempts: config.retry.maxAttempts });
    uiLog("Browser started locally!");
    setSessionInfo("local", "Waiting for your first prompt...");

    const page1 = stagehand.context.pages()[0];

    // Intercept browser downloads via CDP events (V3Context uses CDP, not Playwright).
    // Stagehand already configured the download path via localBrowserLaunchOptions.downloadsPath.
    const DOWNLOADS_DIR = resolve("./downloads");
    const pendingDownloads = new Map<string, { suggestedFilename: string; url: string }>();
    const conn = stagehand.context.conn;
    conn.on<{ guid: string; url: string; suggestedFilename: string }>(
      "Browser.downloadWillBegin",
      ({ guid, url, suggestedFilename }) => {
        pendingDownloads.set(guid, { suggestedFilename, url });
      },
    );
    conn.on<{ guid: string; state: string; totalBytes: number; receivedBytes: number }>(
      "Browser.downloadProgress",
      async ({ guid, state }) => {
        if (state !== "completed") return;
        const info = pendingDownloads.get(guid);
        pendingDownloads.delete(guid);
        const raw = info?.suggestedFilename ?? guid;
        try {
          // Chrome saves the file as suggestedFilename inside downloadsPath.
          // Rename it to a unique id-prefixed name so entries stay distinct.
          const baseName = raw.split(/[\\/]/).pop() ?? "";
          const safe = baseName.replace(/[^\w.\- ]/g, "_").replace(/\s+/g, "_").slice(0, 200) || "download";
          const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
          const filename = `${id}_${safe}`;
          const srcPath = resolve(DOWNLOADS_DIR, baseName);
          const filePath = resolve(DOWNLOADS_DIR, filename);
          try { (await import("fs")).renameSync(srcPath, filePath); } catch { /* already moved or not found */ }

          let sizeBytes: number | undefined;
          try { sizeBytes = statSync(filePath).size; } catch { /* ignore */ }

          addDownload({
            id,
            filename,
            originalFilename: raw || "download",
            path: filePath,
            downloadedAt: new Date().toISOString(),
            sourceUrl: info?.url,
            sizeBytes,
            goalId: getActiveGoals()[0]?.id,
          });

          uiLog(`Download saved: ${raw || filename}`);
          uiDownloadsUpdated();
        } catch (err) {
          uiWarn(`Download handler error: ${err instanceof Error ? err.message : err}`);
        }
      },
    );

    // Stream screenshots from whichever tab was most recently opened
    screenshotInterval = setInterval(async () => {
      try {
        const pages = stagehand.context.pages();
        if (pages.length === 0) return;
        const activePage = pages[pages.length - 1];
        const buf = await activePage.screenshot({ type: "jpeg", quality: config.browser.screenshotQuality });
        sendScreenshot(buf.toString("base64"));
        uiUrl(activePage.url());
      } catch {
        // page may be navigating — skip frame
      }
    }, config.browser.screenshotIntervalMs);

    const page2 = await stagehand.context.newPage();
    await withRetry(
      () => page1.goto("https://outlook.com/", { waitUntil: "domcontentloaded" }),
      { maxAttempts: config.retry.maxAttempts },
    );
    await withRetry(
      () => page2.goto("https://kreygo.slack.com/", { waitUntil: "domcontentloaded" }),
      { maxAttempts: config.retry.maxAttempts },
    );

    // Enable the UI input as soon as the session is live
    setAgentReady(true);

    let currentAbort: (() => void) | null = null;
    let agentBusy = false;

    function setAgentBusy(busy: boolean) {
      agentBusy = busy;
      setAgentReady(!busy);
    }

    // Runs a single instruction using the agent with model fallback
    async function runAgentTask(taskInstruction: string, alwaysRemember: string = "") {
      // Cancel any running task
      if (currentAbort) currentAbort();
      const abortController = new AbortController();
      currentAbort = () => abortController.abort();

      setAgentBusy(true);
      uiTaskStart();
      uiLog(`Task: ${taskInstruction}`);

      // Get a fresh page reference — use the last (most recently opened) tab
      const pages = stagehand.context.pages();
      const activePage = pages[pages.length - 1] ?? pages[0];

      const alwaysRememberSection = alwaysRemember.trim()
        ? `\n\nAlways remember the following about the user: ${alwaysRemember.trim()}`
        : "";

      const systemPrompt = `You are a helpful assistant that can use a web browser.
        You are currently on the following page: ${activePage.url()}.
        Do not ask follow up questions, the user will trust your judgement. If you are getting blocked on google, try another search engine.
        If you discover something worth remembering across sessions (account details, user preferences, frequently used sites), write it on its own line as: MEMORY: [fact]
        To save a note (multi-line info, instructions, research findings): NOTE: title | content
        To delete a note you no longer need: DELETE NOTE: title
        To schedule a recurring or one-time task: SCHEDULE: title | prompt | schedule (e.g. "every day at 9am", "every monday at 8am", "every weekday at 8:30am", "every month on the 1st at 9am", "2026-04-15 at 14:00")
        To remove a scheduled task: DELETE SCHEDULE: title
        To pause/resume a task: DISABLE SCHEDULE: title / ENABLE SCHEDULE: title${buildSystemContext()}${alwaysRememberSection}`;

      const modelConfigs = [
        { modelName: config.agent.primaryModel, apiKey: process.env.GOOGLE_API_KEY },
        { modelName: config.agent.fallbackModel, apiKey: process.env.GOOGLE_API_KEY },
      ];

      for (let i = 0; i < modelConfigs.length; i++) {
        if (abortController.signal.aborted) break;
        const modelConfig = modelConfigs[i];
        const isFallback = i > 0;

        if (isFallback) {
          uiWarn(`Primary agent failed. Falling back to ${modelConfig.modelName}...`);
          await activePage.goto("https://www.google.com/", { waitUntil: "domcontentloaded" });
        }

        uiLog(`Running with ${modelConfig.modelName}...`);
        const agent = stagehand.agent({ model: modelConfig, systemPrompt });

        try {
          const result = await withRetry(
            () => agent.execute({ instruction: taskInstruction, maxSteps: config.agent.maxSteps, highlightCursor: config.agent.highlightCursor, signal: abortController.signal }),
            { maxAttempts: config.retry.maxAttempts, baseDelayMs: config.retry.agentBaseDelayMs },
          );

          if (result.success === true) {
            const resultMsg = result.message ?? "Task completed successfully!";
            uiLog(`Done: ${resultMsg}`);
            uiToast("success", resultMsg.slice(0, 80));
            addHistory(taskInstruction, resultMsg);
            for (const fact of extractFacts(resultMsg)) {
              addFact(fact);
              uiLog(`Remembered: ${fact}`);
            }
            const noteOps = extractNoteOperations(resultMsg);
            for (const { title, content } of noteOps.add) {
              addNote(title, content);
              uiLog(`Note saved: ${title}`);
              uiNotesUpdated();
            }
            for (const titleOrId of noteOps.remove) {
              if (deleteNote(titleOrId)) {
                uiLog(`Note deleted: ${titleOrId}`);
                uiNotesUpdated();
              }
            }
            const taskOps = extractTaskOperations(resultMsg);
            for (const { title, prompt, schedule } of taskOps.upsert) {
              addScheduledTask(title, prompt, schedule);
              uiLog(`Schedule saved: ${title}`);
              uiTasksUpdated();
            }
            for (const titleOrId of taskOps.remove) {
              if (deleteScheduledTask(titleOrId)) {
                uiLog(`Schedule deleted: ${titleOrId}`);
                uiTasksUpdated();
              }
            }
            for (const titleOrId of taskOps.disable) {
              if (enableScheduledTask(titleOrId, false)) {
                uiLog(`Schedule disabled: ${titleOrId}`);
                uiTasksUpdated();
              }
            }
            for (const titleOrId of taskOps.enable) {
              if (enableScheduledTask(titleOrId, true)) {
                uiLog(`Schedule enabled: ${titleOrId}`);
                uiTasksUpdated();
              }
            }
            break;
          } else {
            const failMsg = result.message ?? "Agent could not complete the task.";
            uiWarn(`Agent reported failure: ${failMsg}`);
            if (isFallback) {
              uiError("All models failed to complete the task.");
              uiToast("fail", failMsg.slice(0, 80));
              addHistory(taskInstruction, `[failed] ${failMsg}`);
            }
          }
        } catch (err) {
          if (abortController.signal.aborted) {
            addHistory(taskInstruction, "[aborted by user]");
            break;
          }
          const errMsg = err instanceof Error ? err.message : String(err);
          uiError(`Agent error: ${errMsg}`);
          if (isFallback) {
            uiToast("fail", errMsg.slice(0, 80));
            addHistory(taskInstruction, `[error] ${errMsg}`);
            throw err;
          }
        }
      }

      setAgentBusy(false);
    }

    // Wire up UI prompt input
    onPromptReceived((prompt, alwaysRemember) => {
      runAgentTask(prompt, alwaysRemember).catch((err) => {
        uiError(`Task failed: ${err instanceof Error ? err.message : err}`);
        setAgentBusy(false);
      });
    });

    // Stop button: abort the current task
    onStopReceived(() => {
      if (currentAbort) {
        currentAbort();
        currentAbort = null;
        uiWarn("Task aborted by user.");
        setAgentBusy(false);
      }
    });

    // Clear cache button: wipe browser cache and session history (keeps persistent memory)
    onClearCacheReceived(async () => {
      clearSession();
      const page = stagehand.context.pages()[0];
      await stagehand.context.clearCookies();
      await page.evaluate(async () => {
        localStorage.clear();
        sessionStorage.clear();
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      });
      uiLog("Session history and browser cache cleared. (Persistent memory kept — use clearAll() to wipe facts too.)");
    });

    // Notes panel: serve note list and handle add/edit/delete from UI
    onGetNotesReceived(() => getAllNotes());
    onDeleteNoteReceived((titleOrId) => {
      const deleted = deleteNote(titleOrId);
      if (deleted) uiLog(`Note deleted: ${titleOrId}`);
      return deleted;
    });
    onSaveNoteReceived((originalId, title, content) => {
      if (originalId && originalId !== title.toLowerCase().replace(/\s+/g, "-").replace(/[^a-z0-9-]/g, "").slice(0, 60)) {
        deleteNote(originalId); // title changed — remove old entry
      }
      addNote(title, content);
      uiLog(`Note saved: ${title}`);
      uiNotesUpdated();
    });

    // Scheduled tasks panel: serve task list and handle CRUD + toggle from UI
    onGetTasksReceived(() => getAllScheduledTasks());
    onDeleteTaskReceived((id) => {
      const deleted = deleteScheduledTask(id);
      if (deleted) { uiLog(`Schedule deleted: ${id}`); uiTasksUpdated(); }
      return deleted;
    });
    onSaveTaskReceived((originalId, title, prompt, schedule) => {
      const newId = title.toLowerCase().replace(/\s+/g, "-").replace(/[^a-z0-9-]/g, "").slice(0, 60);
      if (originalId && originalId !== newId) deleteScheduledTask(originalId);
      addScheduledTask(title, prompt, schedule);
      uiLog(`Schedule saved: ${title}`);
      uiTasksUpdated();
    });
    onToggleTaskReceived((id, enabled) => {
      const changed = enableScheduledTask(id, enabled);
      if (changed) { uiLog(`Schedule ${enabled ? "enabled" : "disabled"}: ${id}`); uiTasksUpdated(); }
      return changed;
    });
    onGetTimezoneReceived(() => getTimezone());
    onSetTimezoneReceived((tz) => {
      try { setTimezone(tz); uiLog(`Timezone set to: ${tz}`); }
      catch (e) { uiError(e instanceof Error ? e.message : String(e)); }
    });

    // Goals panel: serve goal list and handle CRUD from UI and orchestrator
    onGetGoalsReceived(() => getGoals());
    onSaveGoalReceived((partial) => {
      saveGoal(partial);
      uiLog(`Goal saved: ${partial.title}`);
      uiGoalsUpdated();
    });
    onDeleteGoalReceived((id) => {
      const deleted = deleteGoal(id);
      if (deleted) { uiLog(`Goal deleted: ${id}`); uiGoalsUpdated(); }
      return deleted;
    });
    onToggleGoalReceived((id) => {
      const goal = getGoals().find((g) => g.id === id);
      if (!goal) return false;
      const newStatus = goal.status === "active" ? "paused" : "active";
      const changed = setGoalStatus(id, newStatus);
      if (changed) { uiLog(`Goal ${newStatus}: ${id}`); uiGoalsUpdated(); }
      return changed;
    });
    onCompleteGoalReceived((id) => {
      const changed = setGoalStatus(id, "completed");
      if (changed) { uiLog(`Goal completed: ${id}`); uiGoalsUpdated(); }
      return changed;
    });

    // Note embedding (called by orchestrator after saving a note)
    onSetNoteEmbeddingReceived((id, embedding) => {
      return setNoteEmbedding(id, embedding);
    });

    // Scheduled goal activation (called by orchestrator to check which goals are due)
    onGetDueGoalsReceived(() => getDueGoals(new Date()));

    // Condition-based activation (called by orchestrator to check which goals should activate)
    onCheckGoalConditionsReceived(() => {
      const ids = checkGoalConditions();
      // Auto-activate matching goals
      for (const id of ids) {
        setGoalStatus(id, "active");
        uiLog(`Goal condition met, activating: ${id}`);
        uiGoalsUpdated();
      }
      return ids;
    });

    // Scheduler: check for due tasks every minute, aligned to wall-clock minute boundaries
    async function checkDueTasks() {
      if (agentBusy) return;
      const due = getDueTasks(new Date());
      if (!due.length) return;
      const task = due[0]; // run one at a time; others run on next tick(s)
      uiLog(`[Scheduler] Running: ${task.title}`);
      uiToast("success", `Scheduled: ${task.title.slice(0, 60)}`);
      markTaskRan(task.id, new Date().toISOString());
      uiTasksUpdated();
      setAgentBusy(true);
      try {
        await runAgentTask(task.prompt, getAlwaysRemember());
      } catch (e) {
        uiError(`[Scheduler] ${task.title} failed: ${e instanceof Error ? e.message : e}`);
      } finally {
        setAgentBusy(false);
      }
    }

    const msToNextMinute = 60_000 - (Date.now() % 60_000);
    setTimeout(() => {
      checkDueTasks().catch(() => {});
      schedulerInterval = setInterval(() => { checkDueTasks().catch(() => {}); }, 60_000);
    }, msToNextMinute);

    // Interact mode: forward mouse/keyboard events directly to the browser page
    onInteractReceived(async (event) => {
      const pages = stagehand.context.pages();
      const activePage = pages[pages.length - 1] ?? pages[0];
      if (!activePage) return;
      try {
        if (event.type === "click") {
          await activePage.click(event.x, event.y, { button: event.button });
        } else if (event.type === "type") {
          await activePage.type(event.text);
        } else if (event.type === "key") {
          await activePage.keyPress(event.key);
        } else if (event.type === "scroll") {
          await activePage.scroll(event.x, event.y, event.deltaX, event.deltaY);
        }
      } catch {
        // page may be navigating — ignore
      }
    });

    // Keep the session alive, waiting for prompts from the UI
    uiLog("Ready — type a task in the UI to get started.");
    await new Promise<void>((resolve) => {
      process.on("SIGINT", resolve);
      process.on("SIGTERM", resolve);
    });

  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (msg.toLowerCase().includes("rate limit") || msg.toLowerCase().includes("429")) {
      uiError("Rate limit exceeded after all retries. Try again later or reduce maxSteps.");
    } else if (msg.toLowerCase().includes("timeout")) {
      uiError("Session timed out. Consider increasing the timeout or splitting the task.");
    } else {
      uiError(`Unrecoverable error: ${msg}`);
    }
  } finally {
    if (screenshotInterval) clearInterval(screenshotInterval);
    if (schedulerInterval) clearInterval(schedulerInterval);
    await stagehand.close();
    uiLog("Session closed.");
  }
}

main().catch((err) => {
  uiError(`Fatal error: ${err instanceof Error ? err.message : err}`);
  uiError("Check .env has BROWSERBASE_PROJECT_ID, BROWSERBASE_API_KEY, and GOOGLE_API_KEY");
  process.exit(1);
});
