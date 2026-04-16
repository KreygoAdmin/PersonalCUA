# Stagehand + Browserbase: Gemini 3 Flash Agent Example

## AT A GLANCE

- Goal: demonstrate autonomous web browsing using Google's Gemini 3 Flash with Stagehand and Browserbase.
- Uses Stagehand Agent to automate complex workflows with AI powered browser agents.
- Leverages Gemini 3 Flash model for autonomous web interaction and decision-making.

## GLOSSARY

- agent: create an autonomous AI agent that can execute complex multi-step tasks
  Docs → https://docs.stagehand.dev/basics/agent#what-is-agent

## QUICKSTART

1.  npm install
2.  cp .env.example .env
3.  Add your Browserbase API key, Project ID, and Google API key to .env
4.  npm start

## EXPECTED OUTPUT

- Initializes Stagehand session with Browserbase
- Navigates to Google search engine
- Executes autonomous search and data extraction task
- Displays live session link for monitoring
- Returns structured results or completion status
- Closes session cleanly

## LINUX / HEADLESS SERVERS

The browser launches with `headless: false` by default, which requires a display server. On a headless Linux machine this will fail with a display error. Two options:

- **No visible browser needed**: set `headless: true` in `index.ts` (`localBrowserLaunchOptions`)
- **Keep visible browser**: run with a virtual display: `xvfb-run npm start`

## COMMON PITFALLS

- "Cannot find module": ensure all dependencies are installed
- Missing credentials: verify .env contains BROWSERBASE_PROJECT_ID, BROWSERBASE_API_KEY, and GOOGLE_API_KEY
- Google API access: ensure you have access to Gemini 3 Flash via the Google AI API
- Linux display error: see LINUX / HEADLESS SERVERS section above

## USE CASES

• Autonomous research: Let AI agents independently research topics, gather information, and compile reports without manual intervention.
• Complex web workflows: Automate multi-step processes that require decision-making, form filling, and data extraction across multiple pages.
• Content discovery: Search for specific information, verify data accuracy, and cross-reference sources autonomously.

## NEXT STEPS


• Extend capabilities: Add support for more complex interaction patterns.

## HELPFUL RESOURCES

📚 Stagehand Docs: https://docs.stagehand.dev/v3/first-steps/introduction
🎮 Browserbase: https://www.browserbase.com
💡 Try it out: https://www.browserbase.com/playground
🔧 Templates: https://www.browserbase.com/templates
📧 Need help? support@browserbase.com
