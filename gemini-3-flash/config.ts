// ─── Agent Configuration ────────────────────────────────────────────────────
// Edit this file to change settings without touching any other code.

export const config = {

  // UI server port
  port: 3000,

  browser: {
    headless: false,
    windowWidth: 1280,
    windowHeight: 720,
    // How often (ms) to grab a screenshot for the live preview
    screenshotIntervalMs: 1500,
    // JPEG quality for the preview (1–100, lower = faster)
    screenshotQuality: 90,
    // Stagehand verbosity: 0 = silent, 1 = info, 2 = debug
    verbose: 1 as 0 | 1 | 2,
  },

  agent: {
    // Primary model — tried first on every task
    primaryModel: "google/gemini-3-flash-preview",
    // Fallback model — used if the primary fails
    fallbackModel: "google/gemini-2.0-flash",
    // Maximum number of browser actions the agent can take per task
    maxSteps: 50,
    // Highlight the cursor position in the live preview during agent runs
    highlightCursor: true,
  },

  retry: {
    // How many times to retry transient errors (rate limits, network, 5xx)
    maxAttempts: 2,
    // Base delay (ms) for the default retry back-off
    baseDelayMs: 2000,
    // Base delay (ms) specifically for agent-execute retries
    agentBaseDelayMs: 3000,
  },

};
