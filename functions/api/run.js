import { runOrchestration } from "../_lib/orchestrator.js";

export async function onRequestPost({ request, env }) {
  try {
    const body = await request.json();
    const prompt = String(body?.prompt || "").trim();
    if (!prompt || prompt.length > 12000) {
      return Response.json({ error: "Prompt must contain 1–12,000 characters." }, { status: 400 });
    }
    const result = await runOrchestration(prompt, env);
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("NEXUS orchestration error:", error);
    return Response.json({ error: safeMessage(error) }, { status: 500 });
  }
}

function safeMessage(error) {
  return String(error?.message || error || "Unexpected server error").slice(0, 800);
}