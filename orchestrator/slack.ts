import { App } from "@slack/bolt";

const HELP = `Commands:
• *status* — show current orchestrator state
• *goal: <title> | <description>* — add a new goal (priority 3)
• *goal: <title> | <description> | <priority>* — add a goal with priority 1–5
• anything else → sent as a browser prompt immediately`;

export function startSlackBot(baseUrl: string, botToken: string, appToken: string): void {
  const app = new App({
    token: botToken,
    appToken: appToken,
    socketMode: true,
  });

  async function apiGet<T>(path: string): Promise<T> {
    const res = await fetch(`${baseUrl}${path}`);
    if (!res.ok) throw new Error(`GET ${path} → ${res.status}`);
    return res.json() as Promise<T>;
  }

  async function apiPost(path: string, body: unknown): Promise<void> {
    const res = await fetch(`${baseUrl}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`POST ${path} → ${res.status}`);
  }

  // Strip @mention prefix if present (e.g. "<@U123> status" → "status")
  function stripMention(text: string): string {
    return text.replace(/^<@[A-Z0-9]+>\s*/i, "").trim();
  }

  app.message(async ({ message, say }) => {
    // Ignore non-message subtypes (edits, deletions, etc.)
    if ((message as { subtype?: string }).subtype) return;

    const raw = ((message as { text?: string }).text ?? "").trim();
    const text = stripMention(raw);
    if (!text) return;

    try {
      // --- status ---
      if (/^status$/i.test(text)) {
        const status = await apiGet<{ busy: boolean }>("/status");
        const heartbeat = await apiGet<{ reasoning?: string; currentGoal?: string }>("/orchestrator-heartbeat").catch(() => ({}));
        const lines = [`*Status:* ${status.busy ? "🟠 busy" : "🟢 idle"}`];
        if ((heartbeat as { currentGoal?: string }).currentGoal) lines.push(`*Goal:* ${(heartbeat as { currentGoal?: string }).currentGoal}`);
        if ((heartbeat as { reasoning?: string }).reasoning) lines.push(`*Reasoning:* ${(heartbeat as { reasoning?: string }).reasoning}`);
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
        await apiPost("/goals/save", { title, description, priority, status: "active" });
        await say(`✅ Goal added: *${title}* (priority ${priority})`);
        return;
      }

      // --- default: submit as prompt ---
      await apiPost("/prompt", { prompt: text, alwaysRemember: "" });
      const preview = text.length > 120 ? text.slice(0, 120) + "…" : text;
      await say(`▶️ Sent to browser: _${preview}_`);

    } catch (err) {
      await say(`❌ Error: ${err instanceof Error ? err.message : String(err)}`);
    }
  });

  // Also respond to app_mention events (when bot is @-mentioned in a channel)
  app.event("app_mention", async ({ event, say }) => {
    const text = stripMention(event.text ?? "").trim();
    if (!text) {
      await say(HELP);
      return;
    }
    // Re-emit as a synthetic message by constructing the same logic inline
    // (just call the handler directly by forwarding to the message handler)
    try {
      if (/^status$/i.test(text)) {
        const status = await apiGet<{ busy: boolean }>("/status");
        const heartbeat = await apiGet<{ reasoning?: string; currentGoal?: string }>("/orchestrator-heartbeat").catch(() => ({}));
        const lines = [`*Status:* ${status.busy ? "🟠 busy" : "🟢 idle"}`];
        if ((heartbeat as { currentGoal?: string }).currentGoal) lines.push(`*Goal:* ${(heartbeat as { currentGoal?: string }).currentGoal}`);
        if ((heartbeat as { reasoning?: string }).reasoning) lines.push(`*Reasoning:* ${(heartbeat as { reasoning?: string }).reasoning}`);
        await say(lines.join("\n"));
        return;
      }
      if (/^help$/i.test(text)) { await say(HELP); return; }
      const goalMatch = text.match(/^goal:\s*(.+?)(?:\s*\|\s*(.+?))?(?:\s*\|\s*([1-5]))?$/i);
      if (goalMatch) {
        const title = goalMatch[1].trim();
        const description = goalMatch[2]?.trim() ?? title;
        const priority = goalMatch[3] ? parseInt(goalMatch[3], 10) : 3;
        await apiPost("/goals/save", { title, description, priority, status: "active" });
        await say(`✅ Goal added: *${title}* (priority ${priority})`);
        return;
      }
      await apiPost("/prompt", { prompt: text, alwaysRemember: "" });
      const preview = text.length > 120 ? text.slice(0, 120) + "…" : text;
      await say(`▶️ Sent to browser: _${preview}_`);
    } catch (err) {
      await say(`❌ Error: ${err instanceof Error ? err.message : String(err)}`);
    }
  });

  app.start()
    .then(() => console.log("[Orchestrator] Slack bot connected (Socket Mode)."))
    .catch((err: unknown) => console.error("[Orchestrator] Slack bot failed:", err instanceof Error ? err.message : err));
}
