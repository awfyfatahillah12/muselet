'use strict';

// Muselet — a tiny personal agent that lives on your Fly Sprite.
// Zero-dependency Node server. Run: node server.js (PORT overrides 8080).

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { createStore } = require('./lib/store');
const agent = require('./lib/agent');
const connectors = require('./lib/connectors');

const PORT = Number(process.env.PORT || 8080);
const HOST = '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');
const store = createStore();

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };

function sendJson(res, status, obj) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 2_000_000) reject(new Error('body too large'));
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch { reject(new Error('invalid JSON')); }
    });
    req.on('error', reject);
  });
}

function serveStatic(res, file) {
  const full = path.join(PUBLIC_DIR, file);
  if (!full.startsWith(PUBLIC_DIR) || !fs.existsSync(full)) {
    res.writeHead(404, { 'content-type': 'text/plain' });
    return res.end('not found');
  }
  res.writeHead(200, { 'content-type': MIME[path.extname(full)] || 'text/plain' });
  res.end(fs.readFileSync(full));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const route = req.method + ' ' + url.pathname;
  const data = store.load();

  try {
    if (route === 'GET /') return serveStatic(res, 'index.html');
    if (route === 'GET /app.js') return serveStatic(res, 'app.js');
    if (route === 'GET /style.css') return serveStatic(res, 'style.css');
    if (route === 'GET /health') return sendJson(res, 200, { ok: true, app: 'muselet' });

    if (route === 'GET /api/state') {
      return sendJson(res, 200, {
        memories: data.memories,
        people: data.people,
        tasks: data.tasks,
        drafts: data.drafts.filter((d) => d.status === 'pending'),
        journal: [...data.journal].reverse(),
        summary: agent.summary(data),
        demo: Boolean(data.demo),
        ownerName: data.ownerName || null,
        connectors: connectors.status(),
        tools: connectors.TOOLS,
      });
    }

    if (route === 'GET /api/connectors') {
      return sendJson(res, 200, { connectors: connectors.status(), tools: connectors.TOOLS });
    }

    if (route === 'GET /api/github/status') {
      return sendJson(res, 200, await connectors.githubStatus());
    }

    if (route === 'POST /api/ask') {
      const body = await readJson(req);
      if (!String(body.prompt || '').trim()) return sendJson(res, 400, { error: 'prompt is required' });
      const result = await agent.ask(data, body.prompt);
      store.save();
      return sendJson(res, 200, result);
    }

    const draftMatch = url.pathname.match(/^\/api\/drafts\/([\w-]+)\/(approve|edit|reject)$/);
    if (req.method === 'POST' && draftMatch) {
      const [, id, action] = draftMatch;
      const body = await readJson(req);
      let result;
      if (action === 'approve') result = agent.approveDraft(data, id, { force: Boolean(body.force) });
      else if (action === 'edit') result = agent.editDraft(data, id, body.text);
      else result = agent.rejectDraft(data, id);
      if (result.error) return sendJson(res, result.status || 400, result);
      store.save();
      return sendJson(res, 200, result);
    }

    if (route === 'POST /api/journal/export') {
      const markdown = agent.journalMarkdown(data);
      const exportDir = path.join(store.dir, '..', 'exports');
      fs.mkdirSync(exportDir, { recursive: true });
      const filename = `journal-${agent.today()}.md`;
      fs.writeFileSync(path.join(exportDir, filename), markdown);
      // Archive through the connector gateway: GitHub first, Box fallback.
      // Local file always written; response says honestly what succeeded.
      const archive = await connectors.archiveJournal(filename, markdown);
      return sendJson(res, 200, {
        file: 'exports/' + filename,
        markdown,
        archivedTo: archive.archivedTo,
        github: archive.github,
        box: archive.box,
        detail: archive.detail,
        toolsUsed: archive.archivedTo === 'github'
          ? ['journal export', 'GitHub connector']
          : archive.archivedTo === 'box'
            ? ['journal export', 'Box connector']
            : ['journal export (local only)'],
      });
    }

    if (route === 'POST /api/voice/transcribe') {
      const body = await readJson(req);
      const dg = await connectors.deepgramTranscribe(body.audioBase64 || '', body.mimeType || 'audio/webm');
      if (!dg.ok) {
        return sendJson(res, 501, {
          error: 'Deepgram gateway not available (' + dg.detail + '). Use browser voice input or type instead.',
          fallback: 'web-speech-api',
        });
      }
      return sendJson(res, 200, { transcript: (dg.body && (dg.body.transcript || dg.body.text)) || '' });
    }

    if (route === 'POST /api/reset') {
      store.reset();
      return sendJson(res, 200, { ok: true, note: 'fresh start: empty memory, onboarding state' });
    }

    if (route === 'POST /api/demo') {
      store.loadDemo();
      return sendJson(res, 200, { ok: true, note: 'fictional demo data loaded (clearly labeled demo)' });
    }

    return sendJson(res, 404, { error: 'not found: ' + route });
  } catch (err) {
    return sendJson(res, 500, { error: err.message });
  }
});

if (require.main === module) {
  server.listen(PORT, HOST, () => {
    console.log(`Muselet listening on http://${HOST}:${PORT}`);
    console.log('Connectors:', connectors.status().map((c) => `${c.id}=${c.mode}`).join(' '));
  });
}

module.exports = { server };
