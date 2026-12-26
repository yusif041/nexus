# NEXUS AI — Cloudflare Pages fixed edition

This edition is structured for **Cloudflare Pages**, including Pages Functions. It fixes the earlier mismatch where a static Pages deployment could show the UI but had no `/api/run` backend.

## Deploy correctly

1. Download and extract this ZIP.
2. In Cloudflare, open **Workers & Pages** → **Create** → **Pages** → **Direct Upload** (or use an existing Pages project).
3. Upload/deploy the **contents of the `public` folder** as the static assets.
4. Important: Pages Functions must also be deployed. The easiest reliable method is Wrangler from this project root:

   ```bash
   npm install
   npx wrangler login
   npx wrangler pages project create nexus-ai
   npx wrangler pages deploy public --project-name nexus-ai
   ```

   Keep the `functions/` folder at the project root beside `public/`; Wrangler bundles it as Pages Functions.

5. In Cloudflare → Workers & Pages → your Pages project → **Settings → Variables and Secrets**, add these as **encrypted secrets** for the Production environment:
   - `OPENAI_API_KEY`
   - `GEMINI_API_KEY`
   - `ANTHROPIC_API_KEY`
   - `XAI_API_KEY`
6. Redeploy after adding or changing secrets.

For Preview deployments, add secrets to the Preview environment too if you test preview URLs.

## Test endpoints

Open `https://YOUR-SITE.pages.dev/api/status`. Each provider should show `configured: true` if its secret exists in the Pages runtime.

Then use the site. The browser sends requests to `/api/run`, handled by `functions/api/run.js`.

## Notes

- A ChatGPT API key is required for planning and final synthesis.
- Provider API usage is separate from ChatGPT/Gemini/Claude/Grok chat subscriptions and may cost money.
- The frontend never contains API key values.
- Default model IDs may need to be changed if a provider retires or does not enable them. Optional secret-free text variables can override defaults: `OPENAI_MODEL`, `GEMINI_MODEL`, `ANTHROPIC_MODEL`, `XAI_MODEL`.
- This is still an early prototype. Add authentication, rate limiting, usage caps, abuse protection, and persistent task history before sharing publicly.
- Do not commit secrets or paste them into chat. Rotate any key previously exposed.
