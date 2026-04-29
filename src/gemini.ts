import { GoogleGenerativeAI } from "@google/generative-ai";
import { config } from "./config.js";
import {
  DECIDE_NEXT_TASK,
  PROCESS_RESULT,
  DECOMPOSE_GOAL,
  REFLECT_ON_FAILURE,
  GENERATE_GOAL_REPORT,
  SUMMARIZE_NOTES,
} from "./prompts.js";

const genai = new GoogleGenerativeAI(config.googleApiKey);

// ── Shared types (mirrors memory.ts, kept local to avoid cross-package deps) ──

export interface GoalStep {
  id: string;
  title: string;
  taskPrompt: string;
  completed: boolean;
  completedAt?: string;
  result?: string;
}

export interface GoalAttempt {
  taskPrompt: string;
  success: boolean;
  timestamp: string;
  reflection?: string;
}

export interface GoalEvent {
  event: string;
  timestamp: string;
  details: string;
}

export interface GoalCondition {
  type: string;
  target: string;
}

export interface Goal {
  id: string;
  title: string;
  description: string;
  priority: number;
  status: string;
  progress?: string;
  steps?: GoalStep[];
  attempts?: GoalAttempt[];
  history?: GoalEvent[];
  activationCondition?: GoalCondition;
  schedule?: string;
  scheduleLastActivatedAt?: string;
  interruptible?: boolean;
}

export interface Note {
  id: string;
  title: string;
  content: string;
  createdAt: string;
  embedding?: number[];
}

// ── Decision types ────────────────────────────────────────────────────────────

export interface GoalProposal {
  title: string;
  description: string;
  priority: number; // 1–5
}

export interface OrchestratorDecision {
  nextTask: string | null;
  reasoning: string;
  goalId: string;
  notesToSave: Array<{ title: string; content: string }>;
  goalsToCreate?: GoalProposal[];
  waitSeconds?: number;
}

export interface ResultDecision {
  notesToSave: Array<{ title: string; content: string }>;
  goalProgress: string;
  isGoalComplete: boolean;
  success: boolean;
  notification: string | null;
  goalsToCreate?: GoalProposal[];
}

export interface DecomposedGoal {
  steps: Array<{ title: string; taskPrompt: string }>;
  reasoning: string;
}

export interface ReflectionResult {
  newStrategy: string;
  shouldPauseGoal: boolean;
  reasoning: string;
}

export interface GoalReport {
  summary: string;
  keyFindings: string[];
  timelineDescription: string;
}

export interface NoteSummaryResult {
  summaryContent: string;
  noteIdsToDelete: string[];
}

// ── JSON parsing helper ───────────────────────────────────────────────────────

function parseJson<T>(raw: string): T {
  const stripped = raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```\s*$/i, "").trim();
  return JSON.parse(stripped) as T;
}

function is429(err: unknown): boolean {
  return err instanceof Error && (
    err.message.includes("429") ||
    err.message.toLowerCase().includes("resource exhausted") ||
    err.message.toLowerCase().includes("too many requests")
  );
}

async function withRetry<T>(fn: () => Promise<T>, label: string): Promise<T> {
  const maxAttempts = 4;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (is429(err) && attempt < maxAttempts) {
        const delayMs = Math.min(5000 * Math.pow(2, attempt - 1), 60_000); // 5s, 10s, 20s
        console.warn(`[Gemini] Rate limited (${label}, attempt ${attempt}/${maxAttempts}). Retrying in ${delayMs / 1000}s...`);
        await new Promise((r) => setTimeout(r, delayMs));
        continue;
      }
      throw err;
    }
  }
  throw new Error("unreachable");
}

async function generate(systemInstruction: string, userPrompt: string): Promise<string> {
  return withRetry(async () => {
    const model = genai.getGenerativeModel({ model: config.orchestratorModel });
    const result = await model.generateContent({
      systemInstruction,
      contents: [{ role: "user", parts: [{ text: userPrompt }] }],
    });
    return result.response.text();
  }, "generate");
}

// ── Embeddings ────────────────────────────────────────────────────────────────

export async function embedText(text: string): Promise<number[]> {
  return withRetry(async () => {
    const model = genai.getGenerativeModel({ model: "gemini-embedding-001" });
    const result = await model.embedContent(text.slice(0, 2048));
    return result.embedding.values;
  }, "embedText");
}

// ── Decision: what to do next ─────────────────────────────────────────────────

export async function decideNextTask(
  goals: Goal[],
  relevantNotes: Note[],
  alwaysRemember: string,
  options: { reflection?: string; nextStep?: GoalStep; hint?: string } = {},
): Promise<OrchestratorDecision> {
  const systemInstruction = DECIDE_NEXT_TASK;

  const parts: string[] = [];
  if (alwaysRemember.trim()) parts.push(`Always Remember:\n${alwaysRemember.trim()}`);
  if (options.hint) parts.push(`⚠ Context: ${options.hint}`);
  if (options.reflection) parts.push(`⚠ Previous strategy failed: ${options.reflection}\nTry a meaningfully different approach.`);
  if (options.nextStep) parts.push(`Planned next step: "${options.nextStep.title}"\nTask prompt: ${options.nextStep.taskPrompt}`);
  parts.push(`Active goals (priority sorted):\n${goals.map((g) =>
    `- [P${g.priority}] ID:${g.id} "${g.title}": ${g.description}${g.progress ? ` (progress: ${g.progress})` : ""}${g.steps ? ` [${g.steps.filter(s => s.completed).length}/${g.steps.length} steps done]` : ""}`
  ).join("\n")}`);
  if (relevantNotes.length > 0) {
    parts.push(`Relevant notes:\n${relevantNotes.map((n) => `- ${n.title}: ${n.content.slice(0, 300)}`).join("\n")}`);
  }

  const text = await generate(systemInstruction, parts.join("\n\n"));
  try {
    return parseJson<OrchestratorDecision>(text);
  } catch {
    console.error("[Orchestrator] Failed to parse decision JSON:", text.slice(0, 200));
    return { nextTask: null, reasoning: "Failed to parse model response", goalId: "", notesToSave: [] };
  }
}

// ── Result processing ─────────────────────────────────────────────────────────

export async function processResult(
  taskInstruction: string,
  taskResult: string,
  goal: Goal | undefined,
  alwaysRemember: string,
): Promise<ResultDecision> {
  const systemInstruction = PROCESS_RESULT;

  const prompt = `${alwaysRemember.trim() ? `Context: ${alwaysRemember.trim()}\n\n` : ""}Task: "${taskInstruction}"

Result: ${taskResult.slice(0, 1200)}

${goal ? `Goal: "${goal.title}" — ${goal.description}${goal.progress ? `\nProgress so far: ${goal.progress}` : ""}` : "No goal context."}`;

  const text = await generate(systemInstruction, prompt);
  try {
    return parseJson<ResultDecision>(text);
  } catch {
    console.error("[Orchestrator] Failed to parse result JSON:", text.slice(0, 200));
    return { notesToSave: [], goalProgress: "", isGoalComplete: false, success: false, notification: null };
  }
}

// ── Goal decomposition ────────────────────────────────────────────────────────

export async function decomposeGoal(goal: Goal, alwaysRemember: string): Promise<DecomposedGoal> {
  const systemInstruction = DECOMPOSE_GOAL;

  const prompt = `Goal: "${goal.title}"\nDescription: ${goal.description}\n${alwaysRemember.trim() ? `\nContext: ${alwaysRemember.trim()}` : ""}`;

  const text = await generate(systemInstruction, prompt);
  try {
    return parseJson<DecomposedGoal>(text);
  } catch {
    console.error("[Orchestrator] Failed to parse decomposition JSON:", text.slice(0, 200));
    return { steps: [], reasoning: "Failed to parse" };
  }
}

// ── Self-reflection on failure ────────────────────────────────────────────────

export async function reflectOnFailure(
  goal: Goal,
  recentAttempts: GoalAttempt[],
  alwaysRemember: string,
): Promise<ReflectionResult> {
  const systemInstruction = REFLECT_ON_FAILURE;

  const attemptsStr = recentAttempts.slice(-3).map((a, i) =>
    `Attempt ${i + 1}: "${a.taskPrompt.slice(0, 150)}" → ${a.success ? "success" : "FAILED"}${a.reflection ? ` (reflection: ${a.reflection})` : ""}`
  ).join("\n");

  const prompt = `Goal: "${goal.title}"\nDescription: ${goal.description}\n\nRecent attempts:\n${attemptsStr}\n${alwaysRemember.trim() ? `\nContext: ${alwaysRemember.trim()}` : ""}`;

  const text = await generate(systemInstruction, prompt);
  try {
    return parseJson<ReflectionResult>(text);
  } catch {
    return { newStrategy: "Try a different search engine or approach", shouldPauseGoal: false, reasoning: "Parse error" };
  }
}

// ── Goal completion report ────────────────────────────────────────────────────

export async function generateGoalReport(goal: Goal, relevantNotes: Note[], alwaysRemember: string): Promise<GoalReport> {
  const systemInstruction = GENERATE_GOAL_REPORT;

  const historyStr = (goal.history ?? []).slice(-20).map((e) =>
    `[${e.timestamp.slice(0, 16)}] ${e.event}: ${e.details.slice(0, 100)}`
  ).join("\n");

  const notesStr = relevantNotes.slice(0, 10).map((n) =>
    `- ${n.title}: ${n.content.slice(0, 200)}`
  ).join("\n");

  const prompt = `${alwaysRemember.trim() ? `Context: ${alwaysRemember.trim()}\n\n` : ""}Goal: "${goal.title}"\nDescription: ${goal.description}\n\nEvent history:\n${historyStr || "No history."}\n\nRelated notes:\n${notesStr || "None."}`;

  const text = await generate(systemInstruction, prompt);
  try {
    return parseJson<GoalReport>(text);
  } catch {
    return {
      summary: `## ${goal.title}\n\nGoal completed.`,
      keyFindings: [],
      timelineDescription: `${goal.title} was completed.`,
    };
  }
}

// ── Note summarization ────────────────────────────────────────────────────────

export async function summarizeNotes(notes: Note[], alwaysRemember: string): Promise<NoteSummaryResult> {
  const systemInstruction = SUMMARIZE_NOTES;

  const notesStr = notes.map((n) =>
    `ID: ${n.id}\nTitle: ${n.title}\n${n.content.slice(0, 500)}`
  ).join("\n---\n");

  const prompt = `${alwaysRemember.trim() ? `Context: ${alwaysRemember.trim()}\n\n` : ""}Notes to summarize:\n\n${notesStr}`;
  const text = await generate(systemInstruction, prompt);
  try {
    const result = parseJson<NoteSummaryResult>(text);
    // Safety: always include all IDs even if model missed some
    const allIds = notes.map((n) => n.id);
    result.noteIdsToDelete = [...new Set([...result.noteIdsToDelete, ...allIds])];
    return result;
  } catch {
    return { summaryContent: notes.map((n) => `${n.title}: ${n.content.slice(0, 200)}`).join("\n"), noteIdsToDelete: notes.map((n) => n.id) };
  }
}
