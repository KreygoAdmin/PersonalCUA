import { config } from "./config.js";
import {
  decideNextTask, processResult, decomposeGoal, reflectOnFailure,
  generateGoalReport, summarizeNotes, embedText,
  type GoalProposal,
} from "./gemini.js";
import { findRelevantNotes } from "./embeddings.js";
import {
  getGoals, getAllNotes, getAlwaysRemember, saveGoal,
  getDueGoals, checkGoalConditions, setGoalStatus,
  addNote, deleteNote, setNoteEmbedding,
  type Goal, type GoalStep, type GoalAttempt, type GoalEvent, type Note,
} from "./memory.js";
import {
  onAgentEvent, getOrchestratorPaused, uiOrchestratorStatus,
  recordOrchestratorDecision, triggerStop, uiNotesUpdated, uiGoalsUpdated,
} from "./ui.js";
import { runAgentTask, isAgentBusy } from "./agent.js";

// ── Goal mutation helpers ─────────────────────────────────────────────────────

function appendEvent(goal: Goal, event: GoalEvent["event"], details: string): Goal {
  return {
    ...goal,
    history: [...(goal.history ?? []), { event, timestamp: new Date().toISOString(), details }],
  };
}

function appendAttempt(goal: Goal, attempt: GoalAttempt): Goal {
  return { ...goal, attempts: [...(goal.attempts ?? []), attempt] };
}

function markStepComplete(goal: Goal, stepId: string, result: string): Goal {
  const steps = (goal.steps ?? []).map((s) =>
    s.id === stepId ? { ...s, completed: true, completedAt: new Date().toISOString(), result } : s
  );
  return { ...goal, steps };
}

function getConsecutiveFailures(goal: Goal): number {
  const attempts = goal.attempts ?? [];
  let count = 0;
  for (let i = attempts.length - 1; i >= 0; i--) {
    if (!attempts[i].success) count++;
    else break;
  }
  return count;
}

function getNextIncompleteStep(goal: Goal): GoalStep | undefined {
  return (goal.steps ?? []).find((s) => !s.completed);
}

function slugify(title: string): string {
  return title.toLowerCase().replace(/\s+/g, "-").replace(/[^a-z0-9-]/g, "").slice(0, 60);
}

// Wraps memory saveGoal and notifies UI (replaces apiPost("/goals/save", ...))
function persistGoal(goal: Goal): void {
  saveGoal(goal);
  uiGoalsUpdated();
}

// ── Note with embedding ───────────────────────────────────────────────────────

async function saveNoteWithEmbedding(title: string, content: string): Promise<void> {
  addNote(title, content);
  uiNotesUpdated();
  if (!config.embeddingsEnabled) return;
  try {
    const embedding = await embedText(`${title} ${content}`);
    const id = title.toLowerCase().replace(/\s+/g, "-").replace(/[^a-z0-9-]/g, "").slice(0, 60);
    setNoteEmbedding(id, embedding);
  } catch (err) {
    console.warn("[Orchestrator] Embedding failed for note:", err instanceof Error ? err.message : err);
  }
}

// ── Re-assess hint ────────────────────────────────────────────────────────────

let _reassessHint: string | null = null;

// ── Heartbeat ─────────────────────────────────────────────────────────────────

let heartbeatInterval: ReturnType<typeof setInterval> | null = null;
let currentReasoning = "";
let currentGoalTitle = "";

function startHeartbeat() {
  heartbeatInterval = setInterval(() => {
    uiOrchestratorStatus(true, currentReasoning, currentGoalTitle);
  }, config.heartbeatIntervalMs);
}

function sendHeartbeat(reasoning: string, goalTitle: string) {
  currentReasoning = reasoning;
  currentGoalTitle = goalTitle;
  uiOrchestratorStatus(true, reasoning, goalTitle);
}

// ── Task completion waiting (replaces SSE inter-process wire) ─────────────────

type WaitResult =
  | { result: string; interrupted: false; userStopped?: false; userIntervention?: false }
  | { result: string; interrupted: true; userStopped?: false; userIntervention?: false }
  | { result: string; interrupted: false; userStopped: true; userIntervention?: false }
  | { result: string; interrupted: false; userStopped?: false; userIntervention: true; interventionMessage: string; pauseGoal: boolean };

function waitForTaskCompleteWithInterrupt(
  currentGoalPriority: number,
  interruptible: boolean,
): Promise<WaitResult> {
  return new Promise((resolve) => {
    const logLines: string[] = [];
    let settled = false;
    let unsubscribe: (() => void) | null = null;

    function settle(value: WaitResult) {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (priorityCheckTimer) clearInterval(priorityCheckTimer);
      unsubscribe?.();
      resolve(value);
    }

    // 5-minute timeout
    const timeout = setTimeout(() => {
      settle({ result: logLines.slice(-20).join("\n"), interrupted: false });
    }, 300_000);

    // Priority interrupt check
    let priorityCheckTimer: ReturnType<typeof setInterval> | null = null;
    if (interruptible) {
      priorityCheckTimer = setInterval(() => {
        try {
          const goals = getGoals();
          const higherPriority = goals.filter((g) => g.status === "active" && g.priority > currentGoalPriority);
          if (higherPriority.length > 0 && !settled) {
            console.log(`[Orchestrator] Higher-priority goal found (P${higherPriority[0].priority}). Interrupting.`);
            triggerStop();
            settle({ result: logLines.slice(-10).join("\n"), interrupted: true });
          }
        } catch { /* ignore transient errors */ }
      }, config.priorityCheckIntervalMs);
    }

    // Subscribe to in-process agent events (replaces SSE stream)
    unsubscribe = onAgentEvent((type, data) => {
      if (type === "log" || type === "warn" || type === "error") {
        logLines.push(data);
      }
      if (type === "ready") {
        settle({ result: logLines.slice(-20).join("\n"), interrupted: false });
      }
      if (type === "user_stopped") {
        console.log("[Orchestrator] User manually stopped the task.");
        settle({ result: logLines.slice(-20).join("\n"), interrupted: false, userStopped: true });
      }
      if (type === "user_intervention") {
        try {
          const payload = JSON.parse(data) as { message: string; action: string };
          console.log(`[Orchestrator] User intervention: ${payload.action} — ${payload.message}`);
          settle({
            result: logLines.slice(-20).join("\n"),
            interrupted: false,
            userIntervention: true,
            interventionMessage: payload.message,
            pauseGoal: payload.action === "pause_goal",
          });
        } catch { /* ignore malformed */ }
      }
    });
  });
}

// ── Schedule activation ───────────────────────────────────────────────────────

function activateScheduledGoals(): void {
  const due = getDueGoals(new Date());
  for (const g of due) {
    console.log(`[Orchestrator] Scheduled goal activated: ${g.title}`);
    const updated = appendEvent(g, "scheduled_activated", `Re-activated by schedule: ${g.schedule}`);
    persistGoal({ ...updated, status: "active", scheduleLastActivatedAt: new Date().toISOString() });
  }
}

// ── Condition activation ──────────────────────────────────────────────────────

function activateConditionedGoals(): void {
  const ids = checkGoalConditions();
  const allGoals = getGoals();
  for (const id of ids) {
    const goal = allGoals.find((g) => g.id === id);
    if (!goal) continue;
    console.log(`[Orchestrator] Condition met, activating: ${goal.title}`);
    const updated = appendEvent(goal, "condition_met", `Condition: ${goal.activationCondition?.type} → ${goal.activationCondition?.target}`);
    persistGoal({ ...updated, status: "active" });
  }
}

// ── Webhook notifications ─────────────────────────────────────────────────────

async function sendWebhook(milestone: string, payload: Record<string, unknown>): Promise<void> {
  if (!config.webhookUrl || !config.webhookMilestones.includes(milestone)) return;
  try {
    await fetch(config.webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ milestone, timestamp: new Date().toISOString(), source: "geminicua-orchestrator", ...payload }),
    });
    console.log(`[Orchestrator] Webhook sent: ${milestone}`);
  } catch (err) {
    console.warn("[Orchestrator] Webhook failed:", err instanceof Error ? err.message : err);
  }
}

// ── Note summarization ────────────────────────────────────────────────────────

async function maybeSummarizeNotes(notes: Note[], alwaysRemember: string): Promise<void> {
  if (notes.length <= config.noteCountSummarizeThreshold) return;
  console.log(`[Orchestrator] Notes (${notes.length}) exceed threshold. Summarizing oldest 30...`);
  const sorted = [...notes].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const oldest = sorted.slice(0, 30);
  try {
    const result = await summarizeNotes(oldest, alwaysRemember);
    await saveNoteWithEmbedding(`Summary ${new Date().toISOString().slice(0, 10)}`, result.summaryContent);
    for (const id of result.noteIdsToDelete) {
      try { deleteNote(id); uiNotesUpdated(); } catch { /* ignore individual failures */ }
    }
    console.log(`[Orchestrator] Summarized ${result.noteIdsToDelete.length} notes into one.`);
  } catch (err) {
    console.warn("[Orchestrator] Summarization failed:", err instanceof Error ? err.message : err);
  }
}

// ── Self-goal creation ────────────────────────────────────────────────────────

async function createSelfGoals(
  proposals: GoalProposal[] | undefined,
  allGoals: Goal[],
  triggerGoal: Goal,
  triggerLabel: string,
): Promise<void> {
  if (!proposals || proposals.length === 0) return;
  const existingTitles = new Set(allGoals.map((g) => g.title.toLowerCase().trim()));

  for (const proposal of proposals) {
    const normTitle = proposal.title.toLowerCase().trim();
    if (existingTitles.has(normTitle)) {
      console.log(`[Orchestrator] Self-goal skipped (duplicate): "${proposal.title}"`);
      continue;
    }
    const id = slugify(proposal.title) + "-" + Date.now().toString(36);
    const priority = Math.max(1, Math.min(5, Math.round(proposal.priority)));

    saveGoal({ id, title: proposal.title, description: proposal.description, priority, status: "active", createdAt: new Date().toISOString().slice(0, 10) });
    uiGoalsUpdated();

    existingTitles.add(normTitle);
    console.log(`[Orchestrator] Self-created goal [P${priority}]: "${proposal.title}" (via ${triggerLabel})`);

    const updated = appendEvent(triggerGoal, "self_goal_created", `Created goal "${proposal.title}" (${triggerLabel})`);
    persistGoal(updated);

    await sendWebhook("goal_created", { goalTitle: proposal.title, description: proposal.description, priority, triggeredBy: triggerGoal.title, trigger: triggerLabel });
  }
}

// ── Main loop ─────────────────────────────────────────────────────────────────

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runLoop() {
  console.log("[Orchestrator] Starting loop...");
  startHeartbeat();

  while (true) {
    try {
      // 0. Pause check
      if (getOrchestratorPaused()) {
        sendHeartbeat("Paused by user.", currentGoalTitle);
        await sleep(config.loopIntervalMs);
        continue;
      }

      // 1–2. Activate scheduled and conditioned goals
      try {
        activateScheduledGoals();
        activateConditionedGoals();
      } catch (err) {
        console.warn("[Orchestrator] Activation check failed:", err instanceof Error ? err.message : err);
      }

      // 3. Fetch context (synchronous — in-process)
      const allGoals = getGoals();
      const allNotes = getAllNotes();
      let alwaysRememberText = getAlwaysRemember();

      const activeGoals = allGoals
        .filter((g) => g.status === "active")
        .sort((a, b) => b.priority - a.priority);

      // 4. No active goals
      if (activeGoals.length === 0) {
        sendHeartbeat("No active goals — waiting.", "");
        await sleep(config.loopIntervalMs);
        continue;
      }

      // 5. Select highest-priority goal
      let goal = activeGoals[0];

      // 6. Goal decomposition
      if (!goal.steps || goal.steps.length === 0) {
        console.log(`[Orchestrator] Decomposing goal: ${goal.title}`);
        try {
          const decomposed = await decomposeGoal(goal, alwaysRememberText);
          if (decomposed.steps.length > 0) {
            const steps = decomposed.steps.map((s) => ({
              id: slugify(s.title), title: s.title, taskPrompt: s.taskPrompt, completed: false,
            }));
            goal = appendEvent(goal, "decomposed", `${steps.length} steps: ${decomposed.reasoning.slice(0, 100)}`);
            goal = { ...goal, steps };
            persistGoal(goal);
            console.log(`[Orchestrator] Decomposed into ${steps.length} steps.`);
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          console.warn("[Orchestrator] Decomposition failed:", msg);
          if (msg.includes("429") || msg.toLowerCase().includes("resource exhausted")) {
            await sleep(config.loopIntervalMs);
            continue;
          }
        }
      }

      // 7. Find next step
      const nextStep = getNextIncompleteStep(goal);
      const allStepsDone = (goal.steps ?? []).length > 0 && !nextStep;

      // 8. Select relevant notes via embeddings
      const queryText = `${goal.title} ${nextStep?.title ?? ""}`.trim();
      const relevantNotes = await findRelevantNotes(queryText, allNotes);

      // 9. Consecutive failures → reflection
      const consecutiveFailures = getConsecutiveFailures(goal);
      let reflection: string | undefined;

      if (consecutiveFailures >= config.maxConsecutiveFailuresBeforeReflection) {
        console.log(`[Orchestrator] ${consecutiveFailures} consecutive failures. Reflecting...`);
        try {
          const ref = await reflectOnFailure(goal, goal.attempts ?? [], alwaysRememberText);
          reflection = ref.newStrategy;
          goal = appendEvent(goal, "reflection", `${ref.reasoning.slice(0, 100)} → Strategy: ${ref.newStrategy.slice(0, 100)}`);

          if (ref.shouldPauseGoal) {
            console.log(`[Orchestrator] Goal appears blocked. Pausing: ${goal.title}`);
            goal = { ...goal, status: "paused" };
            persistGoal(goal);
            await sendWebhook("goal_blocked", { goalTitle: goal.title, reason: ref.reasoning });
            await sleep(config.loopIntervalMs);
            continue;
          }
          persistGoal(goal);
        } catch (err) {
          console.warn("[Orchestrator] Reflection failed:", err instanceof Error ? err.message : err);
        }
      }

      if (allStepsDone) {
        console.log(`[Orchestrator] All steps complete for: ${goal.title}. Re-evaluating...`);
      }

      // 10. Decide next task
      const hint = _reassessHint ?? undefined;
      _reassessHint = null;
      const decision = await decideNextTask(activeGoals, relevantNotes, alwaysRememberText, { reflection, nextStep, hint });
      sendHeartbeat(decision.reasoning, goal.title);
      console.log(`[Orchestrator] Reasoning: ${decision.reasoning}`);

      // 11. Priority interrupt — re-check after decision
      const freshGoals = getGoals();
      const freshActive = freshGoals.filter((g) => g.status === "active").sort((a, b) => b.priority - a.priority);
      if (freshActive.length > 0 && freshActive[0].id !== goal.id && freshActive[0].priority > goal.priority) {
        console.log(`[Orchestrator] Higher-priority goal found before submit. Switching to: ${freshActive[0].title}`);
        await sleep(1000);
        continue;
      }

      // 12. Pre-task notes
      for (const note of decision.notesToSave) {
        await saveNoteWithEmbedding(note.title, note.content);
      }

      // 12b. Self-goals from decision
      await createSelfGoals(decision.goalsToCreate, allGoals, goal, "decideNextTask");

      // 13. Deliberate wait
      if (!decision.nextTask && decision.waitSeconds && decision.waitSeconds > 0) {
        const secs = Math.min(decision.waitSeconds, 300);
        console.log(`[Orchestrator] Waiting ${secs}s: ${decision.reasoning}`);
        sendHeartbeat(`Waiting ${secs}s: ${decision.reasoning}`, goal.title);
        await sleep(secs * 1000);
        continue;
      }

      if (!decision.nextTask) {
        console.log("[Orchestrator] No task needed. Sleeping...");
        await sleep(config.loopIntervalMs);
        continue;
      }

      // 14. Check if busy
      if (isAgentBusy()) {
        console.log("[Orchestrator] Browser agent busy. Waiting...");
        await sleep(config.loopIntervalMs);
        continue;
      }

      // 15. Set up completion listener BEFORE starting the task (no race condition)
      const waitPromise = waitForTaskCompleteWithInterrupt(goal.priority, goal.interruptible !== false);

      // 16. Submit task
      console.log(`[Orchestrator] Submitting: ${decision.nextTask.slice(0, 100)}`);
      runAgentTask(decision.nextTask, alwaysRememberText).catch((err) => {
        console.warn("[Orchestrator] Task error:", err instanceof Error ? err.message : err);
      });
      try { recordOrchestratorDecision({ task: decision.nextTask.slice(0, 200), reasoning: decision.reasoning.slice(0, 200), goalTitle: goal.title }); } catch { /* ignore */ }
      goal = appendEvent(goal, "task_started", decision.nextTask.slice(0, 150));
      persistGoal(goal);
      await sendWebhook("task_started", { goalTitle: goal.title, task: decision.nextTask.slice(0, 200) });

      // 17. Wait for completion
      const waitResult = await waitPromise;

      if (waitResult.interrupted) {
        console.log("[Orchestrator] Task was interrupted by higher-priority goal.");
        goal = appendEvent(goal, "task_failed", "Interrupted by higher-priority goal");
        persistGoal(goal);
        continue;
      }

      if (waitResult.userStopped) {
        console.log("[Orchestrator] User manually stopped task — will re-assess.");
        goal = appendEvent(goal, "task_failed", "User manually stopped — page state may have changed");
        persistGoal(goal);
        _reassessHint = "The user just stopped the agent mid-task. The page state may have changed — the user may have fixed something manually. Observe the current page state before deciding your next action. Do not blindly retry the same approach.";
        continue;
      }

      if (waitResult.userIntervention) {
        if (waitResult.pauseGoal) {
          console.log(`[Orchestrator] Goal paused by user: ${waitResult.interventionMessage}`);
          goal = appendEvent(goal, "paused", `User blocked goal: ${waitResult.interventionMessage}`);
          goal = { ...goal, status: "paused" };
          persistGoal(goal);
          continue;
        } else {
          console.log(`[Orchestrator] User fixed something: ${waitResult.interventionMessage}. Continuing.`);
          goal = appendEvent(goal, "task_failed", `User intervened: ${waitResult.interventionMessage}`);
          persistGoal(goal);
          alwaysRememberText = `${alwaysRememberText}\n[User intervention: ${waitResult.interventionMessage}. User fixed something manually — reassess current page state before continuing.]`.trim();
          continue;
        }
      }

      const taskResult = waitResult.result;
      console.log("[Orchestrator] Task completed.");

      // 18. Process result
      const resultDecision = await processResult(decision.nextTask, taskResult, goal, alwaysRememberText);
      const attempt: GoalAttempt = {
        taskPrompt: decision.nextTask,
        success: resultDecision.success,
        timestamp: new Date().toISOString(),
      };
      goal = appendAttempt(goal, attempt);
      goal = appendEvent(goal, resultDecision.success ? "task_completed" : "task_failed", taskResult.slice(0, 200));

      // 19. Mark step complete
      if (nextStep && resultDecision.success) {
        goal = markStepComplete(goal, nextStep.id, taskResult.slice(0, 200));
        goal = appendEvent(goal, "step_completed", nextStep.title);
        const completedCount = (goal.steps ?? []).filter((s) => s.completed).length;
        const totalSteps = (goal.steps ?? []).length;
        console.log(`[Orchestrator] Step ${completedCount}/${totalSteps} complete: ${nextStep.title}`);
        await sendWebhook("step_completed", { goalTitle: goal.title, step: nextStep.title, progress: `${completedCount}/${totalSteps}` });
      }

      // 20. Save findings
      for (const note of resultDecision.notesToSave) {
        await saveNoteWithEmbedding(note.title, note.content);
      }

      // 20b. Self-goals from result
      await createSelfGoals(resultDecision.goalsToCreate, allGoals, goal, "processResult");

      // 21. Update progress
      if (resultDecision.goalProgress) {
        goal = { ...goal, progress: resultDecision.goalProgress };
      }

      // 22. Completion check
      const allStepsNowDone = (goal.steps ?? []).length > 0 && (goal.steps ?? []).every((s) => s.completed);
      if (resultDecision.isGoalComplete || allStepsNowDone) {
        console.log(`[Orchestrator] Goal complete: ${goal.title}`);
        try {
          const report = await generateGoalReport(goal, relevantNotes, alwaysRememberText);
          await saveNoteWithEmbedding(`Report: ${goal.title}`, report.summary);
          goal = appendEvent(goal, "completed", report.timelineDescription);
          persistGoal(goal);
          setGoalStatus(goal.id, "completed");
          uiGoalsUpdated();
          await sendWebhook("goal_completed", { goalTitle: goal.title, summary: report.summary.slice(0, 500), keyFindings: report.keyFindings });
        } catch (err) {
          console.warn("[Orchestrator] Report generation failed:", err instanceof Error ? err.message : err);
          goal = appendEvent(goal, "completed", "Goal completed.");
          persistGoal(goal);
          setGoalStatus(goal.id, "completed");
          uiGoalsUpdated();
        }
      } else {
        persistGoal(goal);
      }

      // 23. Note summarization
      const freshNotes = getAllNotes();
      await maybeSummarizeNotes(freshNotes, alwaysRememberText);

      // 24. User notification
      if (resultDecision.notification) {
        console.log(`[Orchestrator] Notification: ${resultDecision.notification}`);
        await sendWebhook("task_completed", { goalTitle: goal.title, notification: resultDecision.notification });
      }

    } catch (err) {
      console.error("[Orchestrator] Loop error:", err instanceof Error ? err.message : err);
    }

    await sleep(config.loopIntervalMs);
  }
}

export async function runOrchestratorLoop(): Promise<void> {
  if (!config.googleApiKey) {
    console.log("[Orchestrator] GOOGLE_API_KEY not set — orchestrator disabled.");
    return;
  }
  console.log(`[Orchestrator] Model: ${config.orchestratorModel} | Interval: ${config.loopIntervalMs}ms | Embeddings: ${config.embeddingsEnabled}`);
  console.log(`[Orchestrator] Summarize at: ${config.noteCountSummarizeThreshold} notes | Reflect after: ${config.maxConsecutiveFailuresBeforeReflection} failures`);

  process.on("SIGINT", () => {
    if (heartbeatInterval) clearInterval(heartbeatInterval);
    uiOrchestratorStatus(false);
  });

  await runLoop();
}
