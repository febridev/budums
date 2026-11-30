# OpenGo Migration Design

## Intent and why

The bot's AI features (`/receipt`, `/receipt-daily`, `/bank`) currently call Google AI
(Gemini) via `@google/genai` and require a Google-specific `GEMINI_API_KEY`. The user
has an **OpenCode Go** key instead, and wants all AI calls switched to it, using the
free `hy4-flash-free` model. `/bank` must keep accepting both PDF and image files.

## Key finding

OpenCode Go's OpenAI-compatible gateway rejects PDF file parts for **all** models
today — including `glm-5.3-flash`, whose metadata claims PDF input. Evidence:
models.dev `glm-5.3-flash` entry ("Go … reject file content parts"), OpenCode issue
reports, and third-party tests (images work, PDFs fail). Images are fully supported.

## Approach

1. **New `ai.js`** — one shared helper, used by `receipt.js` and `bank.js`:
   - `askModel({ prompt, images, model, apiKey })` → POST
     `https://opencode.ai/inference/go/openai/v1/chat/completions`
   - Headers: `Authorization: Bearer $OPENCODE_API_KEY`, `User-Agent: budums/1.0`,
     `x-opencode-session` (per-process UUID).
   - Images sent as OpenAI `image_url` data-URL parts; response text is fence-stripped
     and `JSON.parse`d. Throws readable errors on HTTP/parse failure.
   - Deletes the duplicated `getAiClient`/generateContent/JSON boilerplate now
     copy-pasted in both files.
2. **PDFs → images** — before calling the model, `application/pdf` buffers are
   rendered to PNG pages with `pdf-to-img` (pure-JS pdf.js, no Docker/system changes).
   All files become images, so one model (`hy4-flash-free`) covers receipts and
   statements. Cap at 10 pages; bot errors clearly beyond that.
3. **`receipt.js` / `bank.js`** — drop `@google/genai` imports and client boilerplate,
   call `ai.js` with their existing prompts. All validation, parsing, Sheet logic,
   and Discord replies unchanged.
4. **Env** — `GEMINI_API_KEY`/`GEMINI_MODEL` → `OPENCODE_API_KEY` /
   `OPENCODE_MODEL=hy4-flash-free` (default). Update `.env.example`, README,
   `deploy.test.js` env assertions.
5. **Deps** — remove `@google/genai`, add `pdf-to-img`.
6. **Tests** — swap the `createMockAiClient` seam for the new `ai.js` seam
   (injectable call function); same scenarios, plus a PDF-conversion test.

## Non-goals

- No model routing to `glm-5.3-flash` (unnecessary once PDFs are converted; the
  gateway rejects its PDF parts anyway).
- No retry/fallback logic, no new Discord commands, no prompt changes.

## Alternatives considered

- **Send raw PDFs to `glm-5.3-flash`** (user's first suggestion): rejected — the
  gateway rejects file parts today, so `/bank` PDFs would always error.
- **Restrict `/bank` to images**: rejected — user wants PDF support kept.
- **OpenAI npm SDK instead of plain `fetch`**: rejected — one endpoint, Node 22 has
  fetch; the codebase already uses raw `fetch` for downloads.

## Notes / risks

- OpenCode Go is designed for coding-agent traffic; a Discord bot is off-label use.
  Acceptable to the user.
- Free models have rate limits; bot surfaces API errors in the Discord reply as today.
