const providers = {
  openai: "OPENAI_API_KEY",
  gemini: "GEMINI_API_KEY",
  claude: "ANTHROPIC_API_KEY",
  grok: "XAI_API_KEY"
};

export async function onRequestGet({ env }) {
  const result = {};
  for (const [provider, secret] of Object.entries(providers)) {
    result[provider] = { configured: Boolean(env[secret]) };
  }
  return Response.json({ providers: result }, {
    headers: { "Cache-Control": "no-store" }
  });
}