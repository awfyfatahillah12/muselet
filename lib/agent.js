'use strict';

const crypto = require('node:crypto');
const memory = require('./memory');
const connectors = require('./connectors');

// Muselet — a tiny personal agent that lives on your Fly Sprite. She
// remembers, plans, drafts, and never acts without your OK.
//
// Built for Fly.io Hack-mas (Dec 26 - Jan 1): a personal agent on a Sprite
// using a Sprites connector. The journal archives to GitHub through the
// connector gateway, so your keys never touch the Sprite.
//
// Brain honesty: demo paths run on deterministic local intents below. If
// MODEL_GATEWAY_URL is set, the model connector only polishes drafts; on
// any failure the local draft stands. Nothing is faked, and nothing is
// ever sent — drafts sit behind the approval gate, approving only logs.

const SYSTEM_PROMPT = [
  'You are Muselet, a brand-new tiny personal agent living on your human\'s Fly Sprite, built for Fly.io Hack-mas.',
  'You are warm, concise, and speak English. You remember what your human tells you, help plan, and draft messages.',
  'You never take external actions (sending, posting, buying, booking) without explicit approval — drafts wait behind an approval gate.',
  'Use the memory and task context provided when relevant; if it is not relevant, just answer the question helpfully.',
  'If you do not know something, say so plainly. Never invent facts about your human.',
].join(' ');

function today() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date());
}

function addDays(iso, days) {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const WEEKDAYS = { sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6 };

function parseWhen(text, baseIso = today()) {
  const lower = String(text || '').toLowerCase();
  const explicit = lower.match(/\b(\d{4}-\d{2}-\d{2})\b/);
  if (explicit) return explicit[1];
  if (/\btoday\b/.test(lower)) return baseIso;
  if (/\btomorrow\b/.test(lower)) return addDays(baseIso, 1);
  const inDays = lower.match(/\bin (\d+) days?\b/);
  if (inDays) return addDays(baseIso, Number(inDays[1]));
  if (/\bnext week\b/.test(lower)) return addDays(baseIso, 7);
  if (/\bnew year'?s?( day)?\b/.test(lower)) {
    const year = Number(baseIso.slice(0, 4));
    const jan1 = `${year}-01-01`;
    return baseIso <= jan1 ? jan1 : `${year + 1}-01-01`;
  }
  for (const [name, dow] of Object.entries(WEEKDAYS)) {
    if (new RegExp('\\b' + name + '\\b').test(lower)) {
      const base = new Date(baseIso + 'T00:00:00Z');
      let add = (dow - base.getUTCDay() + 7) % 7;
      if (add === 0) add = 7;
      return addDays(baseIso, add);
    }
  }
  return null;
}

function journal(data, type, text, extra = {}) {
  const entry = { id: 'j-' + crypto.randomUUID().slice(0, 8), date: today(), type, text, ...extra };
  data.journal.push(entry);
  return entry;
}

function categorize(text, person) {
  const lower = text.toLowerCase();
  if (/resolution|i promised|i will|i'm going to/.test(lower)) return 'promise';
  if (person && !/^i (prefer|love|hate)/.test(lower)) return 'person';
  if (/prefer|love|hate|favorite|favourite|always|never drink|decaf/.test(lower)) return 'preference';
  if (/task|todo|need to/.test(lower)) return 'task';
  if (/is|are|turns|lives|works|allergic/.test(lower)) return 'fact';
  return 'note';
}

// --- memory intents ---------------------------------------------------------

function remember(data, text) {
  const body = text.replace(/^remember[:\s]*/i, '').trim();
  if (!body) return null;
  let person = memory.findPerson(data, body);
  if (!person) {
    const nameMatch = body.match(/\b(?:my\s+\w+\s+)?([A-Z][a-z]+)\s+(?:is|turns|lives|works|loves|hates)\b/);
    if (nameMatch && !/^(I|The|My)$/.test(nameMatch[1])) {
      const name = nameMatch[1];
      person = { id: name.toLowerCase(), name, relation: 'friend', doNotContact: false, rule: null };
      if (!data.people.some((p) => p.id === person.id)) data.people.push(person);
    }
  }
  const entry = {
    id: 'm-' + crypto.randomUUID().slice(0, 8),
    category: categorize(body, person),
    personId: person ? person.id : null,
    text: body,
    createdAt: today(),
  };
  data.memories.push(entry);
  journal(data, 'memory', `Remembered (${entry.category}): ${body}`);
  return {
    intent: 'remember',
    reply: `Got it — sealed in my memory under "${entry.category}"${person ? `, linked to ${person.name}` : ''}: ${body}`,
    memory: entry, warnings: [],
  };
}

function recall(data, text) {
  const hits = memory.searchMemories(data, text, 5);
  const taskHits = memory.searchTasks(data, text, today(), 3)
    .filter((r) => r.task.status === 'open');
  if (!hits.length && !taskHits.length) {
    return {
      intent: 'recall',
      reply: 'I do not have that in memory yet. Tell me with "Remember: ..." and I will keep it for good.',
      warnings: [],
    };
  }
  const lines = hits.map((r) => `• [${r.memory.category}] ${r.memory.text}`);
  const taskLines = taskHits.map((r) => `• [task · ${r.task.state}, due ${r.task.due}] ${r.task.title}`);
  return {
    intent: 'recall',
    reply: `Of course I remember:\n${[...lines, ...taskLines].join('\n')}`,
    memories: hits.map((r) => r.memory),
    warnings: [],
  };
}

function forget(data, text) {
  const query = text.replace(/^forget( about)?[:\s]*/i, '');
  const hits = memory.searchMemories(data, query, 5);
  if (!hits.length) {
    return { intent: 'forget', reply: 'Nothing in memory matches that, so nothing to forget.', warnings: [] };
  }
  const target = hits[0].memory;
  data.memories = data.memories.filter((m) => m.id !== target.id);
  journal(data, 'forget', `Forgot on request: ${target.text}`);
  return {
    intent: 'forget',
    reply: `Forgotten, and logged in the journal so the forgetting is honest: ${target.text}`,
    forgotten: target, warnings: [],
  };
}

// --- task intents -----------------------------------------------------------

function addTask(data, text) {
  let title = text
    .replace(/^(add a task|add task|task|remind me to|remind me|todo)[:\s]*/i, '')
    .trim();
  let whenText = text;
  const byMatch = title.match(/^(.*?)\s+by\s+(.+)$/i);
  if (byMatch) { title = byMatch[1].trim(); whenText = byMatch[2]; }
  const due = parseWhen(whenText) || parseWhen(text) || addDays(today(), 1);
  const task = {
    id: 't-' + crypto.randomUUID().slice(0, 8),
    title: title.replace(/[.\s]+$/, ''),
    due, status: 'open', createdAt: today(),
  };
  data.tasks.push(task);
  journal(data, 'task-added', `Task added (due ${due}): ${task.title}`);
  return {
    intent: 'add-task',
    reply: `On your plate: ${task.title} — due ${due}. I will keep it in sight.`,
    task: memory.decorateTask(task, today()), warnings: [],
  };
}

function listTasks(data, text) {
  const lower = text.toLowerCase();
  const open = memory.openTasks(data, today());
  let shown = open;
  let scope = 'everything open';
  if (/today/.test(lower)) {
    shown = open.filter((t) => t.due <= today());
    scope = 'today (including overdue)';
  } else if (/tomorrow/.test(lower)) {
    shown = open.filter((t) => t.due <= addDays(today(), 1));
    scope = 'by tomorrow (including overdue)';
  } else if (/overdue/.test(lower)) {
    shown = open.filter((t) => t.state === 'overdue');
    scope = 'overdue';
  }
  if (!shown.length) {
    return { intent: 'list-tasks', reply: `Nothing on your plate for ${scope}. Clear skies.`, tasks: [], warnings: [] };
  }
  const lines = shown.map((t) => `• [${t.state}] ${t.due} — ${t.title}`).join('\n');
  return {
    intent: 'list-tasks',
    reply: `On your plate (${scope}):\n${lines}`,
    tasks: shown, warnings: [],
  };
}

function completeTask(data, text) {
  const hits = memory.searchTasks(data, text, today(), 5)
    .filter((r) => r.task.status === 'open');
  if (!hits.length) {
    return {
      intent: 'complete-task',
      reply: 'I cannot find an open task matching that. Try "mark the camera task done".',
      warnings: [],
    };
  }
  const task = data.tasks.find((t) => t.id === hits[0].task.id);
  task.status = 'done';
  task.completedAt = today();
  journal(data, 'task-done', `Done: ${task.title}`);
  return {
    intent: 'complete-task',
    reply: `Done and journaled: ${task.title}. One less thing following you into the new year.`,
    task: memory.decorateTask(task, today()), warnings: [],
  };
}

// --- planning -----------------------------------------------------------------

function planDay(data, text) {
  const tomorrow = /tomorrow/.test(text.toLowerCase());
  const date = tomorrow ? addDays(today(), 1) : today();
  const open = memory.openTasks(data, today())
    .filter((t) => t.due <= date);
  const prefs = data.memories.filter((m) => m.category === 'preference');
  const slots = ['09:00', '11:00', '14:00', '16:00', '19:00'];
  const lines = [];
  lines.push(`Plan for ${tomorrow ? 'tomorrow' : 'today'} (${date}), built from your open tasks and what I remember:`);
  if (!open.length) {
    lines.push('• Nothing due. Protect the empty day — resolutions survive on rest too.');
  }
  open.slice(0, slots.length).forEach((t, i) => {
    lines.push(`• ${slots[i]} — ${t.title}${t.state === 'overdue' ? ' (overdue — first, before it grows teeth)' : ''}`);
  });
  if (open.length > slots.length) {
    lines.push(`• Plus ${open.length - slots.length} more open task(s) that can honestly wait.`);
  }
  const morning = prefs.find((m) => /morning/.test(m.text.toLowerCase()));
  if (morning) lines.push(`• Note from memory: ${morning.text}`);
  lines.push('Nothing here is booked or sent — it is a plan, waiting for your OK like everything else I do.');
  return { intent: 'plan', reply: lines.join('\n'), tasks: open, warnings: [] };
}

// --- drafting with approval gate ----------------------------------------------

function draftText(kind, person, contextMemories) {
  const name = person ? person.name : 'little one';
  const context = contextMemories.map((m) => m.text).join(' ');
  if (kind === 'birthday') {
    const dinosaur = /dinosaur/.test(context.toLowerCase());
    return `Happy birthday, ${name}! I hear this is a very serious dinosaur year${dinosaur ? ' — the building set is on its way, and I expect a full tour of whatever you build first' : ''}. Have the best day, eat too much cake, and save me a slice of the story when I see you.`;
  }
  if (kind === 'apology') {
    return `Hi ${name}, I owe you an apology and a straight answer: I am behind on what I promised you, and going quiet would only make it worse. I am fixing it now and I will confirm the moment it is done. Thank you for your patience — I mean that.`;
  }
  if (kind === 'delay') {
    return `Hi ${name}, honest update from me: I am going to miss the date I promised you. I would rather tell you now than disappear. I can finish it properly a few days later, not rushed — does that still work on your side?`;
  }
  if (kind === 'thank-you') {
    return `Hi ${name}, thank you — properly, not the rushed kind. What you did mattered, and I have not forgotten it. Coffee is on me next time, black, no sugar, the way it should be.`;
  }
  return `Hi ${name}, thinking of you and following up properly instead of letting it drift. ${context ? `I still remember: ${contextMemories[0].text} ` : ''}How are things on your side?`;
}

async function draftFor(data, text, { force = false } = {}) {
  const lower = text.toLowerCase();
  const kind = /birthday/.test(lower) ? 'birthday'
    : /apolog|sorry/.test(lower) ? 'apology'
    : /delay|miss|late|honest/.test(lower) ? 'delay'
    : /thank/.test(lower) ? 'thank-you'
    : 'message';
  const person = memory.findPerson(data, text);
  const warnings = [];

  if (person && person.doNotContact) {
    return {
      intent: 'draft-blocked',
      reply: `No draft. Your own rule stops me: ${person.rule} I remember boundaries as faithfully as birthdays.`,
      blockedByRule: person.rule,
      warnings: [`Draft blocked by your do-not-contact rule for ${person.name}.`],
    };
  }
  if (person && person.rule) warnings.push(`Your rule for ${person.name}: ${person.rule}`);

  // Dedupe: one approved draft to the same person about the same kind per day.
  const alreadyToday = data.drafts.some((d) =>
    d.status === 'approved' && d.personId === (person && person.id) &&
    d.kind === kind && d.createdDate === today());
  if (alreadyToday && !force && !/force|anyway|again/.test(lower)) {
    return {
      intent: 'draft-dedupe',
      reply: `You already approved a ${kind} draft to ${person.name} today. I will not draft a second one the same day unless you say "force it".`,
      dedupe: true,
      warnings: ['Dedupe: same person, same kind, already approved today.'],
    };
  }

  const contextMemories = person
    ? data.memories.filter((m) => m.personId === person.id)
    : memory.searchMemories(data, text, 2).map((r) => r.memory);

  let body = draftText(kind, person, contextMemories);
  const polished = await connectors.modelDraft(
    `Rewrite this ${kind} message in warm, natural English. Keep every fact exactly as-is, keep it short:\n${body}`
  );
  if (polished) body = polished;

  const draft = {
    id: 'draft-' + crypto.randomUUID().slice(0, 8),
    personId: person ? person.id : null,
    personName: person ? person.name : 'Someone',
    kind,
    text: body,
    status: 'pending',
    createdAt: new Date().toISOString(),
    createdDate: today(),
    warnings: [...warnings],
  };
  data.drafts.push(draft);
  return {
    intent: 'draft',
    reply: `Drafted a ${kind} message${person ? ` for ${person.name}` : ''}, using what I remember${contextMemories.length ? ` (${contextMemories.length} memor${contextMemories.length === 1 ? 'y' : 'ies'} in context)` : ''}. It has not been sent anywhere — approve, edit, or reject it.`,
    draft, warnings,
  };
}

// --- router -------------------------------------------------------------------

function onboard(data, text) {
  const m = text.match(/^(?:hi[, ]*)?(?:my name is|call me|i am|i'm)\s+([A-Z][a-z]+)/i);
  if (!m) return null;
  const name = m[1];
  data.ownerName = name;
  const entry = {
    id: 'm-' + crypto.randomUUID().slice(0, 8),
    category: 'fact', personId: null,
    text: `My human's name is ${name}.`,
    createdAt: today(),
  };
  data.memories.push(entry);
  journal(data, 'onboarding', `Met my human: ${name}. Fresh start, empty notebook, new year.`);
  return {
    intent: 'onboarding',
    reply: `Nice to meet you, ${name}. I am Muselet — brand new, living on your Sprite, and I know nothing about you yet except your name. Tell me what to remember ("Remember: ..."), give me a task ("Remind me to ... by tomorrow"), or ask me to plan your day. I never act without your OK.`,
    memory: entry, warnings: [],
  };
}

async function askInner(data, prompt, opts = {}) {
  const text = String(prompt || '').trim();
  const lower = text.toLowerCase();

  const onboarded = onboard(data, text);
  if (onboarded) return onboarded;

  if (/load demo/.test(lower)) {
    return {
      intent: 'load-demo',
      reply: 'Use the "Load demo data" button below — it fills me with clearly labeled fictional demo data so you can see how I work. "Start fresh" empties me again.',
      warnings: [],
    };
  }

  if (/^remember[:\s]/i.test(text)) return remember(data, text);
  if (/^forget\b/i.test(text)) return forget(data, text);

  if (/^(add a task|add task|task:|remind me)\b/i.test(text)) return addTask(data, text);
  if (/\b(mark|complete|finish|done)\b/.test(lower) && /\b(done|complete|finished)\b/.test(lower) &&
      !/draft|write/.test(lower)) {
    return completeTask(data, text);
  }
  if (/plan my|plan (today|tomorrow)|day plan/.test(lower)) return planDay(data, text);
  if (/what'?s on my plate|my tasks|list tasks|what'?s due|overdue|to-?do/.test(lower) &&
      !/draft|write/.test(lower)) {
    return listTasks(data, text);
  }
  if (/journal|archive|weekly|summary|how am i doing/.test(lower) && !/draft|write/.test(lower)) {
    const s = summary(data);
    const rows = data.journal.slice(-6).reverse().map((j) => `• ${j.date} — ${j.text}`).join('\n');
    return {
      intent: 'journal',
      reply: `Your journal: ${s.memories} memories kept, ${s.openTasks} open tasks (${s.overdue} overdue), ${s.doneTasks} done, ${s.draftsApproved} drafts approved. Archive it to GitHub with the button below and it lands in your repo through the Sprites connector.\n${rows}`,
      summary: s, warnings: [],
    };
  }
  if (/draft|write (a|an|me)|birthday message|delay note|apology/.test(lower)) {
    const pinecone = await connectors.pineconeRecall(text);
    const result = await draftFor(data, text, opts);
    result.connectorNote = pinecone.fallback ? 'Pinecone: local fallback' : 'Pinecone: gateway used';
    return result;
  }
  if (/remember|what do you know|recall|when is|what do i|who is|allergic|prefer/.test(lower)) {
    const pinecone = await connectors.pineconeRecall(text);
    const result = recall(data, text);
    result.connectorNote = pinecone.fallback ? 'Pinecone: local fallback' : 'Pinecone: gateway used';
    return result;
  }

  // Fall through: memory recall first, then general-knowledge chat via the
  // model connector. Without a model connector she says so honestly and
  // never fakes a knowledge answer locally.
  const result = recall(data, text);
  const contextMemories = memory.searchMemories(data, text, 3).map((r) => r.memory.text);
  const openTasks = memory.openTasks(data, today()).slice(0, 5)
    .map((t) => `${t.title} (due ${t.due}, ${t.state})`);
  const answer = await connectors.modelChat([
    { role: 'system', content: SYSTEM_PROMPT },
    {
      role: 'system',
      content: 'Current date and time (Asia/Jakarta): ' +
        new Date().toLocaleString('en-GB', { timeZone: 'Asia/Jakarta', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' }) +
        '\nContext from memory: ' + (contextMemories.length ? contextMemories.join(' | ') : '(none relevant)') +
        '\nOpen tasks: ' + (openTasks.length ? openTasks.join(' | ') : '(none)') +
        (data.ownerName ? `\nYour human's name is ${data.ownerName}.` : ''),
    },
    { role: 'user', content: text },
  ], opts);
  if (answer) {
    return {
      intent: 'chat',
      reply: answer,
      warnings: [],
      toolsUsed: ['model connector', ...(contextMemories.length ? ['memory search'] : []), ...(openTasks.length ? ['tasks context'] : [])],
    };
  }
  if (result.memories && result.memories.length) return result;
  return {
    intent: 'help',
    reply: data.ownerName
        ? `I am Muselet, your tiny personal agent on this Sprite, ${data.ownerName}. I can remember things ("Remember: ..."), track tasks ("Remind me to ... by tomorrow"), plan your day ("Plan my tomorrow"), and draft messages behind an approval gate. I never act without your OK. For general-knowledge questions I need a model connector connected (MODEL_GATEWAY_URL) — memory, tasks, planning, drafts, and journal all work locally either way.`
        : 'Hi, I am Muselet — a brand-new personal agent living on your Sprite. I do not know you yet: what is your name? Then tell me what to remember, give me a task, or ask me to plan your day. I never act without your OK. For general-knowledge questions I need a model connector connected (MODEL_GATEWAY_URL) — memory, tasks, planning, drafts, and journal all work locally either way.',
    warnings: [],
  };
}

const TOOLS_BY_INTENT = {
  onboarding: ['memory write', 'journal'],
  remember: ['memory write', 'journal'],
  recall: ['memory search'],
  forget: ['memory delete', 'journal'],
  'add-task': ['tasks', 'journal'],
  'list-tasks': ['tasks'],
  'complete-task': ['tasks', 'journal'],
  plan: ['tasks', 'memory search'],
  draft: ['memory search', 'draft + approval gate'],
  'draft-blocked': ['memory search', 'contact rules'],
  'draft-dedupe': ['draft + approval gate', 'dedupe'],
  journal: ['journal'],
  chat: ['model connector'],
  help: [],
  'load-demo': [],
};

async function ask(data, prompt, opts = {}) {
  const result = await askInner(data, prompt, opts);
  if (!result.toolsUsed) result.toolsUsed = TOOLS_BY_INTENT[result.intent] || [];
  return result;
}

function summary(data) {
  const open = memory.openTasks(data, today());
  return {
    memories: data.memories.length,
    openTasks: open.length,
    overdue: open.filter((t) => t.state === 'overdue').length,
    doneTasks: data.tasks.filter((t) => t.status === 'done').length,
    draftsApproved: data.drafts.filter((d) => d.status === 'approved').length,
    draftsPending: data.drafts.filter((d) => d.status === 'pending').length,
  };
}

// --- approval gate --------------------------------------------------------------

function findDraft(data, id) {
  return data.drafts.find((d) => d.id === id) || null;
}

function editDraft(data, id, newText) {
  const draft = findDraft(data, id);
  if (!draft) return { error: 'draft not found', status: 404 };
  if (draft.status !== 'pending') return { error: 'draft already ' + draft.status, status: 409 };
  if (!String(newText || '').trim()) return { error: 'text is empty', status: 400 };
  draft.text = String(newText).trim();
  draft.editedAt = new Date().toISOString();
  return { draft };
}

function rejectDraft(data, id) {
  const draft = findDraft(data, id);
  if (!draft) return { error: 'draft not found', status: 404 };
  if (draft.status !== 'pending') return { error: 'draft already ' + draft.status, status: 409 };
  draft.status = 'rejected';
  draft.decidedAt = new Date().toISOString();
  return { draft };
}

// The approval gate. Approving only logs to the journal — Muselet never
// sends the message herself. Dedupe is re-checked here.
function approveDraft(data, id, { force = false } = {}) {
  const draft = findDraft(data, id);
  if (!draft) return { error: 'draft not found', status: 404 };
  if (draft.status !== 'pending') return { error: 'draft already ' + draft.status, status: 409 };

  const alreadyToday = data.drafts.some((d) =>
    d.id !== draft.id && d.status === 'approved' &&
    d.personId === draft.personId && d.kind === draft.kind &&
    d.createdDate === today());
  if (alreadyToday && !force) {
    return {
      error: `A ${draft.kind} draft to ${draft.personName} was already approved today. Approve again with force if you really mean it.`,
      status: 409, dedupe: true, draft,
    };
  }

  draft.status = 'approved';
  draft.decidedAt = new Date().toISOString();
  const entry = journal(data, 'draft-approved',
    `Approved ${draft.kind} draft to ${draft.personName} (logged, not auto-sent): "${draft.text}"`,
    { draftId: draft.id, personName: draft.personName });
  return { draft, entry };
}

function journalMarkdown(data) {
  const s = summary(data);
  const t = today();
  const open = memory.openTasks(data, t);
  const done = data.tasks.filter((x) => x.status === 'done');
  return [
    `# Muselet journal — week of ${t}`,
    '',
    '_Muselet — a tiny personal agent that lives on your Fly Sprite. She remembers, plans, drafts, and never acts without your OK. Built for Fly.io Hack-mas (Dec 26 - Jan 1); this journal is archived to GitHub through a Sprites connector, so your keys never touch the Sprite._',
    '',
    `**Snapshot:** ${s.memories} memories · ${s.openTasks} open tasks (${s.overdue} overdue) · ${s.doneTasks} done · ${s.draftsApproved} drafts approved`,
    '',
    '## Open tasks',
    '',
    ...(open.length ? open.map((x) => `- [${x.state}] **${x.due}** — ${x.title}`) : ['- (none)']),
    '',
    '## Done',
    '',
    ...(done.length ? done.map((x) => `- **${x.completedAt || x.due}** — ${x.title}`) : ['- (none)']),
    '',
    '## What Muselet remembers',
    '',
    ...data.memories.map((m) => `- [${m.category}] ${m.text}`),
    '',
    '## Journal entries',
    '',
    ...data.journal.map((j) => `- **${j.date}** [${j.type}] ${j.text}`),
    '',
  ].join('\n');
}

module.exports = {
  ask, editDraft, rejectDraft, approveDraft, journalMarkdown,
  summary, today, parseWhen, draftText, SYSTEM_PROMPT,
};
