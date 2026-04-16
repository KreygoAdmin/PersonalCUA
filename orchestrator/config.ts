import "dotenv/config";

export const config = {
  googleApiKey: process.env.GOOGLE_API_KEY ?? "",
  browserAgentUrl: (process.env.BROWSER_AGENT_URL ?? "http://localhost:3000").replace(/\/$/, ""),
  webhookUrl: process.env.WEBHOOK_URL ?? "",
  loopIntervalMs: parseInt(process.env.LOOP_INTERVAL_MS ?? "30000", 10),
  model: process.env.ORCHESTRATOR_MODEL ?? "gemini-2.0-flash",
  heartbeatIntervalMs: 10_000,
  noteCountSummarizeThreshold: parseInt(process.env.NOTE_SUMMARIZE_THRESHOLD ?? "60", 10),
  maxConsecutiveFailuresBeforeReflection: parseInt(process.env.MAX_FAILURES_BEFORE_REFLECT ?? "2", 10),
  embeddingsEnabled: process.env.EMBEDDINGS_ENABLED !== "false",
  relevantNotesTopN: parseInt(process.env.RELEVANT_NOTES_TOP_N ?? "8", 10),
  webhookMilestones: (process.env.WEBHOOK_MILESTONES ?? "task_completed,goal_completed,goal_blocked").split(","),
  priorityCheckIntervalMs: 15_000, // how often to check for higher-priority goals mid-task
  slackBotToken: process.env.SLACK_BOT_TOKEN ?? "",
  slackAppToken: process.env.SLACK_APP_TOKEN ?? "",
} as const;
