'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const connectors = require('../lib/connectors');

const GEMINI_GATEWAY = 'http://sprite.internal/v1/gateway/gemini/conn123';

function stubFetch(responseBody, calls) {
  return async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    return {
      ok: true, status: 200,
      text: async () => JSON.stringify(responseBody),
    };
  };
}

test('gemini: native generateContent shaping, default model, multi-part parse', async () => {
  const calls = [];
  const fetchImpl = stubFetch({
    candidates: [{ content: { parts: [{ text: 'Blue light ' }, { text: 'scatters most.' }] } }],
  }, calls);
  const text = await connectors.modelChat([
    { role: 'system', content: 'You are Muselet.' },
    { role: 'user', content: 'Why is the sky blue?' },
    { role: 'assistant', content: 'Short answer: air.' },
    { role: 'user', content: 'Longer?' },
  ], { env: { MODEL_GATEWAY_URL: GEMINI_GATEWAY }, fetchImpl });
  assert.equal(text, 'Blue light scatters most.');
  assert.equal(calls.length, 1);
  assert.equal(
    calls[0].url,
    GEMINI_GATEWAY + '/v1beta/models/gemini-flash-latest:generateContent');
  assert.deepEqual(calls[0].body, {
    systemInstruction: { parts: [{ text: 'You are Muselet.' }] },
    contents: [
      { role: 'user', parts: [{ text: 'Why is the sky blue?' }] },
      { role: 'model', parts: [{ text: 'Short answer: air.' }] },
      { role: 'user', parts: [{ text: 'Longer?' }] },
    ],
    generationConfig: { temperature: 0.7 },
  });
  assert.equal(calls[0].init.headers.authorization, undefined);
});

test('gemini: MODEL_NAME overrides the model in the URL', async () => {
  const calls = [];
  const fetchImpl = stubFetch(
    { candidates: [{ content: { parts: [{ text: 'ok' }] } }] }, calls);
  await connectors.modelChat([{ role: 'user', content: 'hi' }], {
    env: { MODEL_GATEWAY_URL: GEMINI_GATEWAY, MODEL_NAME: 'gemini-2.5-pro' },
    fetchImpl,
  });
  assert.equal(
    calls[0].url,
    GEMINI_GATEWAY + '/v1beta/models/gemini-2.5-pro:generateContent');
  // No system message -> no systemInstruction key.
  assert.equal(calls[0].body.systemInstruction, undefined);
});

test('gemini: empty/blocked candidate returns null, never faked', async () => {
  const fetchImpl = stubFetch({ candidates: [] }, []);
  const text = await connectors.modelChat(
    [{ role: 'user', content: 'hi' }],
    { env: { MODEL_GATEWAY_URL: GEMINI_GATEWAY }, fetchImpl });
  assert.equal(text, null);
});

test('style detection: gemini gateway, openai gateway, overrides win', () => {
  assert.equal(
    connectors.modelApiStyle({ MODEL_GATEWAY_URL: GEMINI_GATEWAY }), 'gemini');
  assert.equal(
    connectors.modelApiStyle(
      { MODEL_GATEWAY_URL: 'http://sprite.internal/v1/gateway/openai/conn9' }),
    'openai');
  assert.equal(
    connectors.modelApiStyle({
      MODEL_GATEWAY_URL: GEMINI_GATEWAY, MODEL_API_STYLE: 'openai',
    }), 'openai');
  assert.equal(
    connectors.modelApiStyle({
      MODEL_GATEWAY_URL: 'http://sprite.internal/v1/gateway/model',
      MODEL_API_STYLE: 'Gemini',
    }), 'gemini');
  // Garbage override falls back to detection.
  assert.equal(
    connectors.modelApiStyle({
      MODEL_GATEWAY_URL: GEMINI_GATEWAY, MODEL_API_STYLE: 'banana',
    }), 'gemini');
});

test('openai style still posts chat/completions when forced on gemini URL', async () => {
  const calls = [];
  const fetchImpl = stubFetch(
    { choices: [{ message: { content: 'hello' } }] }, calls);
  const text = await connectors.modelChat(
    [{ role: 'user', content: 'hi' }],
    {
      env: {
        MODEL_GATEWAY_URL: GEMINI_GATEWAY,
        MODEL_API_STYLE: 'openai',
        MODEL_NAME: 'demo-model',
      },
      fetchImpl,
    });
  assert.equal(text, 'hello');
  assert.equal(calls[0].url, GEMINI_GATEWAY + '/chat/completions');
  assert.equal(calls[0].body.model, 'demo-model');
});

test('model defaults: gemini-flash-latest, 30s timeout, panel shows model', () => {
  assert.equal(
    connectors.modelName({ MODEL_GATEWAY_URL: GEMINI_GATEWAY }),
    'gemini-flash-latest');
  assert.equal(connectors.MODEL_TIMEOUT_MS, 30000);
  const entry = connectors.status({ MODEL_GATEWAY_URL: GEMINI_GATEWAY })
    .find((c) => c.id === 'model');
  assert.equal(entry.label, 'Gemini (gemini-flash-latest)');
  assert.equal(entry.model, 'gemini-flash-latest');
  assert.equal(entry.apiStyle, 'gemini');
  assert.equal(entry.configured, true);
});
