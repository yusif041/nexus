import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// ---------- Lightweight .env loader (zero dependencies) ----------
function loadDotEnv() {
  const envPath = path.join(__dirname, '.env');
  if (!fs.existsSync(envPath)) return;
  for (const raw of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (key && !(key in process.env)) process.env[key] = val;
  }
}
loadDotEnv();

// ---------- PASTE YOUR API KEYS HERE (or use .env / UI) ----------
const HARDCODED_API_KEYS = {
  gemini: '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', // Google AI Studio key (AIzaSy...)
  grok: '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',   // xAI Grok key (xai-...)
  openai: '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', // OpenAI ChatGPT key (sk-proj-...)
  claude: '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', // Anthropic Claude key (sk-ant-...)
};

const PORT = Number(process.env.PORT || 3000);
const STARTED_AT = Date.now();

const PROVIDERS = {
  gemini: {
    id: 'gemini',
    name: 'Gemini',
    envKey: 'GEMINI_API_KEY',
    defaultModel: 'openrouter/free',
    defaultEndpoint: 'https://openrouter.ai/api/v1/chat/completions',
  },
  grok: {
    id: 'grok',
    name: 'Grok',
    envKey: 'XAI_API_KEY',
    defaultModel: 'openrouter/free',
    defaultEndpoint: 'https://openrouter.ai/api/v1/chat/completions',
  },
  openai: {
    id: 'openai',
    name: 'ChatGPT',
    envKey: 'OPENAI_API_KEY',
    defaultModel: 'openrouter/free',
    defaultEndpoint: 'https://openrouter.ai/api/v1/chat/completions',
  },
  claude: {
    id: 'claude',
    name: 'Claude',
    envKey: 'ANTHROPIC_API_KEY',
    defaultModel: 'nvidia/nemotron-3.5-super-vl:free',
    defaultEndpoint: 'https://openrouter.ai/api/v1/chat/completions',
  },
};

const WORKER_IDS = ['grok', 'openai', 'claude'];
const ALL_IDS = ['gemini', ...WORKER_IDS];

// ---------- Smart Error Classifier (Never retry billing/quota/auth) ----------
function classifyError(status, message) {
  const m = String(message || '').toLowerCase();
  const isBillingOrQuota =
    /no credits|credit balance|quota|billing|insufficient_quota|exceeded your current quota|plan and billing/.test(m);
  const isAuth = status === 401 || status === 403 || /invalid api key|incorrect api key|unauthorized|forbidden/.test(m);
  const isBadReq = status === 400 || status === 404;

  if (isBillingOrQuota) return { category: 'billing', retryable: false, label: 'Billing / Quota' };
  if (isAuth) return { category: 'auth', retryable: false, label: 'Auth / Key' };
  if (isBadReq) return { category: 'request', retryable: false, label: 'Bad Request' };
  if (status === 429) return { category: 'ratelimit', retryable: true, label: 'Rate Limit' };
  if (status >= 500) return { category: 'server', retryable: true, label: 'Provider 5xx' };
  return { category: 'network', retryable: true, label: 'Network' };
}

// ---------- In-Memory Circuit Breakers ----------
const breakers = Object.fromEntries(
  ALL_IDS.map((id) => [id, { failures: 0, openUntil: 0, lastError: null, lastSuccessAt: null }])
);
const recordSuccess = (id) => {
  breakers[id].failures = 0;
  breakers[id].openUntil = 0;
  breakers[id].lastError = null;
  breakers[id].lastSuccessAt = new Date().toISOString();
};
const recordFailure = (id, message, hardFail = false) => {
  breakers[id].lastError = message;
  if (hardFail) {
    breakers[id].failures = 3;
    breakers[id].openUntil = Date.now() + 30_000;
    return;
  }
  breakers[id].failures += 1;
  if (breakers[id].failures >= 3) breakers[id].openUntil = Date.now() + 30_000;
};
const isBreakerOpen = (id) => Date.now() < breakers[id].openUntil;

// ---------- Helpers ----------
function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 1_000_000) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(new Error('Invalid JSON payload'));
      }
    });
    req.on('error', reject);
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function extractJsonObject(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  try { return JSON.parse(trimmed); } catch {}
  const s = trimmed.indexOf('{');
  const e = trimmed.lastIndexOf('}');
  if (s !== -1 && e > s) {
    try { return JSON.parse(trimmed.slice(s, e + 1)); } catch {}
  }
  return null;
}

function resolveKey(id, reqProviders = {}) {
  return (
    reqProviders?.[id]?.apiKey?.trim() ||
    (HARDCODED_API_KEYS[id] || '').trim() ||
    (process.env[PROVIDERS[id].envKey] || '').trim()
  );
}
function resolveModel(id, reqProviders = {}) {
  return reqProviders?.[id]?.model?.trim() || process.env[`${id.toUpperCase()}_MODEL`] || PROVIDERS[id].defaultModel;
}
function resolveEndpoint(id, reqProviders = {}) {
  return reqProviders?.[id]?.endpoint?.trim() || PROVIDERS[id].defaultEndpoint;
}

async function fetchWithTimeout(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function callProvider(id, { prompt, systemPrompt, requestProviders, timeoutMs = 30_000 }) {
  const meta = PROVIDERS[id];
  const apiKey = resolveKey(id, requestProviders);
  if (!apiKey) {
    const err = new Error(`Missing API key for ${meta.name}.`);
    err.status = 401;
    err.category = 'auth';
    err.retryable = false;
    throw err;
  }

  const model = resolveModel(id, requestProviders);
  const endpoint = resolveEndpoint(id, requestProviders);

  const isOpenAiCompat = endpoint.includes('openrouter.ai') || endpoint.includes('/chat/completions');
  let res;
  if (isOpenAiCompat) {
    res = await fetchWithTimeout(
      endpoint,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
          ...(endpoint.includes('openrouter.ai') ? { 'X-Title': 'Gemini Command' } : {}),
        },
        body: JSON.stringify({
          model,
          messages: [{ role: 'system', content: systemPrompt }, { role: 'user', content: prompt }],
          temperature: 0.5,
        }),
      },
      timeoutMs
    );
  } else if (id === 'gemini') {
    const url = endpoint.replace('{model}', encodeURIComponent(model));
    res = await fetchWithTimeout(
      url,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify({
          system_instruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
        }),
      },
      timeoutMs
    );
  } else if (id === 'openai' || id === 'grok') {
    res = await fetchWithTimeout(
      endpoint,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({
          model,
          messages: [{ role: 'system', content: systemPrompt }, { role: 'user', content: prompt }],
          temperature: 0.5,
        }),
      },
      timeoutMs
    );
  } else if (id === 'claude') {
    res = await fetchWithTimeout(
      endpoint,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2026-10-21',
        },
        body: JSON.stringify({
          model,
          max_tokens: 1500,
          system: systemPrompt,
          messages: [{ role: 'user', content: prompt }],
        }),
      },
      timeoutMs
    );
  } else {
    throw new Error(`Unknown provider: ${id}`);
  }

  if (!res.ok) {
    let errText = '';
    try {
      const errJson = await res.json();
      errText = errJson?.error?.message || errJson?.message || JSON.stringify(errJson);
    } catch {
      errText = await res.text().catch(() => '');
    }
    const cleanMsg = `${meta.name} HTTP ${res.status}: ${errText.slice(0, 260) || res.statusText}`;
    const info = classifyError(res.status, errText);
    const err = new Error(cleanMsg);
    err.status = res.status;
    err.category = info.category;
    err.label = info.label;
    err.retryable = info.retryable;
    throw err;
  }

  const data = await res.json();
  const text = isOpenAiCompat
    ? data?.choices?.[0]?.message?.content || ''
    : id === 'gemini'
      ? data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || ''
      : id === 'claude'
        ? data?.content?.map((c) => c.text || '').join('') || ''
        : data?.choices?.[0]?.message?.content || '';
  const tokens = isOpenAiCompat
    ? data?.usage?.total_tokens || 0
    : id === 'gemini'
      ? data?.usageMetadata?.totalTokenCount || 0
      : id === 'claude'
        ? (data?.usage?.input_tokens || 0) + (data?.usage?.output_tokens || 0)
        : data?.usage?.total_tokens || 0;

  if (!text.trim()) {
    const err = new Error(`${meta.name} returned an empty response.`);
    err.status = 502;
    err.category = 'server';
    err.retryable = true;
    throw err;
  }

  return { text, tokens: tokens || Math.round(text.length / 4), model };
}

async function callWithRetry(id, opts, onLog, maxRetries = 2) {
  const meta = PROVIDERS[id];
  if (isBreakerOpen(id)) {
    const waitSec = Math.ceil((breakers[id].openUntil - Date.now()) / 1000);
    const err = new Error(`${meta.name} paused (${waitSec}s cooldown): ${breakers[id].lastError}`);
    err.category = 'billing';
    err.retryable = false;
    throw err;
  }

  let attempt = 0;
  while (attempt <= maxRetries) {
    const start = Date.now();
    try {
      const result = await callProvider(id, opts);
      const latencyMs = Date.now() - start;
      recordSuccess(id);
      if (attempt > 0) {
        onLog('fix', id, `${meta.name} recovered on retry #${attempt}`, `${result.tokens} tok · ${latencyMs}ms`);
      }
      return { ...result, latencyMs, attempts: attempt + 1, recovered: attempt > 0 };
    } catch (err) {
      const latencyMs = Date.now() - start;
      const isTimeout = err.name === 'AbortError';
      const detail = isTimeout ? `Timed out after ${Math.round((opts.timeoutMs || 30000) / 1000)}s` : err.message;
      const retryable = isTimeout || err.retryable === true;
      const hardFail = err.category === 'billing' || err.category === 'auth';

      recordFailure(id, detail, hardFail);
      onLog(
        'error',
        id,
        `${meta.name} ${err.label || 'Error'}${retryable ? ` (attempt ${attempt + 1}/${maxRetries + 1})` : ' (fail-fast)'}`,
        `${detail} (${latencyMs}ms)`
      );

      if (retryable && attempt < maxRetries) {
        attempt += 1;
        const backoffMs = Math.min(3500, 600 * Math.pow(2, attempt - 1) + Math.floor(Math.random() * 200));
        onLog('fix', 'gemini', `Retrying ${meta.name} (#${attempt})`, `Backoff ${backoffMs}ms`);
        await sleep(backoffMs);
        continue;
      }

      err.latencyMs = latencyMs;
      err.attempts = attempt + 1;
      err.message = detail;
      throw err;
    }
  }
}

// ---------- Static File Server ----------
const PUBLIC_DIR = path.join(__dirname, 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};

function serveStatic(req, res) {
  const reqPath = (req.url || '/').split('?')[0];
  const rel = reqPath === '/' ? 'index.html' : reqPath.replace(/^\/+/, '');
  const fullPath = path.resolve(PUBLIC_DIR, rel);
  if (!fullPath.startsWith(PUBLIC_DIR) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not found');
    return;
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(fullPath)] || 'application/octet-stream' });
  fs.createReadStream(fullPath).pipe(res);
}

// ---------- Orchestration Core ----------
async function runOrchestration({ prompt, requestProviders, maxRetries, timeoutMs, autoFallback, emit }) {
  const startAll = Date.now();
  let errorsCaught = 0;
  let errorsFixed = 0;

  const pushLog = (level, agent, title, detail) => {
    const entry = { time: new Date().toLocaleTimeString(), level, agent, title, detail };
    if (level === 'error') errorsCaught += 1;
    if (level === 'fix') errorsFixed += 1;
    emit('log', entry);
  };

  emit('phase', { phase: 1, label: 'Gemini is planning 3 subtasks...' });
  pushLog('info', 'gemini', 'Mission started', `Prompt (${prompt.length} chars) · max retries=${maxRetries}`);

  let plan = {
    grok: `Critique this goal directly and flag real-world blind spots or risks: ${prompt}`,
    openai: `Give the concrete step-by-step execution plan or code blueprint for: ${prompt}`,
    claude: `Review trade-offs, clarity, security, and maintainability for: ${prompt}`,
  };
  let leaderPlanUsed = false;
  let geminiHealthy = Boolean(resolveKey('gemini', requestProviders));

  if (geminiHealthy) {
    try {
      const planRes = await callWithRetry(
        'gemini',
        {
          prompt: `Break this user mission into 3 distinct, non-overlapping subtasks for your workers.\nReturn ONLY valid JSON with keys "grok", "openai", and "claude".\nMission: ${prompt}`,
          systemPrompt: 'You are Gemini, Leader AI orchestrating Grok, ChatGPT, and Claude. Respond strictly with valid JSON.',
          requestProviders,
          timeoutMs,
        },
        pushLog,
        maxRetries
      );
      const parsed = extractJsonObject(planRes.text);
      if (parsed?.grok && parsed?.openai && parsed?.claude) {
        plan = { grok: String(parsed.grok), openai: String(parsed.openai), claude: String(parsed.claude) };
        leaderPlanUsed = true;
        pushLog('info', 'gemini', 'Leader plan ready', `Assigned 3 custom subtasks (${planRes.latencyMs}ms).`);
      } else {
        pushLog('fix', 'gemini', 'Repaired non-JSON plan', 'Switched to default role-based subtasks.');
      }
    } catch (err) {
      if (err.category === 'billing' || err.category === 'auth') geminiHealthy = false;
      pushLog('fix', 'gemini', 'Role-based dispatch fallback', 'Workers will still run with their default roles.');
    }
  } else {
    pushLog('error', 'gemini', 'Gemini key missing', 'Add GEMINI_API_KEY in server.mjs, .env, or API Keys tab.');
  }

  emit('plan', { plan, leaderPlanUsed });
  emit('phase', { phase: 2, label: 'Grok, ChatGPT, and Claude are running in parallel...' });

  const workers = {};
  await Promise.all(
    WORKER_IDS.map(async (id) => {
      const meta = PROVIDERS[id];
      const subtask = plan[id];
      emit('worker', { id, status: 'running', subtask });
      try {
        const resWorker = await callWithRetry(
          id,
          {
            prompt: `Overall mission: ${prompt}\n\nYour assigned subtask: ${subtask}\n\nGive a crisp, practical answer.`,
            systemPrompt: `You are ${meta.name}, a specialist AI worker reporting to Gemini (Leader).`,
            requestProviders,
            timeoutMs,
          },
          pushLog,
          maxRetries
        );
        workers[id] = {
          id,
          status: resWorker.recovered ? 'recovered' : 'done',
          subtask,
          output: resWorker.text,
          tokens: resWorker.tokens,
          latencyMs: resWorker.latencyMs,
          attempts: resWorker.attempts,
          model: resWorker.model,
        };
      } catch (err) {
        // Only try Gemini fallback if Gemini itself is healthy (no useless retry storm!)
        if (autoFallback && geminiHealthy) {
          try {
            const fb = await callWithRetry(
              'gemini',
              {
                prompt: `Overall mission: ${prompt}\n\nWorker ${meta.name} failed (${err.message}). Cover their subtask: ${subtask}`,
                systemPrompt: 'You are Gemini (Leader), covering a failed worker subtask.',
                requestProviders,
                timeoutMs,
              },
              pushLog,
              0
            );
            pushLog('fix', 'gemini', `Gemini covered ${meta.name}`, `Fallback done in ${fb.latencyMs}ms.`);
            workers[id] = {
              id,
              status: 'fallback',
              subtask,
              output: fb.text,
              error: err.message,
              category: err.category,
              tokens: fb.tokens,
              latencyMs: fb.latencyMs,
              attempts: err.attempts || 1,
              model: `${fb.model} (fallback)`,
            };
            emit('worker', workers[id]);
            return;
          } catch (fbErr) {
            if (fbErr.category === 'billing' || fbErr.category === 'auth') geminiHealthy = false;
          }
        }
        workers[id] = {
          id,
          status: 'failed',
          subtask,
          output: '',
          error: err.message,
          category: err.category,
          tokens: 0,
          latencyMs: err.latencyMs || 0,
          attempts: err.attempts || 1,
          model: resolveModel(id, requestProviders),
        };
      }
      emit('worker', workers[id]);
    })
  );

  emit('phase', { phase: 3, label: 'Gemini is auditing and synthesizing final answer...' });
  const okWorkers = WORKER_IDS.filter((id) => workers[id].output);
  let synthesis = '';
  let synthesisStatus = 'failed';

  if (okWorkers.length === 0) {
    synthesis = 'No provider returned output. Open the Error Guard tab to see which account needs credits or a valid key.';
  } else if (geminiHealthy) {
    const digest = okWorkers.map((id) => `### ${PROVIDERS[id].name} (${workers[id].status}):\n${workers[id].output}`).join('\n\n');
    try {
      const synRes = await callWithRetry(
        'gemini',
        {
          prompt: `User mission: ${prompt}\n\nWorker outputs:\n${digest}\n\nCross-check for errors or contradictions and deliver one clear, unified final answer.`,
          systemPrompt: 'You are Gemini, Leader AI.',
          requestProviders,
          timeoutMs,
        },
        pushLog,
        maxRetries
      );
      synthesis = synRes.text;
      synthesisStatus = 'verified';
      pushLog('info', 'gemini', 'Leader synthesis complete', `Merged ${okWorkers.length}/3 workers (${synRes.latencyMs}ms).`);
    } catch (err) {
      synthesis = `Gemini final synthesis failed (${err.message}). Completed worker outputs are shown above.`;
    }
  } else {
    synthesis = 'Gemini is currently out of quota/missing key, so automatic final synthesis was skipped. Completed worker outputs are shown above.';
  }

  return {
    ok: true,
    id: `run-${Date.now()}`,
    timestamp: new Date().toLocaleString(),
    prompt,
    leaderPlanUsed,
    workers,
    synthesis,
    synthesisStatus,
    errorsCaught,
    errorsFixed,
    totalLatencyMs: Date.now() - startAll,
  };
}

// ---------- HTTP Router ----------
const server = http.createServer(async (req, res) => {
  const urlPath = (req.url || '/').split('?')[0];

  try {
    if (req.method === 'GET' && urlPath === '/api/health') {
      const providers = {};
      for (const id of ALL_IDS) {
        providers[id] = {
          hasServerKey: Boolean((process.env[PROVIDERS[id].envKey] || '').trim() || (HARDCODED_API_KEYS[id] || '').trim()),
          model: resolveModel(id),
          endpoint: PROVIDERS[id].defaultEndpoint,
          breakerOpen: isBreakerOpen(id),
          failures: breakers[id].failures,
          lastError: breakers[id].lastError,
        };
      }
      return sendJson(res, 200, { ok: true, uptimeSec: Math.floor((Date.now() - STARTED_AT) / 1000), providers });
    }

    if (req.method === 'POST' && urlPath === '/api/test') {
      const body = await readJsonBody(req);
      const id = body.providerId;
      if (!PROVIDERS[id]) return sendJson(res, 400, { ok: false, error: `Unknown provider: ${id}` });
      const logs = [];
      try {
        const result = await callWithRetry(
          id,
          {
            prompt: 'Reply with exactly: OK',
            systemPrompt: 'Health check.',
            requestProviders: body.providers || {},
            timeoutMs: Math.max(5000, Number(body.timeoutSec || 25) * 1000),
          },
          (level, agent, title, detail) => logs.push({ time: new Date().toLocaleTimeString(), level, agent, title, detail }),
          0
        );
        return sendJson(res, 200, { ok: true, providerId: id, ...result, logs });
      } catch (err) {
        return sendJson(res, 200, { ok: false, providerId: id, error: err.message, category: err.category, logs });
      }
    }

    if (req.method === 'POST' && urlPath === '/api/orchestrate/stream') {
      const body = await readJsonBody(req);
      const prompt = String(body.prompt || '').trim();
      if (!prompt) return sendJson(res, 400, { ok: false, error: 'Prompt is required.' });

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      const emit = (event, data) => {
        if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      };

      const result = await runOrchestration({
        prompt,
        requestProviders: body.providers || {},
        maxRetries: Math.min(4, Math.max(0, Number(body.config?.maxRetries ?? 2))),
        timeoutMs: Math.min(90_000, Math.max(5_000, Number(body.config?.timeoutSec ?? 30) * 1000)),
        autoFallback: body.config?.autoFallback !== false,
        emit,
      });
      emit('complete', result);
      res.end();
      return;
    }

    if (req.method === 'POST' && urlPath === '/api/orchestrate') {
      const body = await readJsonBody(req);
      const prompt = String(body.prompt || '').trim();
      if (!prompt) return sendJson(res, 400, { ok: false, error: 'Prompt is required.' });
      const logs = [];
      const result = await runOrchestration({
        prompt,
        requestProviders: body.providers || {},
        maxRetries: Math.min(4, Math.max(0, Number(body.config?.maxRetries ?? 2))),
        timeoutMs: Math.min(90_000, Math.max(5_000, Number(body.config?.timeoutSec ?? 30) * 1000)),
        autoFallback: body.config?.autoFallback !== false,
        emit: (ev, data) => { if (ev === 'log') logs.push(data); },
      });
      return sendJson(res, 200, { ...result, logs });
    }

    if (req.method === 'GET') return serveStatic(req, res);
    sendJson(res, 405, { ok: false, error: 'Method not allowed' });
  } catch (err) {
    sendJson(res, 500, { ok: false, error: err.message || 'Internal server error' });
  }
});

server.listen(PORT, () => {
  console.log(`\n  Gemini Command v2 running at http://localhost:${PORT}`);
  for (const id of ALL_IDS) {
    const ok = Boolean((process.env[PROVIDERS[id].envKey] || '').trim() || (HARDCODED_API_KEYS[id] || '').trim());
    console.log(`    - ${PROVIDERS[id].name.padEnd(8)} (${PROVIDERS[id].envKey}): ${ok ? 'LOADED' : 'missing'}`);
  }
  console.log('');
});
