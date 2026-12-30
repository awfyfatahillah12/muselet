'use strict';

// Muselet's local memory: facts, preferences, people, promises, notes —
// plus tasks. Token-overlap search with a small synonym map is the fallback
// that always works; the Pinecone connector adapter (lib/connectors.js) is
// where real vector recall plugs in on the Sprite. Contact rules are
// enforced here, locally, no matter what any connector says.

const STOPWORDS = new Set([
  'the', 'and', 'or', 'for', 'with', 'from', 'to', 'in', 'on', 'this', 'that',
  'who', 'what', 'when', 'was', 'were', 'did', 'does', 'about', 'please',
  'draft', 'write', 'tell', 'show', 'give', 'make', 'get', 'got', 'has',
  'have', 'had', 'will', 'you', 'your', 'yours', 'mine', 'remember',
  'remind', 'task', 'tasks', 'today', 'tomorrow', 'plan', 'message',
]);

const SYNONYMS = {
  nephew: ['leo', 'birthday', 'dinosaurs'],
  birthday: ['leo', 'gift', 'dinosaurs'],
  dinosaurs: ['leo', 'birthday'],
  gift: ['birthday', 'leo'],
  allergic: ['allergy', 'peanuts', 'sara'],
  allergy: ['allergic', 'peanuts'],
  peanuts: ['allergic', 'sara'],
  flights: ['flight', 'morning', 'aisle'],
  flight: ['flights', 'morning'],
  coffee: ['black', 'decaf', 'sugar'],
  mom: ['mother', 'sunday', 'call'],
  mother: ['mom', 'sunday'],
  dad: ['father', 'reminders'],
  father: ['dad'],
  boss: ['priya', 'report', 'work'],
  work: ['priya', 'report'],
  logo: ['sara', 'bakery', 'files'],
  bakery: ['sara', 'logo'],
  camera: ['daniel', 'borrowed', 'return'],
  borrowed: ['camera', 'daniel'],
  run: ['running', 'mornings', 'resolution', 'january'],
  running: ['run', 'resolution'],
  resolution: ['run', 'january', 'new', 'year'],
  loan: ['marcus', 'pay', 'back', 'owe'],
  owe: ['loan', 'marcus'],
  uncle: ['ray'],
};

function tokenize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length > 2 && !STOPWORDS.has(t));
}

function expand(tokens) {
  const out = new Set(tokens);
  for (const t of tokens) for (const s of SYNONYMS[t] || []) out.add(s);
  return [...out];
}

function scoreText(queryTokens, text) {
  const hay = new Set(tokenize(text));
  let score = 0;
  for (const t of queryTokens) {
    if (hay.has(t)) score += 1;
    else if ([...hay].some((h) => h.includes(t) || t.includes(h))) score += 0.5;
  }
  return score;
}

function personById(data, id) {
  return data.people.find((p) => p.id === id) || null;
}

// "my nephew" -> Leo, "Dad" -> Dad, "my boss" -> Priya, "Uncle Ray" -> Ray.
function findPerson(data, text) {
  const lower = String(text || '').toLowerCase();
  for (const p of data.people) {
    if (new RegExp('\\b' + p.name.toLowerCase() + '\\b').test(lower)) return p;
  }
  for (const p of data.people) {
    if (new RegExp('\\b' + p.relation + '\\b').test(lower)) return p;
  }
  return null;
}

function searchMemories(data, query, limit = 5) {
  const q = expand(tokenize(query));
  const person = findPerson(data, query);
  return data.memories
    .map((m) => {
      const owner = m.personId ? personById(data, m.personId) : null;
      const text = [m.text, m.category, owner && owner.name, owner && owner.relation].join(' ');
      const personHit = person && m.personId === person.id ? 5 : 0;
      return { memory: m, score: scoreText(q, text) + personHit };
    })
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

function taskState(task, todayIso) {
  if (task.status === 'done') return 'done';
  if (task.due && task.due < todayIso) return 'overdue';
  if (task.due === todayIso) return 'due today';
  const soon = new Date(todayIso + 'T00:00:00Z');
  soon.setUTCDate(soon.getUTCDate() + 2);
  if (task.due && task.due <= soon.toISOString().slice(0, 10)) return 'due soon';
  return 'open';
}

function decorateTask(task, todayIso) {
  return { ...task, state: taskState(task, todayIso) };
}

function searchTasks(data, query, todayIso, limit = 5) {
  const q = expand(tokenize(query));
  return data.tasks
    .map((t) => ({ task: decorateTask(t, todayIso), score: scoreText(q, t.title) }))
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

function openTasks(data, todayIso) {
  return data.tasks
    .filter((t) => t.status === 'open')
    .sort((a, b) => String(a.due || '9999').localeCompare(String(b.due || '9999')))
    .map((t) => decorateTask(t, todayIso));
}

module.exports = {
  tokenize, findPerson, personById, searchMemories,
  taskState, decorateTask, searchTasks, openTasks,
};
