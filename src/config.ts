import "dotenv/config";

export const config = {

  // UI server port
  port: parseInt(process.env.PORT ?? "3000", 10),

  // Google API key (required for both agent and orchestrator)
  googleApiKey: process.env.GOOGLE_API_KEY ?? "",

  browser: {
    headless: process.env.HEADLESS === "true",
    windowWidth: parseInt(process.env.WINDOW_WIDTH ?? "1280", 10),
    windowHeight: parseInt(process.env.WINDOW_HEIGHT ?? "720", 10),
    screenshotIntervalMs: parseInt(process.env.SCREENSHOT_INTERVAL_MS ?? "1500", 10),
    screenshotQuality: parseInt(process.env.SCREENSHOT_QUALITY ?? "90", 10),
    verbose: (parseInt(process.env.VERBOSE ?? "1", 10) as 0 | 1 | 2),
  },

  agent: {
    primaryModel: process.env.AGENT_PRIMARY_MODEL ?? "google/gemini-3-flash-preview",
    fallbackModel: process.env.AGENT_FALLBACK_MODEL ?? "google/gemini-2.0-flash",
    maxSteps: parseInt(process.env.AGENT_MAX_STEPS ?? "50", 10),
    highlightCursor: process.env.HIGHLIGHT_CURSOR !== "false",
  },

  retry: {
    maxAttempts: parseInt(process.env.RETRY_MAX_ATTEMPTS ?? "2", 10),
    baseDelayMs: parseInt(process.env.RETRY_BASE_DELAY_MS ?? "2000", 10),
    agentBaseDelayMs: parseInt(process.env.RETRY_AGENT_BASE_DELAY_MS ?? "3000", 10),
  },

  // Orchestrator settings
  orchestratorModel: process.env.ORCHESTRATOR_MODEL ?? "gemini-2.0-flash",
  loopIntervalMs: parseInt(process.env.LOOP_INTERVAL_MS ?? "30000", 10),
  heartbeatIntervalMs: 10_000,
  noteCountSummarizeThreshold: parseInt(process.env.NOTE_SUMMARIZE_THRESHOLD ?? "60", 10),
  maxConsecutiveFailuresBeforeReflection: parseInt(process.env.MAX_FAILURES_BEFORE_REFLECT ?? "2", 10),
  embeddingsEnabled: process.env.EMBEDDINGS_ENABLED !== "false",
  relevantNotesTopN: parseInt(process.env.RELEVANT_NOTES_TOP_N ?? "8", 10),
  webhookUrl: process.env.WEBHOOK_URL ?? "",
  webhookMilestones: (process.env.WEBHOOK_MILESTONES ?? "task_completed,goal_completed,goal_blocked").split(","),
  priorityCheckIntervalMs: 15_000,
  slackBotToken: process.env.SLACK_BOT_TOKEN ?? "",
  slackAppToken: process.env.SLACK_APP_TOKEN ?? "",

} as const;
