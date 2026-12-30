'use strict';

// Sprites connector adapter layer.
//
// On a Fly Sprite, each connector is reached through the Fly connector
// gateway: the credential lives in Fly's gateway, never on the Sprite and
// never in this code. We only read gateway base URLs from env:
//
//   GITHUB_GATEWAY_URL     journal archive (first connector) + repo status
//   GITHUB_REPO            "owner/repo" the journal is archived into
//   PINECONE_GATEWAY_URL   vector memory (semantic recall)
//   BOX_GATEWAY_URL        journal archive (fallback after GitHub)
//   DEEPGRAM_GATEWAY_URL   speech-to-text / text-to-speech
//   MODEL_GATEWAY_URL      LLM for general-knowledge chat + draft polishing
//   MODEL_NAME             model id (Gemini default: gemini-flash-latest)
//   MODEL_API_STYLE        optional override: "gemini" or "openai"
//
// The gateway base URL for a connected provider comes from
// `sprite-env connectors find/list` inside the Sprite (its gateway_base_url);
// it is env-configurable here so nothing about the gateway shape is baked in.
// When a gateway URL is absent (local dev), every call falls back to the
// local implementation and the status panel says "local fallback". When one
// is present we attempt the gateway call with a short timeout and fall back
// gracefully on any error, recording the last result for the status panel.
// Success is never faked: an archive only counts when the gateway confirms it.

const CONNECTORS = [
  { id: 'github', label: 'GitHub (journal archive)', env: 'GITHUB_GATEWAY_URL' },
  { id: 'pinecone', label: 'Pinecone (memory)', env: 'PINECONE_GATEWAY_URL' },
  { id: 'box', label: 'Box (journal archive)', env: 'BOX_GATEWAY_URL' },
  { id: 'deepgram', label: 'Deepgram (voice)', env: 'DEEPGRAM_GATEWAY_URL' },
  { id: 'model', label: 'Model (drafting brain)', env: 'MODEL_GATEWAY_URL' },
];

// Tool actions Muselet can take, shown in the UI like a connector panel.
// Local tools always work; connector tools light up when their gateway is
// connected. External actions (sending, posting) are never tools — drafts
// wait behind the approval gate.
const TOOLS = [
  { id: 'memory', label: 'Memory — remember / recall / forget', kind: 'local' },
  { id: 'tasks', label: 'Tasks — add / list / complete, overdue flags', kind: 'local' },
  { id: 'plan', label: 'Day planning from tasks + preferences', kind: 'local' },
  { id: 'draft', label: 'Draft messages behind an approval gate', kind: 'local' },
  { id: 'journal', label: 'Journal — log + export', kind: 'local' },
  { id: 'github-journal', label: 'Archive journal to GitHub', kind: 'connector', connector: 'github' },
  { id: 'model-chat', label: 'General-knowledge chat', kind: 'connector', connector: 'model' },
  { id: 'voice', label: 'Voice in/out', kind: 'connector', connector: 'deepgram' },
  { id: 'semantic-memory', label: 'Semantic memory recall', kind: 'connector', connector: 'pinecone' },
];

const TIMEOUT_MS = 2500;
const MODEL_TIMEOUT_MS = 30000; // model generation is slower than gateway pings
const DEFAULT_GEMINI_MODEL = 'gemini-flash-latest';
const lastResult = {}; // id -> { ok, detail, at }

function gatewayUrl(id, env = process.env) {
  const c = CONNECTORS.find((x) => x.id === id);
  const url = c && env[c.env];
  return url ? String(url).replace(/\/+$/, '') : null;
}

// Which wire shape the model connector speaks. The Fly Google Gemini
// connector proxies the native Gemini API (gateway URL contains
// /gateway/gemini/); other model connectors are OpenAI-compatible.
// MODEL_API_STYLE=gemini|openai overrides the detection either way.
function modelApiStyle(env = process.env, base = gatewayUrl('model', env)) {
  const override = String(env.MODEL_API_STYLE || '').trim().toLowerCase();
  if (override === 'gemini' || override === 'openai') return override;
  return base && base.includes('/gateway/gemini/') ? 'gemini' : 'openai';
}

function modelName(env = process.env, base = gatewayUrl('model', env)) {
  if (env.MODEL_NAME) return env.MODEL_NAME;
  return modelApiStyle(env, base) === 'gemini' ? DEFAULT_GEMINI_MODEL : 'default';
}

function githubRepo(env = process.env) {
  const repo = String(env.GITHUB_REPO || '').trim();
  return /^[\w.-]+\/[\w.-]+$/.test(repo) ? repo : null;
}

function isConfigured(id, env = process.env) {
  if (!gatewayUrl(id, env)) return false;
  // GitHub also needs a target repo before it can archive or report status.
  if (id === 'github') return Boolean(githubRepo(env));
  return true;
}

function status(env = process.env) {
  return CONNECTORS.map((c) => {
    const configured = isConfigured(c.id, env);
    let mode = configured ? 'gateway configured' : 'local fallback';
    if (c.id === 'github' && gatewayUrl('github', env) && !githubRepo(env)) {
      mode = 'gateway configured, GITHUB_REPO missing';
    }
    const entry = {
      id: c.id,
      label: c.label,
      env: c.env,
      configured,
      mode,
      lastResult: lastResult[c.id] || null,
    };
    if (c.id === 'github') entry.repo = githubRepo(env);
    if (c.id === 'model') {
      entry.model = modelName(env);
      entry.apiStyle = modelApiStyle(env);
      entry.label = (entry.apiStyle === 'gemini' ? 'Gemini' : 'Model') +
        ' (' + entry.model + ')';
    }
    return entry;
  });
}

function record(id, ok, detail) {
  lastResult[id] = { ok, detail, at: new Date().toISOString() };
  return lastResult[id];
}

async function readBody(res) {
  const text = await res.text();
  try { return JSON.parse(text); } catch { return { raw: String(text).slice(0, 200) }; }
}

async function gatewayCall(id, pathSuffix, payload, opts = {}) {
  const env = opts.env || process.env;
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const base = gatewayUrl(id, env);
  if (!base) return { ok: false, fallback: true, detail: 'no gateway URL configured' };
  try {
    const res = await fetchImpl(base + pathSuffix, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(opts.timeoutMs || TIMEOUT_MS),
    });
    const body = await readBody(res);
    const ok = res.ok;
    record(id, ok, ok ? 'gateway responded ' + res.status : 'gateway HTTP ' + res.status);
    return { ok, fallback: !ok, status: res.status, body, detail: lastResult[id].detail };
  } catch (err) {
    record(id, false, 'gateway unreachable: ' + err.message);
    return { ok: false, fallback: true, detail: lastResult[id].detail };
  }
}

// --- GitHub connector (first connector) ------------------------------------
// Real GitHub REST calls, routed through the Fly gateway so the OAuth token
// never touches the Sprite. The gateway base URL is expected to proxy to
// api.github.com, so paths below are plain GitHub API paths.

const GITHUB_HEADERS = {
  accept: 'application/vnd.github+json',
  'user-agent': 'Muselet/1.0 (Fly Hack-mas 2026)',
  'x-github-api-version': '2022-11-28',
};

async function githubRequest(method, apiPath, body, opts = {}) {
  const env = opts.env || process.env;
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const base = gatewayUrl('github', env);
  const res = await fetchImpl(base + apiPath, {
    method,
    headers: body ? { ...GITHUB_HEADERS, 'content-type': 'application/json' } : { ...GITHUB_HEADERS },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(opts.timeoutMs || TIMEOUT_MS),
  });
  return { res, body: await readBody(res) };
}

// Read path that proves the connector in the demo: repo metadata via gateway.
async function githubStatus(opts = {}) {
  const env = opts.env || process.env;
  const repo = githubRepo(env);
  if (!isConfigured('github', env)) {
    return {
      configured: false,
      ok: false,
      mode: 'local fallback',
      repo,
      detail: 'GitHub connector not configured — set GITHUB_GATEWAY_URL and GITHUB_REPO (owner/repo) on the Sprite service.',
    };
  }
  try {
    const { res, body } = await githubRequest('GET', `/repos/${repo}`, null, opts);
    if (!res.ok) {
      record('github', false, `GitHub repo lookup HTTP ${res.status}`);
      return { configured: true, ok: false, mode: 'gateway configured', repo, detail: lastResult.github.detail };
    }
    record('github', true, `GitHub repo ${body.full_name || repo} reachable via gateway`);
    return {
      configured: true,
      ok: true,
      mode: 'gateway configured',
      repo,
      full_name: body.full_name || repo,
      default_branch: body.default_branch || null,
      pushed_at: body.pushed_at || null,
      html_url: body.html_url || null,
      detail: lastResult.github.detail,
    };
  } catch (err) {
    record('github', false, 'GitHub gateway unreachable: ' + err.message);
    return { configured: true, ok: false, mode: 'gateway configured', repo, detail: lastResult.github.detail };
  }
}

// Archive the dated journal markdown into the repo via the Contents API:
// GET the existing file for its sha (update), or create it when 404.
async function githubArchive(filename, markdown, opts = {}) {
  const env = opts.env || process.env;
  const repo = githubRepo(env);
  if (!isConfigured('github', env)) {
    return { archived: false, fallback: true, detail: 'GitHub not configured (needs GITHUB_GATEWAY_URL + GITHUB_REPO)' };
  }
  const archivePath = 'journal/' + filename;
  const apiPath = `/repos/${repo}/contents/${archivePath.split('/').map(encodeURIComponent).join('/')}`;
  try {
    const existing = await githubRequest('GET', apiPath, null, opts);
    let sha;
    if (existing.res.ok) {
      sha = existing.body && existing.body.sha;
    } else if (existing.res.status !== 404) {
      record('github', false, `GitHub contents lookup HTTP ${existing.res.status}`);
      return { archived: false, fallback: true, detail: lastResult.github.detail };
    }
    const putBody = {
      message: `Muselet journal archive ${filename}`,
      content: Buffer.from(markdown, 'utf8').toString('base64'),
    };
    if (sha) putBody.sha = sha;
    const put = await githubRequest('PUT', apiPath, putBody, opts);
    if (!put.res.ok) {
      record('github', false, `GitHub contents write HTTP ${put.res.status}`);
      return { archived: false, fallback: true, detail: lastResult.github.detail };
    }
    const htmlUrl = put.body && put.body.content && put.body.content.html_url;
    const commitSha = put.body && put.body.commit && put.body.commit.sha;
    record('github', true, `journal archived to ${repo}/${archivePath}`);
    return {
      archived: true,
      fallback: false,
      repo,
      path: archivePath,
      htmlUrl: htmlUrl || null,
      commitSha: commitSha || null,
      updated: Boolean(sha),
      detail: lastResult.github.detail,
    };
  } catch (err) {
    record('github', false, 'GitHub gateway unreachable: ' + err.message);
    return { archived: false, fallback: true, detail: lastResult.github.detail };
  }
}

// Archive ordering: GitHub first (the connected connector), Box only as
// fallback when GitHub is unconfigured or fails. The caller always writes
// the local export file too. The result says honestly which archive landed.
async function archiveJournal(filename, markdown, opts = {}) {
  const github = await githubArchive(filename, markdown, opts);
  if (github.archived) {
    return {
      archivedTo: 'github',
      github,
      box: { archived: false, detail: 'Box not attempted — GitHub archive succeeded.' },
      detail: `Archived to GitHub (${github.repo}/${github.path}).`,
    };
  }
  const boxResult = await boxArchive(filename, markdown, opts);
  const box = boxResult.ok
    ? { archived: true, detail: 'Archived to Box via connector gateway.' }
    : { archived: false, detail: 'Box not archived (' + boxResult.detail + ').' };
  if (box.archived) {
    return {
      archivedTo: 'box',
      github,
      box,
      detail: `GitHub archive failed (${github.detail}); archived to Box instead.`,
    };
  }
  return {
    archivedTo: null,
    github,
    box,
    detail: `No connector archive succeeded — GitHub: ${github.detail}; Box: ${box.detail} Local file saved instead.`,
  };
}

// Semantic recall via Pinecone connector; caller falls back to local search.
async function pineconeRecall(query, opts = {}) {
  return gatewayCall('pinecone', '/query', { query, topK: 5 }, opts);
}

// Archive a journal markdown file via Box connector.
async function boxArchive(filename, markdown, opts = {}) {
  return gatewayCall('box', '/upload', { filename, content: markdown, contentType: 'text/markdown' }, opts);
}

// Transcribe audio (base64) via Deepgram connector.
async function deepgramTranscribe(audioBase64, mimeType, opts = {}) {
  return gatewayCall('deepgram', '/transcribe', { audioBase64, mimeType, language: 'en' }, opts);
}

// General-knowledge chat + draft polishing via a model connector.
// Two wire shapes, picked by modelApiStyle():
//   gemini  Fly Google Gemini connector (native Gemini API):
//           POST {gateway}/v1beta/models/{MODEL_NAME}:generateContent
//           { systemInstruction, contents, generationConfig }
//   openai  OpenAI-compatible: POST {gateway}/chat/completions
//           { model: MODEL_NAME, messages: [...] }
// The credential lives in Fly's gateway; we send no authorization header.
// Returns null on any failure so callers can fall back honestly —
// knowledge answers are never faked.
function geminiRequest(messages) {
  const system = messages.filter((m) => m.role === 'system')
    .map((m) => m.content).join('\n\n');
  const contents = messages.filter((m) => m.role !== 'system').map((m) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: m.content }],
  }));
  const body = {
    contents: contents.length ? contents : [{ role: 'user', parts: [{ text: '' }] }],
    generationConfig: { temperature: 0.7 },
  };
  if (system) body.systemInstruction = { parts: [{ text: system }] };
  return body;
}

function geminiText(body) {
  const parts = body && body.candidates && body.candidates[0] &&
    body.candidates[0].content && body.candidates[0].content.parts;
  if (!Array.isArray(parts)) return null;
  const text = parts.map((part) => (part && part.text) || '').join('');
  return text.trim() ? text : null;
}

async function modelChat(messages, opts = {}) {
  const env = opts.env || process.env;
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const base = gatewayUrl('model', env);
  if (!base) return null;
  const style = modelApiStyle(env, base);
  const name = modelName(env, base);
  const url = style === 'gemini'
    ? base + '/v1beta/models/' + encodeURIComponent(name) + ':generateContent'
    : base + '/chat/completions';
  const payload = style === 'gemini'
    ? geminiRequest(messages)
    : { model: name, messages, temperature: 0.7 };
  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(opts.timeoutMs || MODEL_TIMEOUT_MS),
    });
    const body = await readBody(res);
    if (!res.ok) {
      record('model', false, 'model gateway HTTP ' + res.status);
      return null;
    }
    const text = style === 'gemini'
      ? geminiText(body)
      : body && body.choices && body.choices[0] &&
        body.choices[0].message && body.choices[0].message.content;
    if (typeof text !== 'string' || !text.trim()) {
      record('model', false, 'model gateway returned no content');
      return null;
    }
    record('model', true, 'model chat via gateway (' + name + ')');
    return text.trim();
  } catch (err) {
    record('model', false, 'model gateway unreachable: ' + err.message);
    return null;
  }
}

async function modelDraft(prompt, opts = {}) {
  return modelChat([
    { role: 'system', content: 'You polish short personal messages. Warm, natural English. Keep every fact exactly as-is.' },
    { role: 'user', content: prompt },
  ], opts);
}

module.exports = {
  status,
  gatewayUrl,
  githubRepo,
  isConfigured,
  githubStatus,
  githubArchive,
  archiveJournal,
  pineconeRecall,
  boxArchive,
  deepgramTranscribe,
  modelDraft,
  modelChat,
  modelApiStyle,
  modelName,
  MODEL_TIMEOUT_MS,
  TOOLS,
};
