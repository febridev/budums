# OpenGo Migration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the bot's Google AI (Gemini) calls with the OpenCode Go OpenAI-compatible API, model `hy4-flash-free`, keeping `/bank` PDF support by converting PDFs to images.

**Architecture:** A new `ai.js` owns every model call (one `fetch` to OpenCode Go chat completions, JSON parsing). `receipt.js` and `bank.js` drop `@google/genai` and their duplicated client boilerplate and call `ai.js` with their existing prompts; all validation/parsing/Sheets/Discord logic is untouched. `bank.js` converts PDF buffers to PNG pages via `pdf-to-img` before sending, so every request is image-based.

**Tech Stack:** Node 22 ESM, `node:test` + `assert/strict`, plain `fetch`, `pdf-to-img` (new), removal of `@google/genai`.

**Spec:** `docs/superpowers/specs/2026-11-30-opengo-migration-design.md`

## Global Constraints

- Endpoint: `https://opencode.ai/inference/go/openai/v1/chat/completions` (verbatim).
- Default model: `hy4-flash-free`; env vars: `OPENCODE_API_KEY`, `OPENCODE_MODEL`.
- Headers: `Authorization: Bearer <key>`, `User-Agent: budums/1.0`, `x-opencode-session: <per-process UUID>`.
- Prompts (`RECEIPT_PROMPT`, `buildBankPrompt`) and all post-parse validation/row-building code stay byte-identical.
- No new dependencies besides `pdf-to-img`; no system/Dockerfile changes.
- Existing test scenarios must keep passing (mock seam changes shape, assertions don't).
- PDF page cap: 10, with a clear error naming the page count.

## Review Focus

- Model returns fenced ```json output → still parses (ai.js fence stripping).
- OpenGo HTTP failure (401/403 rate-limit) → readable error message reaches the Discord reply (`❌ Could not read …: <msg>`), no crash.
- Corrupt/encrypted PDF → readable error, not an unhandled pdf.js stack trace.
- Unsupported `/bank` file type (e.g. docx) → clear "attach a PDF or image" error.
- PDF over 10 pages → named page-count error instead of sending 50 images.

---

### Task 1: Branch setup + `ai.js` module

**Files:**
- Create: `ai.js`, `ai.test.js`
- Commit pending work: `.env.example` (conflict-marker fix), design doc, this plan.

**Interfaces:**
- Produces (used by Tasks 2–3):

```js
// ai.js
export async function extractJson({ prompt, images, model, apiKey, callModel })
// images: Array<{ buffer: Buffer, mimeType: string }>; callModel is the test seam.
// Returns the parsed JSON value (array or object). Throws Error with a readable
// message on API failure, empty response, or unparseable output.

export async function callOpenGo({ prompt, images, model, apiKey }) // returns response text
```

- [ ] **Step 1: Create branch and commit pending docs**

```bash
git checkout -b feat/opengo
git add .env.example docs/superpowers/specs/2026-11-30-opengo-migration-design.md docs/superpowers/plans/2026-11-30-opengo-migration.md
git commit -m "docs: opengo migration design and plan"
```

- [ ] **Step 2: Write failing `ai.test.js`**

Tests (mock seam = `callModel`, an async `({ prompt, images, model, apiKey }) => text`):
1. `extractJson` returns parsed object from `callModel` text; asserts it forwarded `prompt`, `images`, `model`.
2. Fenced output — `callModel` returns ```` ```json\n[{"a":1}]\n``` ```` → parses to `[{a:1}]`.
3. Unparseable text → rejects `/Failed to parse model output/`.
4. `callModel` throwing `Error('x')` → rejects with `/x/` (error passthrough).
5. `callOpenGo`: stub `globalThis.fetch` returning `{ ok: true, json: async () => ({ choices: [{ message: { content: 'ok-text' } }] }) }` → returns `'ok-text'`; asserts URL `https://opencode.ai/inference/go/openai/v1/chat/completions`, `Authorization: Bearer test-key`, `User-Agent: budums/1.0`, truthy `x-opencode-session`, body has `model`, one `{type:'text'}` part and one `{type:'image_url'}` part whose `image_url.url` starts `data:image/png;base64,`.
6. `callOpenGo` with `{ ok: false, status: 403, json: async () => ({ error: { message: 'OpenCode Go subscription required.' } }) }` → rejects `/OpenCode Go subscription required/`; with no error body → rejects `/OpenGo API error: 403/`.
7. Empty `choices` → rejects `/Empty response received/`.

- [ ] **Step 3: Run `node --test ai.test.js` — expect failures (module missing)**

- [ ] **Step 4: Implement `ai.js`**

`callOpenGo`: read `apiKey` from arg or `process.env.OPENCODE_API_KEY` (throw `OPENCODE_API_KEY is not configured in .env` if absent), `model` from arg. POST body: `messages: [{ role: 'user', content: [ { type: 'text', text: prompt }, ...images.map(({buffer, mimeType}) => ({ type: 'image_url', image_url: { url: `data:${mimeType};base64,${buffer.toString('base64')}` } })) ] }]`. Non-OK: try `body.error.message`, else `` `OpenGo API error: ${status} ${statusText}` ``. Text = `choices[0].message.content`; missing/empty → `Empty response received from model.`
`extractJson`: `text = await (callModel || callOpenGo)({ prompt, images, model, apiKey })`; strip one leading ```` ```json ````/```` ``` ```` fence and trailing fence if present; `JSON.parse`, wrap failures as `Failed to parse model output: ${err.message}. Output was: ${text}`.

- [ ] **Step 5: Run `node --test ai.test.js` — expect PASS; commit `feat: add OpenCode Go ai client`**

### Task 2: Migrate `receipt.js`

**Files:**
- Modify: `receipt.js` (imports, `getAiClient` block, `extractReceiptFromBuffer`), `receipt.test.js` (mock seam only)

**Interfaces:**
- Consumes: `extractJson({ prompt, images, model, apiKey, callModel })` from Task 1.
- Produces: `extractReceiptFromBuffer(buffer, mimeType, options)` — signature unchanged; `options.callModel` replaces `options.aiClient` (tests only).

- [ ] **Step 1: Update `receipt.test.js`**

Replace `createMockAiClient` with:

```js
const createMockCallModel = (responseJson) => async () =>
  typeof responseJson === 'string' ? responseJson : JSON.stringify(responseJson);
```

Swap every `{ aiClient: mockClient }` → `{ callModel: createMockCallModel(...) }`. Assertions unchanged. Add one test: `callModel` receives `images: [{ buffer, mimeType: 'image/jpeg' }]` and `prompt` containing `Analyze this receipt image`.

- [ ] **Step 2: Run `node --test receipt.test.js` — expect FAIL** (old code ignores `callModel`, tries to build a Gemini client, and errors with `GEMINI_API_KEY is not configured`)

- [ ] **Step 3: Migrate `receipt.js`**

Delete `GoogleGenAI` import and `getAiClient`. In `extractReceiptFromBuffer`: `const data = await extractJson({ prompt: RECEIPT_PROMPT, images: [{ buffer, mimeType }], model: options.model, apiKey: options.apiKey, callModel: options.callModel })`. Keep everything from `if (!Array.isArray(data))` down byte-identical. `model` default: `process.env.OPENCODE_MODEL || 'hy4-flash-free'`.

- [ ] **Step 4: Run `node --test receipt.test.js` — PASS; commit `feat: route receipt extraction through OpenCode Go`**

### Task 3: Migrate `bank.js` + PDF→image conversion

**Files:**
- Modify: `bank.js`, `bank.test.js`
- Create: `fixtures/one-page.pdf` (minimal valid 1-page PDF)

**Interfaces:**
- Consumes: `extractJson` from Task 1.
- Produces: `toImages(buffer, mimeType)` — exported; returns `Array<{buffer, mimeType}>`.

- [ ] **Step 1: Write failing tests in `bank.test.js`**

New seam mock (same shape as Task 2). New tests:
1. `toImages` passes non-PDF through: `toImages(buf, 'image/png')` → `[{ buffer: buf, mimeType: 'image/png' }]`.
2. `toImages` rejects unsupported mime: `toImages(buf, 'application/vnd…docx')` → `/attach a PDF or image/`.
3. `toImages(fixtures/one-page.pdf, 'application/pdf')` → 1 image, `mimeType === 'image/png'`, buffer non-empty.
4. Corrupt PDF: `toImages(Buffer.from('not a pdf'), 'application/pdf')` → rejects `/Could not read PDF/` (pdf.js failure rethrown readable, not a raw stack).
5. `extractBankStatementFromBuffer` with `mimeType: 'application/pdf'` and mocked `callModel` still parses the mocked JSON (existing scenarios keep passing, now via `callModel`).

- [ ] **Step 2: Run `node --test bank.test.js` — expect FAIL (`toImages` not exported)**

- [ ] **Step 3: Implement in `bank.js`**

```js
import { pdf } from 'pdf-to-img';
import { extractJson } from './ai.js';

export async function toImages(buffer, mimeType) {
  if (mimeType === 'application/pdf') {
    const doc = await pdf(`data:application/pdf;base64,${buffer.toString('base64')}`, { scale: 2 });
    try {
      // shortcut: over 10 pages means a statement the user should split; raise rather than send dozens of images
      if (doc.length > 10) throw new Error(`PDF has ${doc.length} pages, max is 10.`);
      const pages = [];
      for await (const image of doc) pages.push({ buffer: image, mimeType: 'image/png' });
      return pages;
    } finally { await doc.destroy(); }
  }
  if (/^image\//.test(mimeType)) return [{ buffer, mimeType }];
  throw new Error(`Unsupported file type ${mimeType || '(unknown)'}. Please attach a PDF or image.`);
}
```

In `extractBankStatementFromBuffer`: `const images = await toImages(buffer, mimeType)` (wrap pdf.js failures: catch and rethrow `Could not read PDF: ${err.message}`), then `extractJson({ prompt: buildBankPrompt(bank), images, model, apiKey, callModel })`; keep everything from `if (!Array.isArray(data))` byte-identical; model default `process.env.OPENCODE_MODEL || 'hy4-flash-free'`. Delete `GoogleGenAI` import and `getAiClient`. Swap `aiClient` → `callModel` in `handleBankCommand` pass-through.

- [ ] **Step 4: Create `fixtures/one-page.pdf`** — minimal valid PDF (Catalog/Pages/Page/Contents/Font, 612×792, text `BT /F1 24 Tf 100 700 Td (Hello) Tj ET`, trailer with `/Root 1 0 R`). If pdf.js rejects the hand-written xref-less file, set `/Length` to the exact stream byte count. Test asserts conversion works.

- [ ] **Step 5: Run `node --test bank.test.js` — PASS; commit `feat: route bank extraction through OpenCode Go with pdf conversion`**

### Task 4: Env, docs, dependency swap, full verification

**Files:**
- Modify: `.env.example`, `README.md`, `package.json` + `package-lock.json` (via npm)

- [ ] **Step 1: Update `.env.example`**

Replace the `GEMINI_API_KEY=` / `GEMINI_MODEL=gemini-3.5-flash` lines with `OPENCODE_API_KEY=` / `OPENCODE_MODEL=hy4-flash-free`.

- [ ] **Step 2: Update `README.md`**

- Section `## 2. Gemini API (Free Tier)` → `## 2. OpenCode Go (AI)`: sign in at <https://opencode.ai/console>, subscribe to Go (or use free models), copy your API key into `OPENCODE_API_KEY`. Mention default model `hy4-flash-free` and `OPENCODE_MODEL`.
- Line 12 (`the bot uses Gemini to extract items`) → "the bot uses the OpenCode Go API (`hy4-flash-free`)…".
- Line 59 area (bank section) if it names Gemini → OpenCode Go.
- Line 96: `fill in DISCORD_TOKEN, GEMINI_API_KEY` → `OPENCODE_API_KEY`.
- Grep `README.md` for remaining `Gemini`/`GEMINI`/`Google AI` mentions and update all.

- [ ] **Step 3: Swap dependencies**

```bash
npm uninstall @google/genai && npm install pdf-to-img
```

- [ ] **Step 4: Verify**

```bash
npm test
```

Expected: all suites pass, including `deploy.test.js` Node-floor check (pdf-to-img is Node 22.13+; floors compare majors, so node 22 images stay valid). Also `grep -rn "GEMINI\|@google/genai" --include="*.js" --include="*.md" --include="*.example" .` (excluding `node_modules`, `docs/superpowers/`) returns nothing.

- [ ] **Step 5: Commit `feat: switch bot from google ai to opencode go`**
