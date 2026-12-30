'use strict';

const $ = (id) => document.getElementById(id);
let currentDraft = null;

const SUGGESTED = [
  'My name is Alex',
  'Remember: my nephew turns five in January and loves dinosaurs',
  'Remind me to buy a birthday gift by tomorrow',
  "What's on my plate tomorrow?",
  'Plan my tomorrow',
  'Draft a birthday message for my nephew',
];

function bubble(text, who) {
  const div = document.createElement('div');
  div.className = 'bubble ' + who;
  div.textContent = text;
  $('chat').appendChild(div);
  $('chat').scrollTop = $('chat').scrollHeight;
  return div;
}

function speak(text) {
  if (!('speechSynthesis' in window)) return;
  const u = new SpeechSynthesisUtterance(text.replace(/\s+/g, ' ').slice(0, 300));
  u.lang = 'en-US';
  speechSynthesis.cancel();
  speechSynthesis.speak(u);
}

async function api(path, body) {
  const res = await fetch(path, {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function showDraft(draft) {
  currentDraft = draft;
  $('draft-card').hidden = !draft;
  if (!draft) return;
  $('draft-meta').textContent = `For ${draft.personName} · kind: ${draft.kind} · status: ${draft.status}`;
  $('draft-text').value = draft.text;
  const w = $('draft-warnings');
  if (draft.warnings && draft.warnings.length) {
    w.style.display = 'block';
    w.textContent = '⚠️ ' + draft.warnings.join('\n⚠️ ');
  } else {
    w.style.display = 'none';
  }
}

async function loadGithubStatus() {
  const { data } = await api('/api/github/status');
  $('github-status').textContent = data.ok
    ? `🐙 GitHub connector live: ${data.full_name} (default branch ${data.default_branch}, last pushed ${data.pushed_at}).`
    : `🐙 GitHub: ${data.detail}`;
}

function taskState(t) {
  if (t.status === 'done') return 'done';
  const today = new Date().toISOString().slice(0, 10);
  if (t.due < today) return 'overdue';
  if (t.due === today) return 'due today';
  return 'open';
}

async function refresh() {
  const { data } = await api('/api/state');
  $('memories').innerHTML = data.memories.map((m) =>
    `<li><span class="badge local">${esc(m.category)}</span> ${esc(m.text)}</li>`).join('')
    || '<li>Nothing yet — tell her: "Remember: ..."</li>';
  $('demo-banner').hidden = !data.demo;
  $('people').innerHTML = (data.people.length ? data.people : []).map((p) =>
    `<li><b>${esc(p.name)}</b> (${esc(p.relation)})` +
    (p.doNotContact ? ' 🚫 do not contact' : '') +
    (p.rule ? `<br><small>${esc(p.rule)}</small>` : '') + '</li>').join('')
    || '<li>No people yet — she learns them as you mention them.</li>';
  $('tasks').innerHTML = data.tasks.map((t) => {
    const state = taskState(t);
    return `<li><span class="badge ${state === 'overdue' ? 'overdue' : state === 'done' ? 'gateway' : 'local'}">${state}</span> ` +
      `<b>${esc(t.due || '')}</b> — ${esc(t.title)}</li>`;
  }).join('') || '<li>No tasks yet — "Remind me to ... by tomorrow"</li>';
  $('journal').innerHTML = data.journal.slice(0, 8).map((j) =>
    `<li><b>${esc(j.date)}</b> [${esc(j.type)}] ${esc(j.text)}</li>`).join('')
    || '<li>Empty journal — a fresh notebook for the new year.</li>';
  const connById = Object.fromEntries(data.connectors.map((c) => [c.id, c]));
  $('tools').innerHTML = (data.tools || []).map((t) => {
    const live = t.kind === 'local' || (connById[t.connector] && connById[t.connector].configured);
    return `<li>${live ? '✅' : '⚪'} ${esc(t.label)} <span class="badge ${live ? 'gateway' : 'local'}">${t.kind === 'local' ? 'local' : live ? 'connector live' : 'connector not connected'}</span></li>`;
  }).join('');
  $('connectors').innerHTML = data.connectors.map((c) =>
    `<li><b>${esc(c.label)}</b> <span class="badge ${c.configured ? 'gateway' : 'local'}">${esc(c.mode)}</span>` +
    (c.repo ? `<br><small>repo: ${esc(c.repo)}</small>` : '') +
    (c.lastResult ? `<br><small>last: ${esc(c.lastResult.detail)}</small>` : '') + '</li>').join('');
  loadGithubStatus();
}

async function ask(prompt) {
  bubble(prompt, 'me');
  const { data } = await api('/api/ask', { prompt });
  bubble(data.reply || data.error || '...', 'her');
  if (data.toolsUsed && data.toolsUsed.length) {
    bubble('🛠️ Used: ' + data.toolsUsed.join(', '), 'her');
  }
  if (data.warnings && data.warnings.length) bubble('⚠️ ' + data.warnings.join('\n⚠️ '), 'her');
  if (data.draft) {
    showDraft(data.draft);
    speak(`I drafted a ${data.draft.kind} message for ${data.draft.personName}. Check it before you approve.`);
  } else {
    speak(data.reply || '');
  }
  refresh();
}

$('chips').innerHTML = '';
for (const s of SUGGESTED) {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = s;
  b.onclick = () => ask(s);
  $('chips').appendChild(b);
}

$('ask-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const v = $('prompt').value.trim();
  if (!v) return;
  $('prompt').value = '';
  ask(v);
});

$('approve').onclick = async () => {
  if (!currentDraft) return;
  let { status, data } = await api(`/api/drafts/${currentDraft.id}/approve`, {});
  if (status === 409 && data.dedupe) {
    if (!confirm(data.error + '\n\nApprove anyway?')) return;
    ({ status, data } = await api(`/api/drafts/${currentDraft.id}/approve`, { force: true }));
  }
  if (status === 200) {
    bubble(`✅ Approved and logged to the journal. I did not send it — sending is your job, always.`, 'her');
    showDraft(null);
  } else {
    bubble('❌ ' + (data.error || 'approval failed'), 'her');
  }
  refresh();
};

$('save-edit').onclick = async () => {
  if (!currentDraft) return;
  const { status, data } = await api(`/api/drafts/${currentDraft.id}/edit`, { text: $('draft-text').value });
  bubble(status === 200 ? '💾 Edit saved — still waiting for your approval.' : '❌ ' + data.error, 'her');
  if (status === 200) showDraft(data.draft);
};

$('reject').onclick = async () => {
  if (!currentDraft) return;
  const { status, data } = await api(`/api/drafts/${currentDraft.id}/reject`, {});
  bubble(status === 200 ? '🗑️ Draft thrown away. Nothing was logged, nothing sent.' : '❌ ' + data.error, 'her');
  if (status === 200) showDraft(null);
  refresh();
};

$('export').onclick = async () => {
  const { data } = await api('/api/journal/export', {});
  $('export-note').textContent = `Saved locally: ${data.file}. ${data.detail}`;
  bubble(`📦 Journal exported to ${data.file}. ${data.detail}` +
    (data.toolsUsed ? '\n🛠️ Used: ' + data.toolsUsed.join(', ') : ''), 'her');
  refresh();
};

$('reset').onclick = async () => {
  await api('/api/reset', {});
  showDraft(null);
  bubble('↺ Fresh start. I know nobody again — what is your name?', 'her');
  refresh();
};

$('load-demo').onclick = async () => {
  await api('/api/demo', {});
  showDraft(null);
  bubble('🧪 Fictional demo data loaded — sample people, memories, and tasks so you can see how I work. None of it is a real person. "Start fresh" empties me again.', 'her');
  refresh();
};

// Voice input via Web Speech API (en-US). The Deepgram connector is the
// Sprite path (POST /api/voice/transcribe); text always works without either.
const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
if (Recognition) {
  $('voice-hint').textContent = '🎤 Voice input is available (English). On the Sprite, the Deepgram connector handles voice.';
  $('mic').onclick = () => {
    const rec = new Recognition();
    rec.lang = 'en-US';
    rec.interimResults = false;
    rec.onresult = (e) => { $('prompt').value = e.results[0][0].transcript; $('ask-form').requestSubmit(); };
    rec.onerror = () => bubble('🎤 I could not hear that — just type it.', 'her');
    rec.start();
    bubble('🎤 Listening… go ahead.', 'her');
  };
} else {
  $('mic').disabled = true;
  $('voice-hint').textContent = 'This browser has no Web Speech API — type instead, or use the Deepgram connector on the Sprite.';
}

bubble('Hi, I am Muselet — a brand-new personal agent living on your Sprite. I do not know you yet: what is your name? Then tell me what to remember, give me a task, or load the fictional demo data to see how I work. I never act without your OK.', 'her');
refresh();
