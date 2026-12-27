# Gemini Command (Real Multi-AI Orchestrator)

A real, zero-dependency **Node.js 18+** server + web dashboard where **Gemini** leads **Grok (xAI)**, **ChatGPT (OpenAI)**, and **Claude (Anthropic)** using your actual API keys.

No `npm install` is needed. No fake responses or simulation mode.

## Quick Start

1. Make sure you have **Node.js 18 or newer** installed (`node -v`).
2. Copy `.env.example` to `.env` and paste your real API keys:
   - `GEMINI_API_KEY` (Google AI Studio)
   - `XAI_API_KEY` (xAI Grok)
   - `OPENAI_API_KEY` (OpenAI ChatGPT)
   - `ANTHROPIC_API_KEY` (Anthropic Claude)
   *(You can also skip `.env` and enter keys directly inside the web UI's **API Keys** tab.)*
3. Start the server:
   ```bash
   node server.mjs
   ```
4. Open `http://localhost:3000` in your browser.

## What the Server Actually Does

1. **Leader Planning (`Gemini`)**: Calls Gemini to break your goal into 3 specialized subtasks (JSON) tailored to Grok, ChatGPT, and Claude. If Gemini returns malformed JSON, the server cleans/repairs it or falls back to role-based subtasks.
2. **Parallel Worker Execution (`Grok`, `ChatGPT`, `Claude`)**: Calls all 3 real HTTPS APIs concurrently with:
   - Configurable timeouts (`AbortController`)
   - Exponential backoff retries with jitter on HTTP `429` / `5xx` / timeouts
   - Per-provider circuit breakers (trips after 3 consecutive failures for 30s)
   - Real Leader fallback (Gemini covers a failed worker's subtask if enabled)
3. **Leader QA Audit & Synthesis (`Gemini`)**: Sends all completed worker outputs to Gemini to resolve contradictions, fix gaps, and produce one unified answer.
4. **Full Diagnostics**: Every HTTP error, retry, fallback, latency, and token count is logged honestly—nothing is hidden or faked.
