import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, unlinkSync } from "fs";

const MEMORY_FILE = "./browser-profile/memory.json";
const PROFILES_DIR = "./browser-profile/profiles";
const HISTORY_WINDOW = 10;
const MAX_SUMMARY = 20;
const MAX_FACTS = 30;
const MAX_NOTES = 100;
const MAX_TASKS = 50;
const MAX_GOALS = 50;
const MAX_DOWNLOADS = 200;

// ── Types ─────────────────────────────────────────────────────────────────────

export interface NoteVersion {
  content: string;
  updatedAt: string; // ISO datetime
}

export interface Note {
  id: string;              // url-safe slug derived from title, used for DELETE NOTE:
  title: string;
  content: string;
  createdAt: string;       // ISO date (YYYY-MM-DD)
  embedding?: number[];    // Gemini gemini-embedding-001 vector (768-dim)
  versions?: NoteVersion[]; // last 5 previous content versions
}

export interface GoalStep {
  id: string;          // slugified from title
  title: string;
  taskPrompt: string;  // exact instruction to send to the browser agent
  completed: boolean;
  completedAt?: string;
  result?: string;     // brief summary of what happened
}

export interface GoalAttempt {
  taskPrompt: string;
  success: boolean;
  timestamp: string;   // ISO datetime
  reflection?: string; // Gemini post-failure analysis
}

export type GoalEventType =
  | "created" | "task_started" | "task_completed" | "task_failed"
  | "reflection" | "step_completed" | "decomposed" | "paused"
  | "resumed" | "completed" | "condition_met" | "scheduled_activated"
  | "self_goal_created";

export interface GoalEvent {
  event: GoalEventType;
  timestamp: string; // ISO datetime
  details: string;
}

export type GoalConditionType = "after_date" | "after_goal_complete" | "on_note_keyword";

export interface GoalCondition {
  type: GoalConditionType;
  target: string; // date string (YYYY-MM-DD) | goalId | keyword
}

export type GoalStatus = "active" | "paused" | "completed";

export interface Goal {
  id: string;                      // url-safe slug derived from title
  title: string;
  description: string;             // what the orchestrator should accomplish
  priority: number;                // 1–5 (5 = highest urgency)
  status: GoalStatus;
  createdAt: string;               // YYYY-MM-DD
  completedAt?: string;            // YYYY-MM-DD
  progress?: string;               // free-text progress notes, updated by orchestrator
  steps?: GoalStep[];              // decomposed task steps
  attempts?: GoalAttempt[];        // history of task attempts
  history?: GoalEvent[];           // full event log
  activationCondition?: GoalCondition; // auto-activate when condition met
  schedule?: string;               // natural-language schedule (reuses parseSchedule)
  scheduleLastActivatedAt?: string; // ISO datetime of last schedule-triggered activation
  interruptible?: boolean;         // default true — can orchestrator interrupt this goal?
}

export type ScheduleFrequency = "once" | "daily" | "weekdays" | "weekends" | "weekly" | "monthly";

export interface ScheduledTask {
  id: string;              // slugified title
  title: string;
  prompt: string;          // instruction sent to the agent
  schedule: string;        // raw natural-language string (stored for display + once-date parsing)
  frequency: ScheduleFrequency;
  timeHHMM: string;        // "09:00" 24h
  weekday?: number;        // 0=Sun..6=Sat (weekly only)
  monthDay?: number;       // 1-31 (monthly only)
  enabled: boolean;
  createdAt: string;       // YYYY-MM-DD
  lastRunAt: string | null;
}

export interface DownloadEntry {
  id: string;               // unique: `${Date.now()}-${Math.random().toString(36).slice(2,7)}`
  filename: string;         // on-disk filename (timestamp-prefixed, sanitized)
  originalFilename: string; // what Playwright reported via download.suggestedFilename()
  path: string;             // absolute resolved path on disk
  downloadedAt: string;     // ISO datetime
  sourceUrl?: string;       // URL of page that triggered the download
  mimeType?: string;        // optional MIME type
  sizeBytes?: number;       // file size in bytes
  goalId?: string;          // active goal ID at time of download
}

interface HistoryEntry {
  prompt: string;
  result: string;
}

interface PersistedState {
  facts: string[];
  notes: Note[];
  alwaysRemember: string;
  scheduledTasks: ScheduledTask[];
  timezone: string;
  goals: Goal[];
  downloads: DownloadEntry[];
  currentProfileId?: string;
  currentProfileName?: string;
}

export interface ProfileMeta {
  id: string;
  name: string;
  createdAt: string;
}

interface ProfileData {
  id: string;
  name: string;
  alwaysRemember: string;
  goals: Goal[];
  notes: Note[];
  facts: string[];
  scheduledTasks: ScheduledTask[];
  timezone: string;
  createdAt: string;
}

// ── In-memory state ───────────────────────────────────────────────────────────

// Session state — cleared on restart
const sessionHistory: HistoryEntry[] = [];
const sessionSummary: string[] = [];

// Persistent state — survives restarts
let facts: string[] = [];
let notes: Note[] = [];
let alwaysRemember = "";
let scheduledTasks: ScheduledTask[] = [];
let timezone = "UTC";
let goals: Goal[] = [];
let downloads: DownloadEntry[] = [];
let currentProfileId = "default";
let currentProfileName = "Default";

// ── Persistence ───────────────────────────────────────────────────────────────

export function loadMemory(): void {
  if (!existsSync(MEMORY_FILE)) return;
  try {
    const saved: PersistedState = JSON.parse(readFileSync(MEMORY_FILE, "utf-8"));
    facts = saved.facts ?? [];
    notes = saved.notes ?? [];
    alwaysRemember = saved.alwaysRemember ?? "";
    scheduledTasks = saved.scheduledTasks ?? [];
    timezone = saved.timezone ?? "UTC";
    goals = saved.goals ?? [];
    downloads = saved.downloads ?? [];
    currentProfileId = saved.currentProfileId ?? "default";
    currentProfileName = saved.currentProfileName ?? "Default";
  } catch {
    // corrupt file — start fresh
  }
}

function saveMemory(): void {
  writeFileSync(
    MEMORY_FILE,
    JSON.stringify({ facts, notes, alwaysRemember, scheduledTasks, timezone, goals, downloads, currentProfileId, currentProfileName } satisfies PersistedState, null, 2),
    "utf-8",
  );
}

// ── Session history ───────────────────────────────────────────────────────────

export function addHistory(prompt: string, result: string): void {
  sessionHistory.push({ prompt, result });
  while (sessionHistory.length > HISTORY_WINDOW) {
    const oldest = sessionHistory.shift()!;
    const topic = oldest.prompt.replace(/[\r\n"\\]/g, " ").slice(0, 100);
    sessionSummary.push(topic);
    if (sessionSummary.length > MAX_SUMMARY) sessionSummary.shift();
  }
}

export function clearSession(): void {
  sessionHistory.length = 0;
  sessionSummary.length = 0;
}

// ── Facts ─────────────────────────────────────────────────────────────────────

export function addFact(fact: string): void {
  const normalized = fact.trim();
  if (!normalized || facts.includes(normalized)) return;
  facts.push(normalized);
  if (facts.length > MAX_FACTS) facts.shift();
  saveMemory();
}

export function clearAll(): void {
  clearSession();
  facts.length = 0;
  notes.length = 0;
  saveMemory();
}

// ── Notes ─────────────────────────────────────────────────────────────────────

function slugify(title: string): string {
  return title
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9-]/g, "")
    .slice(0, 60);
}

export function addNote(title: string, content: string): void {
  const id = slugify(title);
  const existing = notes.findIndex((n) => n.id === id);
  if (existing >= 0) {
    const prev = notes[existing];
    // Preserve previous content as a version (keep last 5)
    const versions: NoteVersion[] = [
      ...(prev.versions ?? []),
      { content: prev.content, updatedAt: new Date().toISOString() },
    ].slice(-5);
    notes[existing] = { ...prev, title: title.trim(), content: content.trim(), versions };
  } else {
    notes.push({ id, title: title.trim(), content: content.trim(), createdAt: new Date().toISOString().slice(0, 10) });
    if (notes.length > MAX_NOTES) notes.shift();
  }
  saveMemory();
}

export function setNoteEmbedding(id: string, embedding: number[]): boolean {
  const note = notes.find((n) => n.id === id);
  if (!note) return false;
  note.embedding = embedding;
  saveMemory();
  return true;
}

// Returns true if a note was found and deleted
export function deleteNote(titleOrId: string): boolean {
  const lower = titleOrId.toLowerCase().trim();
  const before = notes.length;
  notes = notes.filter((n) => n.id !== lower && n.title.toLowerCase() !== lower);
  if (notes.length !== before) { saveMemory(); return true; }
  return false;
}

export function getAllNotes(): Note[] {
  return notes;
}

// ── Always Remember ───────────────────────────────────────────────────────────

export function getAlwaysRemember(): string {
  return alwaysRemember;
}

export function setAlwaysRemember(text: string): void {
  alwaysRemember = text.trim();
  saveMemory();
}

// ── Scheduled Tasks ───────────────────────────────────────────────────────────

// Parses a natural-language schedule string into structured fields.
// Supported formats:
//   "every day at 9am"               → daily
//   "every weekday at 8:30am"        → weekdays (Mon–Fri)
//   "every weekend at 10am"          → weekends (Sat–Sun)
//   "every monday at 7pm"            → weekly on that weekday
//   "every month on the 15th at 6pm" → monthly on that day
//   "2026-04-15 at 14:30"            → once at that date+time
// Returns null if the string can't be understood.
function parseSchedule(schedule: string): {
  frequency: ScheduleFrequency;
  timeHHMM: string;
  weekday?: number;
  monthDay?: number;
} | null {
  const s = schedule.toLowerCase().trim();

  function extractTime(str: string): string | null {
    const m = str.match(/at\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i);
    if (!m) return null;
    let h = parseInt(m[1], 10);
    const min = m[2] ? parseInt(m[2], 10) : 0;
    const ampm = m[3]?.toLowerCase();
    if (ampm === "pm" && h < 12) h += 12;
    if (ampm === "am" && h === 12) h = 0;
    return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
  }

  const timeStr = extractTime(s);
  if (!timeStr) return null;

  // once: starts with YYYY-MM-DD
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
    return { frequency: "once", timeHHMM: timeStr };
  }

  // weekly: "every monday at ..."
  const days = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
  for (let d = 0; d < days.length; d++) {
    if (s.includes(days[d])) {
      return { frequency: "weekly", timeHHMM: timeStr, weekday: d };
    }
  }

  // monthly: "every month on the 15th at ..."
  if (s.includes("month")) {
    const mdm = s.match(/on the (\d{1,2})/);
    const md = mdm ? parseInt(mdm[1], 10) : 1;
    return { frequency: "monthly", timeHHMM: timeStr, monthDay: md };
  }

  if (s.includes("weekday")) return { frequency: "weekdays", timeHHMM: timeStr };
  if (s.includes("weekend")) return { frequency: "weekends", timeHHMM: timeStr };
  if (s.includes("day"))     return { frequency: "daily",    timeHHMM: timeStr };

  return null;
}

export function addScheduledTask(title: string, prompt: string, schedule: string): void {
  const parsed = parseSchedule(schedule);
  if (!parsed) {
    console.warn(`[Scheduler] Could not parse schedule: "${schedule}"`);
    return;
  }
  const id = slugify(title);
  const existing = scheduledTasks.findIndex((t) => t.id === id);
  const task: ScheduledTask = {
    id,
    title: title.trim(),
    prompt: prompt.trim(),
    schedule: schedule.trim(),
    frequency: parsed.frequency,
    timeHHMM: parsed.timeHHMM,
    ...(parsed.weekday !== undefined ? { weekday: parsed.weekday } : {}),
    ...(parsed.monthDay !== undefined ? { monthDay: parsed.monthDay } : {}),
    enabled: true,
    createdAt: new Date().toISOString().slice(0, 10),
    lastRunAt: null,
  };
  if (existing >= 0) {
    // Preserve lastRunAt when updating
    task.lastRunAt = scheduledTasks[existing].lastRunAt;
    scheduledTasks[existing] = task;
  } else {
    scheduledTasks.push(task);
    if (scheduledTasks.length > MAX_TASKS) scheduledTasks.shift();
  }
  saveMemory();
}

export function deleteScheduledTask(titleOrId: string): boolean {
  const lower = titleOrId.toLowerCase().trim();
  const before = scheduledTasks.length;
  scheduledTasks = scheduledTasks.filter((t) => t.id !== lower && t.title.toLowerCase() !== lower);
  if (scheduledTasks.length !== before) { saveMemory(); return true; }
  return false;
}

export function enableScheduledTask(titleOrId: string, enabled: boolean): boolean {
  const lower = titleOrId.toLowerCase().trim();
  const task = scheduledTasks.find((t) => t.id === lower || t.title.toLowerCase() === lower);
  if (!task) return false;
  task.enabled = enabled;
  saveMemory();
  return true;
}

export function getAllScheduledTasks(): ScheduledTask[] {
  return scheduledTasks;
}

export function markTaskRan(id: string, isoDateTime: string): void {
  const task = scheduledTasks.find((t) => t.id === id);
  if (!task) return;
  task.lastRunAt = isoDateTime;
  if (task.frequency === "once") {
    task.enabled = false;
  }
  saveMemory();
}

export function getDueTasks(now: Date): ScheduledTask[] {
  // Get current local time in the configured timezone using built-in Intl
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    weekday: "long",
    day: "numeric",
    month: "numeric",
    year: "numeric",
  });

  const parts = Object.fromEntries(
    formatter.formatToParts(now).map((p) => [p.type, p.value])
  );

  // Normalize hour — some environments return "24" for midnight
  const rawHour = parts.hour === "24" ? "00" : parts.hour;
  const localHHMM = `${rawHour.padStart(2, "0")}:${parts.minute.padStart(2, "0")}`;
  const dayNames = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
  const localWeekday = dayNames.indexOf((parts.weekday ?? "").toLowerCase());
  const localDay = parseInt(parts.day, 10);
  const isWeekend = localWeekday === 0 || localWeekday === 6;

  return scheduledTasks.filter((task) => {
    if (!task.enabled) return false;
    if (task.timeHHMM !== localHHMM) return false;

    // Guard: skip if already ran within this same minute
    if (task.lastRunAt) {
      const diff = now.getTime() - new Date(task.lastRunAt).getTime();
      if (diff < 60_000) return false;
    }

    switch (task.frequency) {
      case "once": {
        const dateMatch = task.schedule.match(/^(\d{4}-\d{2}-\d{2})/);
        if (!dateMatch) return false;
        const [year, month, day] = dateMatch[1].split("-").map(Number);
        return (
          parseInt(parts.year, 10) === year &&
          parseInt(parts.month, 10) === month &&
          localDay === day
        );
      }
      case "daily":    return true;
      case "weekdays": return !isWeekend;
      case "weekends": return isWeekend;
      case "weekly":   return task.weekday === localWeekday;
      case "monthly":  return task.monthDay === localDay;
      default:         return false;
    }
  });
}

export function getTimezone(): string {
  return timezone;
}

export function setTimezone(tz: string): void {
  // Validate using Intl — throws RangeError for unknown IANA strings
  try { new Intl.DateTimeFormat("en", { timeZone: tz }); }
  catch { throw new Error(`Unknown timezone: ${tz}`); }
  timezone = tz;
  saveMemory();
}

// ── Goals ─────────────────────────────────────────────────────────────────────

export function getGoals(): Goal[] {
  return goals;
}

export function getActiveGoals(): Goal[] {
  return goals
    .filter((g) => g.status === "active")
    .sort((a, b) => b.priority - a.priority);
}

export function saveGoal(partial: Partial<Goal> & { title: string }): void {
  const id = partial.id ?? slugify(partial.title);
  const existing = goals.findIndex((g) => g.id === id);
  if (existing >= 0) {
    goals[existing] = { ...goals[existing], ...partial, id };
  } else {
    const goal: Goal = {
      id,
      title: partial.title.trim(),
      description: (partial.description ?? "").trim(),
      priority: partial.priority ?? 3,
      status: partial.status ?? "active",
      createdAt: new Date().toISOString().slice(0, 10),
      ...(partial.completedAt ? { completedAt: partial.completedAt } : {}),
      ...(partial.progress ? { progress: partial.progress } : {}),
    };
    goals.push(goal);
    if (goals.length > MAX_GOALS) goals.shift();
  }
  saveMemory();
}

export function deleteGoal(id: string): boolean {
  const before = goals.length;
  goals = goals.filter((g) => g.id !== id);
  if (goals.length !== before) { saveMemory(); return true; }
  return false;
}

export function setGoalStatus(id: string, status: GoalStatus): boolean {
  const goal = goals.find((g) => g.id === id);
  if (!goal) return false;
  goal.status = status;
  if (status === "completed") goal.completedAt = new Date().toISOString().slice(0, 10);
  saveMemory();
  return true;
}

// Returns paused goals whose schedule is now due (re-activation).
// Uses the same timezone and schedule parsing as getDueTasks.
export function getDueGoals(now: Date): Goal[] {
  const paused = goals.filter((g) => g.status === "paused" && g.schedule);
  if (paused.length === 0) return [];

  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hour: "2-digit", minute: "2-digit", hour12: false,
    weekday: "long", day: "numeric", month: "numeric", year: "numeric",
  });
  const parts = Object.fromEntries(formatter.formatToParts(now).map((p) => [p.type, p.value]));
  const rawHour = parts.hour === "24" ? "00" : parts.hour;
  const localHHMM = `${rawHour.padStart(2, "0")}:${parts.minute.padStart(2, "0")}`;
  const dayNames = ["sunday","monday","tuesday","wednesday","thursday","friday","saturday"];
  const localWeekday = dayNames.indexOf((parts.weekday ?? "").toLowerCase());
  const localDay = parseInt(parts.day, 10);
  const isWeekend = localWeekday === 0 || localWeekday === 6;

  return paused.filter((goal) => {
    const parsed = parseSchedule(goal.schedule!);
    if (!parsed) return false;
    if (parsed.timeHHMM !== localHHMM) return false;
    // Guard: skip if activated within this same minute
    if (goal.scheduleLastActivatedAt) {
      const diff = now.getTime() - new Date(goal.scheduleLastActivatedAt).getTime();
      if (diff < 60_000) return false;
    }
    switch (parsed.frequency) {
      case "once": {
        const m = goal.schedule!.match(/^(\d{4}-\d{2}-\d{2})/);
        if (!m) return false;
        const [y, mo, d] = m[1].split("-").map(Number);
        return parseInt(parts.year, 10) === y && parseInt(parts.month, 10) === mo && localDay === d;
      }
      case "daily":    return true;
      case "weekdays": return !isWeekend;
      case "weekends": return isWeekend;
      case "weekly":   return parsed.weekday === localWeekday;
      case "monthly":  return parsed.monthDay === localDay;
      default:         return false;
    }
  });
}

// Evaluates activationCondition on paused goals and returns IDs that should now be activated.
export function checkGoalConditions(): string[] {
  const toActivate: string[] = [];
  const today = new Date().toISOString().slice(0, 10);

  for (const goal of goals) {
    if (goal.status !== "paused" || !goal.activationCondition) continue;
    const cond = goal.activationCondition;
    switch (cond.type) {
      case "after_date":
        if (today >= cond.target) toActivate.push(goal.id);
        break;
      case "after_goal_complete": {
        const target = goals.find((g) => g.id === cond.target);
        if (target?.status === "completed") toActivate.push(goal.id);
        break;
      }
      case "on_note_keyword": {
        const kw = cond.target.toLowerCase();
        const found = notes.some(
          (n) => n.title.toLowerCase().includes(kw) || n.content.toLowerCase().includes(kw)
        );
        if (found) toActivate.push(goal.id);
        break;
      }
    }
  }
  return toActivate;
}

export function markGoalScheduleActivated(id: string): void {
  const goal = goals.find((g) => g.id === id);
  if (!goal) return;
  goal.status = "active";
  goal.scheduleLastActivatedAt = new Date().toISOString();
  saveMemory();
}

// ── Downloads ─────────────────────────────────────────────────────────────────

export function addDownload(entry: DownloadEntry): void {
  downloads.unshift(entry); // newest first
  if (downloads.length > MAX_DOWNLOADS) downloads.pop();
  saveMemory();
}

export function getAllDownloads(): DownloadEntry[] {
  return downloads;
}

// Returns the deleted entry (so caller can unlink from disk), or null if not found.
export function deleteDownload(id: string): DownloadEntry | null {
  const idx = downloads.findIndex((d) => d.id === id);
  if (idx < 0) return null;
  const [deleted] = downloads.splice(idx, 1);
  saveMemory();
  return deleted;
}

// ── Parsing agent output ──────────────────────────────────────────────────────

// Extracts MEMORY: lines from agent result message
export function extractFacts(message: string): string[] {
  const found: string[] = [];
  for (const line of message.split("\n")) {
    const match = line.match(/^MEMORY:\s*(.+)/i);
    if (match) found.push(match[1].trim());
  }
  return found;
}

// Extracts NOTE: and DELETE NOTE: operations from agent result message
export function extractNoteOperations(message: string): {
  add: Array<{ title: string; content: string }>;
  remove: string[];
} {
  const add: Array<{ title: string; content: string }> = [];
  const remove: string[] = [];
  for (const line of message.split("\n")) {
    const addMatch = line.match(/^NOTE:\s*(.+?)\s*\|\s*(.+)/i);
    if (addMatch) {
      add.push({ title: addMatch[1].trim(), content: addMatch[2].trim() });
      continue;
    }
    const delMatch = line.match(/^DELETE NOTE:\s*(.+)/i);
    if (delMatch) remove.push(delMatch[1].trim());
  }
  return { add, remove };
}

// Extracts SCHEDULE:, DELETE SCHEDULE:, DISABLE SCHEDULE:, ENABLE SCHEDULE: operations
export function extractTaskOperations(message: string): {
  upsert: Array<{ title: string; prompt: string; schedule: string }>;
  remove: string[];
  disable: string[];
  enable: string[];
} {
  const upsert: Array<{ title: string; prompt: string; schedule: string }> = [];
  const remove: string[] = [];
  const disable: string[] = [];
  const enable: string[] = [];

  for (const line of message.split("\n")) {
    const addMatch = line.match(/^SCHEDULE:\s*(.+?)\s*\|\s*(.+?)\s*\|\s*(.+)/i);
    if (addMatch) {
      upsert.push({ title: addMatch[1].trim(), prompt: addMatch[2].trim(), schedule: addMatch[3].trim() });
      continue;
    }
    const delMatch = line.match(/^DELETE SCHEDULE:\s*(.+)/i);
    if (delMatch) { remove.push(delMatch[1].trim()); continue; }
    const disMatch = line.match(/^DISABLE SCHEDULE:\s*(.+)/i);
    if (disMatch) { disable.push(disMatch[1].trim()); continue; }
    const enMatch = line.match(/^ENABLE SCHEDULE:\s*(.+)/i);
    if (enMatch) { enable.push(enMatch[1].trim()); continue; }
  }
  return { upsert, remove, disable, enable };
}

// ── Profiles ──────────────────────────────────────────────────────────────────

function ensureProfilesDir(): void {
  if (!existsSync(PROFILES_DIR)) mkdirSync(PROFILES_DIR, { recursive: true });
}

function profilePath(id: string): string {
  return `${PROFILES_DIR}/${id}.json`;
}

function captureCurrentAsProfile(): ProfileData {
  return {
    id: currentProfileId,
    name: currentProfileName,
    alwaysRemember,
    goals: JSON.parse(JSON.stringify(goals)) as Goal[],
    notes: JSON.parse(JSON.stringify(notes)) as Note[],
    facts: [...facts],
    scheduledTasks: JSON.parse(JSON.stringify(scheduledTasks)) as ScheduledTask[],
    timezone,
    createdAt: new Date().toISOString().slice(0, 10),
  };
}

function writeProfileFile(data: ProfileData): void {
  ensureProfilesDir();
  writeFileSync(profilePath(data.id), JSON.stringify(data, null, 2), "utf-8");
}

export function getCurrentProfileId(): string { return currentProfileId; }
export function getCurrentProfileName(): string { return currentProfileName; }

export function listProfiles(): ProfileMeta[] {
  ensureProfilesDir();
  const files = readdirSync(PROFILES_DIR).filter((f) => f.endsWith(".json"));
  const result: ProfileMeta[] = files.map((f) => {
    try {
      const d = JSON.parse(readFileSync(`${PROFILES_DIR}/${f}`, "utf-8")) as ProfileData;
      return { id: d.id, name: d.name, createdAt: d.createdAt };
    } catch { return null; }
  }).filter(Boolean) as ProfileMeta[];
  if (!result.find((p) => p.id === currentProfileId)) {
    result.push({ id: currentProfileId, name: currentProfileName, createdAt: new Date().toISOString().slice(0, 10) });
  }
  return result.sort((a, b) => a.name.localeCompare(b.name));
}

export function createProfile(name: string, copyFromCurrent: boolean): string {
  const id = slugify(name) + "-" + Date.now().toString(36);
  const data: ProfileData = copyFromCurrent
    ? { ...captureCurrentAsProfile(), id, name: name.trim() }
    : { id, name: name.trim(), alwaysRemember: "", goals: [], notes: [], facts: [], scheduledTasks: [], timezone: "UTC", createdAt: new Date().toISOString().slice(0, 10) };
  writeProfileFile(data);
  return id;
}

export function switchProfile(id: string): boolean {
  if (id === currentProfileId) return true;
  const path = profilePath(id);
  if (!existsSync(path)) return false;
  // Save current state before switching
  writeProfileFile(captureCurrentAsProfile());
  try {
    const d = JSON.parse(readFileSync(path, "utf-8")) as ProfileData;
    alwaysRemember = d.alwaysRemember ?? "";
    goals = d.goals ?? [];
    notes = d.notes ?? [];
    facts = d.facts ?? [];
    scheduledTasks = d.scheduledTasks ?? [];
    timezone = d.timezone ?? "UTC";
    currentProfileId = d.id;
    currentProfileName = d.name;
    saveMemory();
    return true;
  } catch {
    return false;
  }
}

export function deleteProfile(id: string): boolean {
  if (id === currentProfileId) return false;
  const path = profilePath(id);
  if (!existsSync(path)) return false;
  try { unlinkSync(path); return true; } catch { return false; }
}

export function renameProfile(id: string, name: string): boolean {
  if (id === currentProfileId) {
    currentProfileName = name.trim();
    writeProfileFile(captureCurrentAsProfile());
    saveMemory();
    return true;
  }
  const path = profilePath(id);
  if (!existsSync(path)) return false;
  try {
    const d = JSON.parse(readFileSync(path, "utf-8")) as ProfileData;
    d.name = name.trim();
    writeFileSync(path, JSON.stringify(d, null, 2), "utf-8");
    return true;
  } catch { return false; }
}

// ── System prompt context ─────────────────────────────────────────────────────

const sanitize = (s: string) => s.replace(/[\r\n"\\]/g, " ").slice(0, 800);

export function buildSystemContext(): string {
  let ctx = "";

  const activeGoals = getActiveGoals();
  if (activeGoals.length > 0) {
    const lines = activeGoals
      .map((g) => `- [P${g.priority}] ${g.title}: ${g.description.slice(0, 120)}${g.description.length > 120 ? "…" : ""}${g.progress ? ` (progress: ${g.progress.slice(0, 80)})` : ""}`)
      .join("\n");
    ctx += `\n\nActive goals (highest priority first):\n${lines}`;
  }

  if (facts.length > 0) {
    ctx += `\n\nPersistent memory:\n${facts.map((f) => `- ${f}`).join("\n")}`;
  }

  if (notes.length > 0) {
    const lines = notes
      .map((n) => `- [${n.createdAt}] ${n.title}: ${n.content.replace(/\n/g, " ").slice(0, 80)}${n.content.length > 80 ? "…" : ""}`)
      .join("\n");
    ctx += `\n\nYour notes (NOTE: title | content to add/update, DELETE NOTE: title to remove):\n${lines}`;
  }

  if (scheduledTasks.length > 0) {
    const lines = scheduledTasks
      .map((t) => `- [${t.enabled ? "ON" : "OFF"}] ${t.title}: "${t.prompt.replace(/\n/g, " ").slice(0, 60)}${t.prompt.length > 60 ? "…" : ""}" — ${t.schedule}`)
      .join("\n");
    ctx += `\n\nScheduled tasks (SCHEDULE: title | prompt | schedule to add/update, DELETE SCHEDULE: title to remove, DISABLE SCHEDULE: title, ENABLE SCHEDULE: title):\n${lines}`;
  }

  ctx += `\n\nUser timezone: ${timezone}`;

  if (sessionSummary.length > 0) {
    ctx += `\n\nEarlier this session:\n${sessionSummary.map((s, i) => `${i + 1}. ${s}`).join("\n")}`;
  }

  if (sessionHistory.length > 0) {
    ctx += `\n\nRecent tasks:\n${sessionHistory.map((h, i) => `${i + 1}. User: "${sanitize(h.prompt)}" → "${sanitize(h.result)}"`).join("\n")}`;
  }

  return ctx;
}
