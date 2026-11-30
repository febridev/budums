import { randomUUID } from 'node:crypto';

const BASE_URL = 'https://opencode.ai/inference/go/openai/v1';
// One id per process, as OpenCode Go's client guidance asks, so routing stays stable.
const SESSION_ID = randomUUID();

export async function callOpenGo({ prompt, images = [], model, apiKey }) {
  const key = apiKey || process.env.OPENCODE_API_KEY;
  if (!key) throw new Error('OPENCODE_API_KEY is not configured in .env');

  const content = [
    { type: 'text', text: prompt },
    ...images.map(({ buffer, mimeType }) => ({
      type: 'image_url',
      image_url: { url: `data:${mimeType};base64,${buffer.toString('base64')}` },
    })),
  ];

  const res = await fetch(`${BASE_URL}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      'User-Agent': 'budums/1.0',
      'x-opencode-session': SESSION_ID,
    },
    body: JSON.stringify({ model, messages: [{ role: 'user', content }] }),
  });

  if (!res.ok) {
    let message = '';
    try {
      message = (await res.json())?.error?.message || '';
    } catch {
      // no JSON body; fall back to the status line below
    }
    throw new Error(message || `OpenGo API error: ${res.status} ${res.statusText}`);
  }

  const data = await res.json();
  const text = data.choices?.[0]?.message?.content?.trim();
  if (!text) throw new Error('Empty response received from model.');
  return text;
}

export async function extractJson({ prompt, images, model, apiKey, callModel }) {
  const text = await (callModel || callOpenGo)({ prompt, images, model, apiKey });
  // Models sometimes wrap JSON in a ``` fence despite the prompt.
  const stripped = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try {
    return JSON.parse(stripped);
  } catch (err) {
    throw new Error(`Failed to parse model output: ${err.message}. Output was: ${text}`);
  }
}
