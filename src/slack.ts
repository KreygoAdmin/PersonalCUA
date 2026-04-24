import { App } from "@slack/bolt";
import { saveGoal } from "./memory.js";
import { uiGoalsUpdated, getOrchestratorHeartbeat } from "./ui.js";
import { runAgentTask, isAgentBusy } from "./agent.js";

const HELP = `Commands:
• *status* — show current orchestrator state
• *goal: <title> | <description>* — add a new goal (priority 3)
• *goal: <title> | <description> | <priority>* — add a goal with priority 1–5
• anything else → sent as a browser prompt immediately`;

export function startSlackBot(botToken: string, appToken: string): void {
  const app = new App({
    token: botToken,
    appToken: appToken,
    socketMode: true,
  });

  // Strip @mention prefix if present
  function stripMention(text: string): string {
    return text.replace(/^<@[A-Z0-9]+>\s*/i, "").trim();
  }

  async function handleText(text: string, say: (msg: string) => Promise<unknown>) {
    try {
      // --- status ---
      if (/^status$/i.test(text)) {
        const heartbeat = getOrchestratorHeartbeat();
        const lines = [`*Status:* ${isAgentBusy() ? "🟠 busy" : "🟢 idle"}`];
        if (heartbeat.currentGoal) lines.push(`*Goal:* ${heartbeat.currentGoal}`);
        if (heartbeat.reasoning) lines.push(`*Reasoning:* ${heartbeat.reasoning}`);
        await say(lines.join("\n"));
        return;
      }

      // --- help ---
      if (/^help$/i.test(text)) {
        await say(HELP);
        return;
      }

      // --- goal: title | description | priority? ---
      const goalMatch = text.match(/^goal:\s*(.+?)(?:\s*\|\s*(.+?))?(?:\s*\|\s*([1-5]))?$/i);
      if (goalMatch) {
        const title = goalMatch[1].trim();
        const description = goalMatch[2]?.trim() ?? title;
        const priority = goalMatch[3] ? parseInt(goalMatch[3], 10) : 3;
        saveGoal({ title, description, priority, status: "active" });
        uiGoalsUpdated();
        await say(`✅ Goal added: *${title}* (priority ${priority})`);
        return;
      }

      // --- default: submit as prompt ---
      runAgentTask(text, "").catch((err: unknown) => {
        console.error("[Slack] Task error:", err instanceof Error ? err.message : err);
      });
      const preview = text.length > 120 ? text.slice(0, 120) + "…" : text;
      await say(`▶️ Sent to browser: _${preview}_`);

    } catch (err) {
      await say(`❌ Error: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  app.message(async ({ message, say }) => {
    if ((message as { subtype?: string }).subtype) return;
    const raw = ((message as { text?: string }).text ?? "").trim();
    const text = stripMention(raw);
    if (!text) return;
    await handleText(text, say);
  });

  app.event("app_mention", async ({ event, say }) => {
    const text = stripMention(event.text ?? "").trim();
    if (!text) { await say(HELP); return; }
    await handleText(text, say);
  });

  app.start()
    .then(() => console.log("[Orchestrator] Slack bot connected (Socket Mode)."))
    .catch((err: unknown) => console.error("[Orchestrator] Slack bot failed:", err instanceof Error ? err.message : err));
}
