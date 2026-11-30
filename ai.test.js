import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractJson, callOpenGo } from './ai.js';

test('extractJson parses callModel text and forwards prompt, images, model', async () => {
  let seen;
  const callModel = async (args) => {
    seen = args;
    return JSON.stringify({ a: 1 });
  };
  const data = await extractJson({
    prompt: 'PROMPT',
    images: [{ buffer: Buffer.from('b'), mimeType: 'image/png' }],
    model: 'hy4-flash-free',
    apiKey: 'k',
    callModel,
  });
  assert.deepEqual(data, { a: 1 });
  assert.equal(seen.prompt, 'PROMPT');
  assert.equal(seen.model, 'hy4-flash-free');
  assert.equal(seen.images[0].mimeType, 'image/png');
});

test('extractJson strips json fences around model output', async () => {
  const callModel = async () => '```json\n[{"a":1}]\n```';
  const data = await extractJson({ prompt: 'p', images: [], model: 'm', callModel });
  assert.deepEqual(data, [{ a: 1 }]);
});

test('extractJson throws a readable error on unparseable output', async () => {
  const callModel = async () => 'not json at all';
  await assert.rejects(
    () => extractJson({ prompt: 'p', images: [], model: 'm', callModel }),
    /Failed to parse model output/,
  );
});

test('extractJson passes callModel errors through', async () => {
  const callModel = async () => { throw new Error('boom'); };
  await assert.rejects(
    () => extractJson({ prompt: 'p', images: [], model: 'm', callModel }),
    /boom/,
  );
});

test('callOpenGo posts to the OpenCode Go chat completions endpoint', async () => {
  const original = globalThis.fetch;
  let captured;
  globalThis.fetch = async (url, init) => {
    captured = { url, headers: init.headers, body: JSON.parse(init.body) };
    return { ok: true, json: async () => ({ choices: [{ message: { content: 'ok-text' } }] }) };
  };
  try {
    const text = await callOpenGo({
      prompt: 'PROMPT',
      images: [{ buffer: Buffer.from('b'), mimeType: 'image/png' }],
      model: 'hy4-flash-free',
      apiKey: 'test-key',
    });
    assert.equal(text, 'ok-text');
    assert.equal(captured.url, 'https://opencode.ai/inference/go/openai/v1/chat/completions');
    assert.equal(captured.headers.Authorization, 'Bearer test-key');
    assert.equal(captured.headers['User-Agent'], 'budums/1.0');
    assert.ok(captured.headers['x-opencode-session']);
    assert.equal(captured.body.model, 'hy4-flash-free');
    const [textPart, imagePart] = captured.body.messages[0].content;
    assert.equal(textPart.type, 'text');
    assert.equal(imagePart.type, 'image_url');
    assert.match(imagePart.image_url.url, /^data:image\/png;base64,/);
  } finally {
    globalThis.fetch = original;
  }
});

test('callOpenGo surfaces API error messages', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: false,
    status: 403,
    statusText: 'Forbidden',
    json: async () => ({ error: { message: 'OpenCode Go subscription required.' } }),
  });
  try {
    await assert.rejects(
      () => callOpenGo({ prompt: 'p', images: [], model: 'm', apiKey: 'k' }),
      /OpenCode Go subscription required/,
    );
  } finally {
    globalThis.fetch = original;
  }
});

test('callOpenGo reports HTTP failures without an error body', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: false,
    status: 403,
    statusText: 'Forbidden',
    json: async () => ({}),
  });
  try {
    await assert.rejects(
      () => callOpenGo({ prompt: 'p', images: [], model: 'm', apiKey: 'k' }),
      /OpenGo API error: 403/,
    );
  } finally {
    globalThis.fetch = original;
  }
});

test('callOpenGo rejects empty model responses', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ choices: [] }) });
  try {
    await assert.rejects(
      () => callOpenGo({ prompt: 'p', images: [], model: 'm', apiKey: 'k' }),
      /Empty response received/,
    );
  } finally {
    globalThis.fetch = original;
  }
});

test('callOpenGo requires an API key', async () => {
  const original = process.env.OPENCODE_API_KEY;
  delete process.env.OPENCODE_API_KEY;
  try {
    await assert.rejects(
      () => callOpenGo({ prompt: 'p', images: [], model: 'm' }),
      /OPENCODE_API_KEY is not configured/,
    );
  } finally {
    if (original !== undefined) process.env.OPENCODE_API_KEY = original;
  }
});
