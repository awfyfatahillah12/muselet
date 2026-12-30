'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createStore } = require('../lib/store');
const memory = require('../lib/memory');
const agent = require('../lib/agent');

function freshStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'muselet-test-'));
  const store = createStore(dir);
  store.loadDemo(); // most tests run on the labeled fictional demo data
  return { store, data: store.load(), dir };
}

function emptyStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'muselet-test-'));
  const store = createStore(dir);
  return { store, data: store.load(), dir };
}

test('fresh start: empty memory, onboarding asks and learns your name', async () => {
  const { data } = emptyStore();
  assert.equal(data.demo, false);
  assert.equal(data.ownerName, null);
  assert.equal(data.memories.length, 0);
  assert.equal(data.tasks.length, 0);
  assert.equal(data.people.length, 0);

  const help = await agent.ask(data, 'hello there');
  assert.ok(help.reply.includes('what is your name'));

  const r = await agent.ask(data, 'My name is Alex');
  assert.equal(r.intent, 'onboarding');
  assert.equal(data.ownerName, 'Alex');
  assert.ok(r.reply.includes('Nice to meet you, Alex'));

  const remembered = await agent.ask(data, 'Remember: my nephew turns five in January and loves dinosaurs');
  assert.equal(remembered.intent, 'remember');
  const draft = await agent.ask(data, 'Draft a birthday message for my nephew');
  assert.ok(draft.draft.text.toLowerCase().includes('dinosaur'));
});

test('demo data is explicitly labeled fictional demo', () => {
  const { data } = freshStore();
  assert.equal(data.demo, true);
});

test('memory: remember stores a categorized memory linked to a person', async () => {
  const { data } = freshStore();
  const before = data.memories.length;
  const r = await agent.ask(data, 'Remember: my nephew turns five in January and loves dinosaurs');
  assert.equal(r.intent, 'remember');
  assert.equal(data.memories.length, before + 1);
  assert.equal(r.memory.personId, 'leo');
  assert.ok(['person', 'fact'].includes(r.memory.category));
});

test('memory: recall finds Sara allergy and flight preference', async () => {
  const { data } = freshStore();
  const sara = await agent.ask(data, 'What do you remember about Sara?');
  assert.equal(sara.intent, 'recall');
  assert.ok(sara.reply.includes('allergic to peanuts'));
  const flights = await agent.ask(data, 'What do I prefer for flights?');
  assert.ok(flights.reply.includes('morning flights'));
});

test('memory: forget deletes the matching memory and journals it', async () => {
  const { data } = freshStore();
  const before = data.memories.length;
  const journalBefore = data.journal.length;
  const r = await agent.ask(data, 'Forget about coffee');
  assert.equal(r.intent, 'forget');
  assert.equal(data.memories.length, before - 1);
  assert.ok(!data.memories.some((m) => m.id === 'm-coffee'));
  assert.equal(data.journal.length, journalBefore + 1);
});

test('tasks: add with due date, list plate, overdue flagged', async () => {
  const { data } = freshStore();
  const added = await agent.ask(data, 'Remind me to book the dentist by tomorrow');
  assert.equal(added.intent, 'add-task');
  assert.equal(added.task.due, agent.parseWhen('tomorrow'));

  const plate = await agent.ask(data, "What's on my plate tomorrow?");
  assert.equal(plate.intent, 'list-tasks');
  assert.ok(plate.reply.includes('dentist'));
  assert.ok(plate.reply.includes('overdue'), 'camera task should show overdue');
  const camera = plate.tasks.find((t) => t.id === 't-camera');
  assert.equal(camera.state, 'overdue');
});

test('tasks: complete marks done and journals it', async () => {
  const { data } = freshStore();
  const r = await agent.ask(data, 'Mark the camera task done');
  assert.equal(r.intent, 'complete-task');
  assert.equal(data.tasks.find((t) => t.id === 't-camera').status, 'done');
  assert.ok(data.journal.some((j) => j.type === 'task-done' && j.text.includes('camera')));
});

test('plan: tomorrow plan is built from open tasks, overdue first', async () => {
  const { data } = freshStore();
  const r = await agent.ask(data, 'Plan my tomorrow');
  assert.equal(r.intent, 'plan');
  assert.ok(r.reply.includes('Plan for tomorrow'));
  assert.ok(r.reply.includes('camera'), 'overdue camera task should be in the plan');
  assert.ok(r.reply.includes('morning flights') || r.reply.includes('Note from memory'));
  assert.ok(r.reply.includes('waiting for your OK'));
});

test('draft: birthday draft uses nephew memory, sits behind approval gate', async () => {
  const { data } = freshStore();
  const journalBefore = data.journal.length;
  const r = await agent.ask(data, 'Draft a birthday message for my nephew');
  assert.equal(r.intent, 'draft');
  assert.ok(r.draft);
  assert.equal(r.draft.personName, 'Leo');
  assert.ok(r.draft.text.toLowerCase().includes('dinosaur'));
  assert.equal(data.journal.length, journalBefore, 'no journal entry before approve');

  const approved = agent.approveDraft(data, r.draft.id);
  assert.ok(approved.entry);
  assert.equal(data.journal.length, journalBefore + 1);
});

test('draft: do-not-contact rule blocks Uncle Ray with explanation', async () => {
  const { data } = freshStore();
  const r = await agent.ask(data, 'Draft a message to Uncle Ray');
  assert.equal(r.intent, 'draft-blocked');
  assert.equal(r.draft, undefined);
  assert.ok(r.reply.includes('Do not contact Uncle Ray'));
  assert.ok(r.warnings.some((w) => w.includes('do-not-contact')));
});

test('draft: delay note to Sara carries her rule context, edit works', async () => {
  const { data } = freshStore();
  const r = await agent.ask(data, 'Draft an honest delay note to Sara');
  assert.ok(r.draft);
  assert.equal(r.draft.kind, 'delay');
  const edited = agent.editDraft(data, r.draft.id, 'Hi Sara, edited honest note.');
  assert.equal(edited.draft.text, 'Hi Sara, edited honest note.');
  const rejected = agent.rejectDraft(data, r.draft.id);
  assert.equal(rejected.draft.status, 'rejected');
  assert.equal(agent.approveDraft(data, r.draft.id).status, 409);
});

test('dedupe: second same-kind draft to same person same day is refused', async () => {
  const { data } = freshStore();
  const first = await agent.ask(data, 'Draft a birthday message for my nephew');
  assert.ok(agent.approveDraft(data, first.draft.id).entry);

  const second = await agent.ask(data, 'Draft a birthday message for my nephew');
  assert.equal(second.intent, 'draft-dedupe');
  assert.equal(second.dedupe, true);

  const forced = await agent.ask(data, 'Draft a birthday message for my nephew, force it anyway');
  assert.ok(forced.draft);
  const refused = agent.approveDraft(data, forced.draft.id);
  assert.equal(refused.status, 409);
  assert.equal(refused.dedupe, true);
  assert.ok(agent.approveDraft(data, forced.draft.id, { force: true }).entry);
});

test('persistence: memories, tasks and journal survive reload', async () => {
  const { store, data, dir } = freshStore();
  await agent.ask(data, 'Remember: I prefer window seats on trains');
  await agent.ask(data, 'Mark the camera task done');
  store.save();

  const reopened = createStore(dir).load();
  assert.ok(reopened.memories.some((m) => m.text.includes('window seats')));
  assert.equal(reopened.tasks.find((t) => t.id === 't-camera').status, 'done');
  assert.ok(fs.existsSync(path.join(dir, 'store.json')));
});

test('journal markdown: Hack-mas framing, memories, tasks, honest counts', () => {
  const { data } = freshStore();
  const md = agent.journalMarkdown(data);
  assert.ok(md.includes('Muselet journal'));
  assert.ok(md.includes('Hack-mas'));
  assert.ok(md.includes('Sprites connector'));
  assert.ok(md.includes('allergic to peanuts'));
  assert.ok(md.includes('overdue'));
});

test('help: unknown prompt explains capabilities honestly', async () => {
  const { data } = freshStore();
  const r = await agent.ask(data, 'flibberty gibbet quantum banana');
  assert.equal(r.intent, 'help');
  assert.ok(r.reply.includes('never act without your OK') || r.reply.includes('what is your name'));
});

test('chat: general question without model connector is honest, never faked', async () => {
  const { data } = freshStore();
  const saved = process.env.MODEL_GATEWAY_URL;
  delete process.env.MODEL_GATEWAY_URL;
  try {
    const r = await agent.ask(data, 'Why is the sky blue?');
    assert.equal(r.intent, 'help');
    assert.ok(r.reply.includes('model connector'));
    assert.ok(!r.reply.toLowerCase().includes('rayleigh'));
  } finally {
    if (saved) process.env.MODEL_GATEWAY_URL = saved;
  }
});

test('chat: general question goes to model connector with memory context', async () => {
  const { data } = freshStore();
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    return {
      ok: true, status: 200,
      text: async () => JSON.stringify({
        choices: [{ message: { content: 'Because air scatters blue light most. Also, Sara cannot have peanuts.' } }],
      }),
    };
  };
  const r = await agent.ask(data, 'Why is the sky blue, and what snack is safe for Sara?', {
    env: { MODEL_GATEWAY_URL: 'http://sprite.internal/v1/gateway/model', MODEL_NAME: 'demo-model' },
    fetchImpl,
  });
  assert.equal(r.intent, 'chat');
  assert.ok(r.reply.includes('scatters blue light'));
  assert.ok(r.toolsUsed.includes('model connector'));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'http://sprite.internal/v1/gateway/model/chat/completions');
  assert.equal(calls[0].body.model, 'demo-model');
  assert.ok(calls[0].body.messages[0].content.includes('Muselet'));
  assert.ok(calls[0].body.messages[1].content.includes('allergic to peanuts'));
});

test('toolsUsed notes ride along with local intents', async () => {
  const { data } = freshStore();
  const r = await agent.ask(data, "What's on my plate tomorrow?");
  assert.deepEqual(r.toolsUsed, ['tasks']);
  const d = await agent.ask(data, 'Draft a message to Uncle Ray');
  assert.ok(d.toolsUsed.includes('contact rules'));
});
