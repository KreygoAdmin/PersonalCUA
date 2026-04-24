import { config } from "./config.js";
import { startUIServer } from "./ui.js";
import { initAgent } from "./agent.js";
import { runOrchestratorLoop } from "./orchestrator.js";

await startUIServer(config.port);
await initAgent();

if (config.googleApiKey) {
  if (config.slackBotToken && config.slackAppToken) {
    const { startSlackBot } = await import("./slack.js");
    startSlackBot(config.slackBotToken, config.slackAppToken);
  } else {
    console.log("[Orchestrator] Slack disabled (SLACK_BOT_TOKEN / SLACK_APP_TOKEN not set).");
  }
  runOrchestratorLoop().catch((err) => {
    console.error("[Orchestrator] Fatal:", err instanceof Error ? err.message : err);
  });
} else {
  console.log("[Orchestrator] Disabled — GOOGLE_API_KEY not set.");
}

await new Promise<void>((resolve) => {
  process.on("SIGINT", resolve);
  process.on("SIGTERM", resolve);
});
