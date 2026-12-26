# NEXUS AI — Multi-agent orchestration MVP

A Cloudflare Worker + static frontend prototype. ChatGPT plans and synthesizes; Gemini, Claude and Grok receive parallel specialist tasks.

## Important cost and security notes

- Hosting can fit Cloudflare's free tier, subject to current account limits.
- Model API calls are separate from consumer chat subscriptions. Do not assume they are free.
- Anthropic currently documents no free API tier or new-account API credits.
- This project does not scrape consumer chat websites or automate their browser sessions.
- Never put provider keys in `public/`, frontend JavaScript, Git, or chat prompts.
- Only use API keys/accounts you are authorized to use. If account creation or payment requires an adult, ask a parent/guardian to help.
- The UI is a prototype, not production-hardened: add authentication, per-user rate limits, abuse protection, and durable task storage before public launch.

## Requirements

- Node.js LTS
- A Cloudflare account
- Wrangler CLI (installed by npm below)
- An OpenAI API key for the manager. Optional: Gemini, Anthropic, and xAI API keys.

## Run locally

```bash
npm install
npx wrangler dev
```

Open the local URL printed by Wrangler. Add secrets in a separate terminal:

```bash
npx wrangler secret put OPENAI_API_KEY
npx wrangler secret put GEMINI_API_KEY
npx wrangler secret put ANTHROPIC_API_KEY
npx wrangler secret put XAI_API_KEY
```

Optional model overrides:
- `OPENAI_MODEL` (default `gpt-4.1-mini`)
- Gemini task model defaults to `gemini-2.5-flash`
- Claude task model defaults to `claude-3-5-haiku-latest`
- Grok task model defaults to `grok-3-mini`

The model identifiers are defaults and may need updating to models enabled for your provider account.

## Deploy to Cloudflare

```bash
npx wrangler login
npx wrangler deploy
```

Set secrets for the deployed Worker using the same `wrangler secret put ...` commands. Your site and `/api/*` endpoints are served by the Worker.

## How it works

1. Browser sends the task to `/api/run`.
2. ChatGPT Responses API creates a JSON plan.
3. Gemini, Claude and Grok calls run concurrently when configured.
4. ChatGPT reviews the reports and produces a final response.
5. Missing providers are clearly marked; no consumer-site scraping is used.

## Current MVP limitations

- No login or multi-user support.
- No persistent task history.
- No file upload, tools, code execution, or agent-to-agent message loop yet.
- Each request waits for all specialist calls; long-running jobs need a queue/Durable Object workflow.
- The UI is not an access-control boundary. Secure the Worker before sharing the URL publicly.
