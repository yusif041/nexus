const PROVIDERS = ["openai", "gemini", "claude", "grok"];
const SECRET_NAMES = {
  openai: "OPENAI_API_KEY",
  gemini: "GEMINI_API_KEY",
  claude: "ANTHROPIC_API_KEY",
  grok: "XAI_API_KEY"
};

export async function runOrchestration(prompt, env) {
  if (!env.OPENAI_API_KEY) {
    throw new Error("ChatGPT manager is not configured. Add OPENAI_API_KEY under Cloudflare Pages → Settings → Variables and Secrets, then redeploy.");
  }

  const plan = await createPlan(prompt, env);
  const tasks = (Array.isArray(plan.tasks) ? plan.tasks : [])
    .filter(task => PROVIDERS.includes(task.provider) && task.provider !== "openai")
    .slice(0, 3);

  if (!tasks.length) {
    throw new Error("ChatGPT did not assign any specialist tasks. Try a more specific request.");
  }

  const agents = await Promise.all(tasks.map(async task => {
    const secret = env[SECRET_NAMES[task.provider]];
    if (!secret) {
      return {
        provider: task.provider,
        status: "not configured",
        error: `No ${task.provider} API key is configured in this Cloudflare Pages project.`
      };
    }
    try {
      const result = await callProvider(task.provider, secret, task.model, prompt, task.task, env);
      return { provider: task.provider, status: "completed", result };
    } catch (error) {
      return { provider: task.provider, status: "failed", error: String(error.message || error).slice(0, 600) };
    }
  }));

  const final = await synthesize(prompt, agents, env);
  const missing = PROVIDERS.filter(provider => !env[SECRET_NAMES[provider]]);
  return {
    plan: tasks,
    agents,
    final,
    note: missing.length
      ? `Not configured in this Pages project: ${missing.join(", ")}. Add those secrets and redeploy to enable them.`
      : "All four provider secrets are present. Individual model/API access can still fail if a key, model, quota, or account permission is invalid."
  };
}

async function createPlan(prompt, env) {
  const system = [
    "You are NEXUS, the lead AI orchestrator.",
    "Break the user's request into up to three independent specialist tasks.",
    "Assign tasks only to gemini, claude, or grok. Use different providers when useful.",
    "Return ONLY valid JSON with this shape: {\"tasks\":[{\"provider\":\"gemini\",\"task\":\"clear specialist instruction\",\"model\":\"optional model id\"}]}",
    "Keep each task focused, include relevant context, and do not invent completed work."
  ].join(" ");

  const data = await openAIRequest(env, system, prompt);
  const raw = data.output_text || extractOutput(data);
  let parsed;
  try {
    const jsonText = raw.match(/\{[\s\S]*\}/)?.[0] || raw;
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error(`ChatGPT returned an invalid task plan: ${raw.slice(0, 250)}`);
  }
  if (!Array.isArray(parsed.tasks)) throw new Error("ChatGPT's task plan did not contain a tasks array.");
  return parsed;
}

async function callProvider(provider, key, requestedModel, originalPrompt, task, env) {
  const userText = `Original user goal:\n${originalPrompt}\n\nYour assigned task:\n${task}\n\nReturn a useful, specific result. State assumptions and uncertainties.`;
  let url, headers, body;

  if (provider === "gemini") {
    const model = requestedModel || env.GEMINI_MODEL || "gemini-2.5-flash";
    url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`;
    headers = { "Content-Type": "application/json" };
    body = {
      systemInstruction: { parts: [{ text: "You are a specialist in a coordinated AI team. Be accurate, practical, and concise." }] },
      contents: [{ role: "user", parts: [{ text: userText }] }]
    };
  } else if (provider === "claude") {
    const model = requestedModel || env.ANTHROPIC_MODEL || "claude-3-5-haiku-latest";
    url = "https://api.anthropic.com/v1/messages";
    headers = { "Content-Type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" };
    body = {
      model, max_tokens: 1800,
      system: "You are a specialist in a coordinated AI team. Be accurate, practical, and concise.",
      messages: [{ role: "user", content: userText }]
    };
  } else {
    const model = requestedModel || env.XAI_MODEL || "grok-3-mini";
    url = "https://api.x.ai/v1/chat/completions";
    headers = { "Content-Type": "application/json", Authorization: `Bearer ${key}` };
    body = {
      model,
      messages: [
        { role: "system", content: "You are a specialist in a coordinated AI team. Be accurate, practical, and concise." },
        { role: "user", content: userText }
      ]
    };
  }

  const response = await fetch(url, { method: "POST", headers, body: JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = data.error?.message || data.message || `Provider returned HTTP ${response.status}`;
    throw new Error(`${provider}: ${message}`);
  }
  if (provider === "gemini") return data.candidates?.[0]?.content?.parts?.map(part => part.text || "").join("\n") || "No text returned.";
  if (provider === "claude") return data.content?.map(part => part.text || "").join("\n") || "No text returned.";
  return data.choices?.[0]?.message?.content || "No text returned.";
}

async function synthesize(prompt, agents, env) {
  const reports = agents.map(agent =>
    `### ${agent.provider} — ${agent.status}\n${agent.result || agent.error || "No response"}`
  ).join("\n\n");
  const input = `Original user request:\n${prompt}\n\nSpecialist reports:\n${reports}\n\nCreate one coherent, useful final deliverable. Do not pretend missing or failed agents contributed. Clearly mention important gaps or assumptions.`;
  const data = await openAIRequest(
    env,
    "You are the lead NEXUS orchestrator. Critically review specialist reports, resolve contradictions where possible, and provide the best final answer. Never claim actions that were not performed.",
    input
  );
  return data.output_text || extractOutput(data) || "ChatGPT returned an empty final response.";
}

async function openAIRequest(env, instructions, input) {
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.OPENAI_API_KEY}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      model: env.OPENAI_MODEL || "gpt-4.1-mini",
      instructions,
      input
    })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(`OpenAI API error (${response.status}): ${data.error?.message || "Request failed"}`);
  }
  return data;
}

function extractOutput(data) {
  return (data.output || [])
    .flatMap(item => item.content || [])
    .filter(part => part.type === "output_text")
    .map(part => part.text)
    .join("\n");
}