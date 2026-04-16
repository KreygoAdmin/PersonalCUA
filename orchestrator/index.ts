import "dotenv/config";
import { config } from "./config.js";
import {
  decideNextTask, processResult, decomposeGoal, reflectOnFailure,
  generateGoalReport, summarizeNotes, embedText,
  type Goal, type GoalStep, type GoalAttempt, type GoalEvent, type Note, type GoalProposal,
} from "./gemini.js";
import { findRelevantNotes } from "./embeddings.js";

const BASE = config.browserAgentUrl;

// ── HTTP helpers ──────────────────────────────────────────────────────────────

async function apiGet<T>(path: string): Promise<T> {
  const res = await fetch(`${BASE}${path}`);
  if (!res.ok) throw new Error(`GET ${path} → ${res.status}`);
  return res.json() as Promise<T>;
}

async function apiPost(path: string, body: unknown): Promise<void> {
  const res = await fetch(`${BASE}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`POST ${path} → ${res.status}`);
}

// ── Goal mutation helpers (read-modify-write via API) ─────────────────────────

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

async function saveGoal(goal: Goal): Promise<void> {
  await apiPost("/goals/save", goal);
}

// ── Note with embedding ───────────────────────────────────────────────────────

async function saveNoteWithEmbedding(title: string, content: string): Promise<void> {
  await apiPost("/notes/save", { title, content });
  if (!config.embeddingsEnabled) return;
  try {
    const embedding = await embedText(`${title} ${content}`);
    const id = title.toLowerCase().replace(/\s+/g, "-").replace(/[^a-z0-9-]/g, "").slice(0, 60);
    await apiPost("/notes/embed", { id, embedding });
  } catch (err) {
    console.warn("[Orchestrator] Embedding failed for note:", err instanceof Error ? err.message : err);
  }
}

// ── Heartbeat ─────────────────────────────────────────────────────────────────

let heartbeatInterval: ReturnType<typeof setInterval> | null = null;
let currentReasoning = "";
let currentGoalTitle = "";

function startHeartbeat() {
  heartbeatInterval = setInterval(async () => {
    try {
      await apiPost("/orchestrator-heartbeat", { reasoning: currentReasoning, currentGoal: currentGoalTitle });
    } catch { /* browser agent may be restarting */ }
  }, config.heartbeatIntervalMs);
}

async function sendHeartbeat(reasoning: string, goalTitle: string) {
  currentReasoning = reasoning;
  currentGoalTitle = goalTitle;
  try { await apiPost("/orchestrator-heartbeat", { reasoning, currentGoal: goalTitle }); } catch { /* ignore */ }
}

// ── SSE task completion with priority-interrupt racing ────────────────────────

function waitForTaskCompleteWithInterrupt(
  currentGoalPriority: number,
  interruptible: boolean,
): Promise<{ result: string; interrupted: boolean }> {
  return new Promise((resolve) => {
    const logLines: string[] = [];
    let settled = false;
    const ctrl = new AbortController();

    // Timeout after 5 min
    const timeout = setTimeout(() => {
      if (!settled) { settled = true; ctrl.abort(); resolve({ result: logLines.slice(-20).join("\n"), interrupted: false }); }
    }, 300_000);

    // Priority interrupt check
    let priorityCheckTimer: ReturnType<typeof setInterval> | null = null;
    if (interruptible) {
      priorityCheckTimer = setInterval(async () => {
        try {
          const goals = await apiGet<Goal[]>("/goals");
          const higherPriority = goals.filter((g) => g.status === "active" && g.priority > currentGoalPriority);
          if (higherPriority.length > 0 && !settled) {
            console.log(`[Orchestrator] Higher-priority goal found (P${higherPriority[0].priority}). Interrupting.`);
            settled = true;
            clearTimeout(timeout);
            clearInterval(priorityCheckTimer!);
            ctrl.abort();
            try { await apiPost("/stop", {}); } catch { /* ignore */ }
            resolve({ result: logLines.slice(-10).join("\n"), interrupted: true });
          }
        } catch { /* ignore transient errors */ }
      }, config.priorityCheckIntervalMs);
    }

    fetch(`${BASE}/events`, { signal: ctrl.signal })
      .then(async (res) => {
        const reader = res.body?.getReader();
        if (!reader) { resolve({ result: "", interrupted: false }); return; }
        const decoder = new TextDecoder();
        let buf = "";
        let lastEventType = "";
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          const lines = buf.split("\n");
          buf = lines.pop() ?? "";
          for (const line of lines) {
            if (line.startsWith("event: ")) lastEventType = line.slice(7).trim();
            if (line.startsWith("data: ") && (lastEventType === "log" || lastEventType === "warn" || lastEventType === "error")) {
              logLines.push(line.slice(6));
            }
            if (lastEventType === "ready" && !settled) {
              settled = true;
              clearTimeout(timeout);
              if (priorityCheckTimer) clearInterval(priorityCheckTimer);
              ctrl.abort();
              resolve({ result: logLines.slice(-20).join("\n"), interrupted: false });
              return;
            }
          }
        }
        if (!settled) { settled = true; clearTimeout(timeout); if (priorityCheckTimer) clearInterval(priorityCheckTimer); resolve({ result: logLines.slice(-20).join("\n"), interrupted: false }); }
      })
      .catch((err) => {
        if (!settled && err.name !== "AbortError") {
          settled = true;
          clearTimeout(timeout);
          if (priorityCheckTimer) clearInterval(priorityCheckTimer);
          resolve({ result: logLines.slice(-10).join("\n"), interrupted: false });
        }
      });
  });
}

// ── Schedule checking (mirrors getDueTasks logic) ─────────────────────────────

async function activateScheduledGoals(goals: Goal[]): Promise<void> {
  const due = await apiGet<Goal[]>("/goals/due");
  for (const g of due) {
    console.log(`[Orchestrator] Scheduled goal activated: ${g.title}`);
    const updated = appendEvent(g, "scheduled_activated", `Re-activated by schedule: ${g.schedule}`);
    await saveGoal({ ...updated, status: "active", scheduleLastActivatedAt: new Date().toISOString() });
  }
}

// ── Condition checking ────────────────────────────────────────────────────────

async function activateConditionedGoals(): Promise<void> {
  const ids = await apiGet<string[]>("/goals/conditions");
  for (const id of ids) {
    const goals = await apiGet<Goal[]>("/goals");
    const goal = goals.find((g) => g.id === id);
    if (!goal) continue;
    console.log(`[Orchestrator] Condition met, activating: ${goal.title}`);
    const updated = appendEvent(goal, "condition_met", `Condition: ${goal.activationCondition?.type} → ${goal.activationCondition?.target}`);
    await saveGoal({ ...updated, status: "active" });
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
      try { await apiPost("/notes/delete", { id }); } catch { /* ignore individual failures */ }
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

    await apiPost("/goals/save", {
      id,
      title: proposal.title,
      description: proposal.description,
      priority,
      status: "active",
      createdAt: new Date().toISOString().slice(0, 10),
    });

    existingTitles.add(normTitle);
    console.log(`[Orchestrator] Self-created goal [P${priority}]: "${proposal.title}" (via ${triggerLabel})`);

    const updated = appendEvent(triggerGoal, "self_goal_created", `Created goal "${proposal.title}" (${triggerLabel})`);
    await saveGoal(updated);

    await sendWebhook("goal_created", {
      goalTitle: proposal.title,
      description: proposal.description,
      priority,
      triggeredBy: triggerGoal.title,
      trigger: triggerLabel,
    });
  }
}

// ── Main loop ─────────────────────────────────────────────────────────────────

async function runLoop() {
  console.log("[Orchestrator] Starting loop...");
  startHeartbeat();

  while (true) {
    try {
      // 1–2. Activate scheduled and conditioned goals
      try {
        const allGoals = await apiGet<Goal[]>("/goals");
        await activateScheduledGoals(allGoals);
        await activateConditionedGoals();
      } catch (err) {
        console.warn("[Orchestrator] Activation check failed:", err instanceof Error ? err.message : err);
      }

      // 3. Fetch context
      const [allGoals, allNotes, arRes] = await Promise.all([
        apiGet<Goal[]>("/goals"),
        apiGet<Note[]>("/notes"),
        apiGet<{ text: string }>("/always-remember"),
      ]);

      const activeGoals = allGoals
        .filter((g) => g.status === "active")
        .sort((a, b) => b.priority - a.priority);

      // 4. No active goals
      if (activeGoals.length === 0) {
        await sendHeartbeat("No active goals — waiting.", "");
        await sleep(config.loopIntervalMs);
        continue;
      }

      // 5. Select highest-priority goal
      let goal = activeGoals[0];

      // 6. Goal decomposition (if no steps yet)
      if (!goal.steps || goal.steps.length === 0) {
        console.log(`[Orchestrator] Decomposing goal: ${goal.title}`);
        try {
          const decomposed = await decomposeGoal(goal, arRes.text);
          if (decomposed.steps.length > 0) {
            const steps = decomposed.steps.map((s) => ({
              id: slugify(s.title),
              title: s.title,
              taskPrompt: s.taskPrompt,
              completed: false,
            }));
            goal = appendEvent(goal, "decomposed", `${steps.length} steps: ${decomposed.reasoning.slice(0, 100)}`);
            goal = { ...goal, steps };
            await saveGoal(goal);
            console.log(`[Orchestrator] Decomposed into ${steps.length} steps.`);
          }
        } catch (err) {
          console.warn("[Orchestrator] Decomposition failed:", err instanceof Error ? err.message : err);
        }
      }

      // 7. Find next step
      const nextStep = getNextIncompleteStep(goal);
      const allStepsDone = (goal.steps ?? []).length > 0 && !nextStep;

      // 8. Select relevant notes via embeddings
      const queryText = `${goal.title} ${nextStep?.title ?? ""}`.trim();
      const relevantNotes = await findRelevantNotes(queryText, allNotes);

      // 9. Check consecutive failures → reflection
      const consecutiveFailures = getConsecutiveFailures(goal);
      let reflection: string | undefined;

      if (consecutiveFailures >= config.maxConsecutiveFailuresBeforeReflection) {
        console.log(`[Orchestrator] ${consecutiveFailures} consecutive failures. Reflecting...`);
        try {
          const ref = await reflectOnFailure(goal, goal.attempts ?? [], arRes.text);
          reflection = ref.newStrategy;
          goal = appendEvent(goal, "reflection", `${ref.reasoning.slice(0, 100)} → Strategy: ${ref.newStrategy.slice(0, 100)}`);

          if (ref.shouldPauseGoal) {
            console.log(`[Orchestrator] Goal appears blocked. Pausing: ${goal.title}`);
            goal = { ...goal, status: "paused" };
            await saveGoal(goal);
            await sendWebhook("goal_blocked", { goalTitle: goal.title, reason: ref.reasoning });
            await sleep(config.loopIntervalMs);
            continue;
          }
          await saveGoal(goal);
        } catch (err) {
          console.warn("[Orchestrator] Reflection failed:", err instanceof Error ? err.message : err);
        }
      }

      // Re-evaluate if all steps done
      if (allStepsDone) {
        console.log(`[Orchestrator] All steps complete for: ${goal.title}. Re-evaluating...`);
      }

      // 10. Decide next task
      const decision = await decideNextTask(activeGoals, relevantNotes, arRes.text, { reflection, nextStep });
      await sendHeartbeat(decision.reasoning, goal.title);
      console.log(`[Orchestrator] Reasoning: ${decision.reasoning}`);

      // 11. Priority interruption — re-check after decision (goals may have changed)
      const freshGoals = await apiGet<Goal[]>("/goals");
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

      // 12b. Create any new goals the model proposed
      await createSelfGoals(decision.goalsToCreate, allGoals, goal, "decideNextTask");

      // 13. Nothing to do
      if (!decision.nextTask) {
        console.log("[Orchestrator] No task needed. Sleeping...");
        await sleep(config.loopIntervalMs);
        continue;
      }

      // 14. Check if busy
      const status = await apiGet<{ busy: boolean }>("/status");
      if (status.busy) {
        console.log("[Orchestrator] Browser agent busy. Waiting...");
        await sleep(config.loopIntervalMs);
        continue;
      }

      // 15. Submit task
      console.log(`[Orchestrator] Submitting: ${decision.nextTask.slice(0, 100)}`);
      await apiPost("/prompt", { prompt: decision.nextTask, alwaysRemember: arRes.text });
      goal = appendEvent(goal, "task_started", decision.nextTask.slice(0, 150));
      await saveGoal(goal);
      await sendWebhook("task_started", { goalTitle: goal.title, task: decision.nextTask.slice(0, 200) });

      // 16. Wait for completion (with priority interrupt)
      const { result: taskResult, interrupted } = await waitForTaskCompleteWithInterrupt(
        goal.priority,
        goal.interruptible !== false,
      );

      if (interrupted) {
        console.log("[Orchestrator] Task was interrupted by higher-priority goal.");
        goal = appendEvent(goal, "task_failed", "Interrupted by higher-priority goal");
        await saveGoal(goal);
        continue; // loop will pick up higher-priority goal
      }

      console.log("[Orchestrator] Task completed.");

      // 17. Process result
      const resultDecision = await processResult(decision.nextTask, taskResult, goal, arRes.text);
      const attempt: GoalAttempt = {
        taskPrompt: decision.nextTask,
        success: resultDecision.success,
        timestamp: new Date().toISOString(),
      };
      goal = appendAttempt(goal, attempt);
      goal = appendEvent(goal, resultDecision.success ? "task_completed" : "task_failed", taskResult.slice(0, 200));

      // 18. Mark step complete
      if (nextStep && resultDecision.success) {
        goal = markStepComplete(goal, nextStep.id, taskResult.slice(0, 200));
        goal = appendEvent(goal, "step_completed", nextStep.title);
        const completedCount = (goal.steps ?? []).filter((s) => s.completed).length;
        const totalSteps = (goal.steps ?? []).length;
        console.log(`[Orchestrator] Step ${completedCount}/${totalSteps} complete: ${nextStep.title}`);
        await sendWebhook("step_completed", {
          goalTitle: goal.title,
          step: nextStep.title,
          progress: `${completedCount}/${totalSteps}`,
        });
      }

      // 19. Save findings with embeddings
      for (const note of resultDecision.notesToSave) {
        await saveNoteWithEmbedding(note.title, note.content);
      }

      // 19b. Create any follow-up goals the model proposed from the result
      await createSelfGoals(resultDecision.goalsToCreate, allGoals, goal, "processResult");

      // 20. Update goal progress
      if (resultDecision.goalProgress) {
        goal = { ...goal, progress: resultDecision.goalProgress };
      }

      // 21. Completion check
      const allStepsNowDone = (goal.steps ?? []).length > 0 && (goal.steps ?? []).every((s) => s.completed);
      if (resultDecision.isGoalComplete || allStepsNowDone) {
        console.log(`[Orchestrator] Goal complete: ${goal.title}`);
        // Generate report
        try {
          const report = await generateGoalReport(goal, relevantNotes, arRes.text);
          await saveNoteWithEmbedding(`Report: ${goal.title}`, report.summary);
          goal = appendEvent(goal, "completed", report.timelineDescription);
          await saveGoal(goal);
          await apiPost("/goals/complete", { id: goal.id });
          await sendWebhook("goal_completed", {
            goalTitle: goal.title,
            summary: report.summary.slice(0, 500),
            keyFindings: report.keyFindings,
          });
        } catch (err) {
          console.warn("[Orchestrator] Report generation failed:", err instanceof Error ? err.message : err);
          goal = appendEvent(goal, "completed", "Goal completed.");
          await saveGoal(goal);
          await apiPost("/goals/complete", { id: goal.id });
        }
      } else {
        await saveGoal(goal);
      }

      // 22. Note summarization
      const freshNotes = await apiGet<Note[]>("/notes");
      await maybeSummarizeNotes(freshNotes, arRes.text);

      // 23. User notification
      if (resultDecision.notification) {
        console.log(`[Orchestrator] Notification: ${resultDecision.notification}`);
        await sendWebhook("task_completed", {
          goalTitle: goal.title,
          notification: resultDecision.notification,
        });
      }

    } catch (err) {
      console.error("[Orchestrator] Loop error:", err instanceof Error ? err.message : err);
    }

    await sleep(config.loopIntervalMs);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ── Entry point ───────────────────────────────────────────────────────────────

if (!config.googleApiKey) {
  console.error("[Orchestrator] GOOGLE_API_KEY is not set. Copy .env.example to .env and fill in the key.");
  process.exit(1);
}

if (config.slackBotToken && config.slackAppToken) {
  const { startSlackBot } = await import("./slack.js");
  startSlackBot(BASE, config.slackBotToken, config.slackAppToken);
} else {
  console.log("[Orchestrator] Slack disabled (SLACK_BOT_TOKEN / SLACK_APP_TOKEN not set).");
}

console.log(`[Orchestrator] Connecting to ${BASE}`);
console.log(`[Orchestrator] Model: ${config.model} | Interval: ${config.loopIntervalMs}ms | Embeddings: ${config.embeddingsEnabled}`);
console.log(`[Orchestrator] Summarize at: ${config.noteCountSummarizeThreshold} notes | Reflect after: ${config.maxConsecutiveFailuresBeforeReflection} failures`);

runLoop().catch((err) => {
  console.error("[Orchestrator] Fatal:", err);
  process.exit(1);
});

process.on("SIGINT", () => {
  if (heartbeatInterval) clearInterval(heartbeatInterval);
  fetch(`${BASE}/orchestrator-heartbeat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ connected: false }),
  }).catch(() => {});
  process.exit(0);
});
