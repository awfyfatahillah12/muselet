'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const connectors = require('../lib/connectors');

const GH_ENV = {
  GITHUB_GATEWAY_URL: 'http://sprite.internal/v1/gateway/github',
  GITHUB_REPO: 'demo-owner/muselet-journal',
};
const BOX_ENV = { BOX_GATEWAY_URL: 'http://sprite.internal/v1/gateway/box' };

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  };
}

// Stub fetch that records calls and routes by URL/method.
function stubFetch(handler) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const call = { url, method: init.method || 'GET', headers: init.headers || {}, body: init.body ? JSON.parse(init.body) : null };
    calls.push(call);
    return handler(call);
  };
  return { calls, fetchImpl };
}

test('connector panel lists GitHub first, configured only with gateway + repo', () => {
  const bare = connectors.status({});
  assert.equal(bare[0].id, 'github');
  assert.equal(bare[0].label, 'GitHub (journal archive)');
  assert.equal(bare[0].configured, false);
  assert.equal(bare[0].mode, 'local fallback');

  const noRepo = connectors.status({ GITHUB_GATEWAY_URL: GH_ENV.GITHUB_GATEWAY_URL });
  assert.equal(noRepo[0].configured, false);
  assert.match(noRepo[0].mode, /GITHUB_REPO missing/);

  const full = connectors.status(GH_ENV);
  assert.equal(full[0].configured, true);
  assert.equal(full[0].mode, 'gateway configured');
  assert.equal(full[0].repo, 'demo-owner/muselet-journal');
});

test('githubStatus: local-fallback note when not configured, no fetch attempted', async () => {
  const { calls, fetchImpl } = stubFetch(() => jsonResponse(200, {}));
  const r = await connectors.githubStatus({ env: {}, fetchImpl });
  assert.equal(r.configured, false);
  assert.equal(r.mode, 'local fallback');
  assert.match(r.detail, /GITHUB_GATEWAY_URL and GITHUB_REPO/);
  assert.equal(calls.length, 0);
});

test('githubStatus: fetches repo metadata through the gateway', async () => {
  const { calls, fetchImpl } = stubFetch(() => jsonResponse(200, {
    full_name: 'demo-owner/muselet-journal',
    default_branch: 'main',
    pushed_at: '2026-12-30T10:00:00Z',
    html_url: 'https://github.com/demo-owner/muselet-journal',
  }));
  const r = await connectors.githubStatus({ env: GH_ENV, fetchImpl });
  assert.equal(r.ok, true);
  assert.equal(r.full_name, 'demo-owner/muselet-journal');
  assert.equal(r.default_branch, 'main');
  assert.equal(r.pushed_at, '2026-12-30T10:00:00Z');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'GET');
  assert.equal(calls[0].url, 'http://sprite.internal/v1/gateway/github/repos/demo-owner/muselet-journal');
  assert.equal(calls[0].headers.accept, 'application/vnd.github+json');
  assert.match(calls[0].headers['user-agent'], /Muselet/);
});

test('githubArchive: updates existing file with sha, base64 content, proper headers', async () => {
  const { calls, fetchImpl } = stubFetch((call) => {
    if (call.method === 'GET') return jsonResponse(200, { sha: 'abc123sha' });
    return jsonResponse(200, {
      content: { html_url: 'https://github.com/demo-owner/muselet-journal/blob/main/journal/journal-2026-12-31.md' },
      commit: { sha: 'commitsha1' },
    });
  });
  const r = await connectors.githubArchive('journal-2026-12-31.md', '# Journal\nhello', { env: GH_ENV, fetchImpl });
  assert.equal(r.archived, true);
  assert.equal(r.updated, true);
  assert.equal(r.path, 'journal/journal-2026-12-31.md');
  assert.equal(r.commitSha, 'commitsha1');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].method, 'GET');
  assert.equal(calls[0].url, 'http://sprite.internal/v1/gateway/github/repos/demo-owner/muselet-journal/contents/journal/journal-2026-12-31.md');
  const put = calls[1];
  assert.equal(put.method, 'PUT');
  assert.equal(put.headers.accept, 'application/vnd.github+json');
  assert.match(put.headers['user-agent'], /Muselet/);
  assert.equal(put.body.sha, 'abc123sha');
  assert.equal(Buffer.from(put.body.content, 'base64').toString('utf8'), '# Journal\nhello');
  assert.match(put.body.message, /Muselet journal archive journal-2026-12-31\.md/);
});

test('githubArchive: creates the file without sha when GET returns 404', async () => {
  const { calls, fetchImpl } = stubFetch((call) => {
    if (call.method === 'GET') return jsonResponse(404, { message: 'Not Found' });
    return jsonResponse(201, { content: { html_url: 'https://example.com/x' }, commit: { sha: 'newsha' } });
  });
  const r = await connectors.githubArchive('journal-2026-12-31.md', '# Journal', { env: GH_ENV, fetchImpl });
  assert.equal(r.archived, true);
  assert.equal(r.updated, false);
  assert.equal('sha' in calls[1].body, false);
});

test('archive ordering: GitHub success means Box is never attempted', async () => {
  const { calls, fetchImpl } = stubFetch((call) => {
    if (call.url.includes('/gateway/box')) return jsonResponse(200, {});
    if (call.method === 'GET') return jsonResponse(404, {});
    return jsonResponse(201, { content: {}, commit: { sha: 's' } });
  });
  const r = await connectors.archiveJournal('journal-2026-12-31.md', '# Journal', { env: { ...GH_ENV, ...BOX_ENV }, fetchImpl });
  assert.equal(r.archivedTo, 'github');
  assert.equal(r.github.archived, true);
  assert.equal(r.box.archived, false);
  assert.match(r.box.detail, /not attempted/);
  assert.equal(calls.some((c) => c.url.includes('/gateway/box')), false);
});

test('archive ordering: GitHub failure falls back to Box', async () => {
  const { calls, fetchImpl } = stubFetch((call) => {
    if (call.url.includes('/gateway/box')) return jsonResponse(200, { ok: true });
    if (call.method === 'GET') return jsonResponse(404, {});
    return jsonResponse(500, { message: 'boom' });
  });
  const r = await connectors.archiveJournal('journal-2026-12-31.md', '# Journal', { env: { ...GH_ENV, ...BOX_ENV }, fetchImpl });
  assert.equal(r.archivedTo, 'box');
  assert.equal(r.github.archived, false);
  assert.equal(r.box.archived, true);
  assert.match(r.detail, /archived to Box instead/);
  assert.equal(calls.some((c) => c.url.includes('/gateway/box')), true);
});

test('archive ordering: nothing configured archives nowhere and says so', async () => {
  const { calls, fetchImpl } = stubFetch(() => jsonResponse(200, {}));
  const r = await connectors.archiveJournal('journal-2026-12-31.md', '# Journal', { env: {}, fetchImpl });
  assert.equal(r.archivedTo, null);
  assert.equal(r.github.archived, false);
  assert.equal(r.box.archived, false);
  assert.match(r.detail, /No connector archive succeeded/);
  assert.equal(calls.length, 0);
});

test('GET /api/github/status and /api/connectors fall back honestly when unconfigured', async (t) => {
  const saved = { ...process.env };
  delete process.env.GITHUB_GATEWAY_URL;
  delete process.env.GITHUB_REPO;
  t.after(() => { process.env = saved; });
  const { server } = require('../server');
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;

  const statusRes = await fetch(base + '/api/github/status');
  assert.equal(statusRes.status, 200);
  const statusBody = await statusRes.json();
  assert.equal(statusBody.configured, false);
  assert.equal(statusBody.mode, 'local fallback');

  const connRes = await fetch(base + '/api/connectors');
  const connBody = await connRes.json();
  assert.equal(connBody.connectors[0].id, 'github');
  assert.equal(connBody.connectors[0].label, 'GitHub (journal archive)');
});
