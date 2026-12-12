# MasterAPI

One backend for all your apps. Each app gets its own API key and its own separate data, with:

- **Data CRUD** – any collection; filter, sort, page, bulk create/update/delete
- **User accounts** – sign-up, log-in, profiles, password change, user management
- **Key-value store** – settings, feature flags, any JSON by key
- **Counters** – atomic increments for views, likes, downloads
- **Webhooks** – signed POSTs to your app when its data changes
- **AI** – chat and writing through OpenRouter, Groq, Gemini, xAI Grok, Hugging Face or a free keyless model
- **Weather** – current weather and a 7-day forecast for any city (Open-Meteo, no key)
- **Currency** – daily exchange rates and conversion (European Central Bank, no key)
- **Places & IP lookup** – coordinates for a place name; country and city for an IP
- **Web reader & scraper** – read any page, or pick out text, links, prices and tables with CSS selectors
- **Short links** – `your-api/s/sale` redirects anywhere and counts clicks
- **Email** – sends through **EmailJS** out of the box (`EMAILJS_PUBLIC_KEY`, `EMAILJS_SERVICE_ID`, `EMAILJS_TEMPLATE_ID`, `EMAILJS_FROM_EMAIL`; in your EmailJS template use `{{to_email}}`, `{{subject}}`, `{{reply_to}}` and `{{{html}}}`, and turn on *Allow EmailJS API for non-browser applications* under Account → Security, or browsers send it themselves as a fallback), or from your Gmail (`EMAIL_USER` + `EMAIL_PASS`, a Google App Password): `api.mail.send({ to, subject, html })`, plus contact forms and one-time codes. Ready-made HTML templates (`otp`, `welcome`, `message`) with `{{fields}}`; each app can edit them or save its own in the console and send with `api.mail.sendTemplate('welcome', to, { name })`. On Render's free plan, which blocks SMTP, deploy the small Gmail script shown in the console (`GMAIL_SCRIPT_URL`), or use Resend
- **Utilities** – 22 tools: check emails, phones, SA ID and card numbers; slugs, word counts, case; CSV ↔ JSON, units, Base64; time zones, public holidays, VAT, money format
- **Your own functions** – the server owner writes JavaScript in the console (Functions tab); every app calls it with `POST /api/v1/fn/<name>`. Runs in a sandbox (10 s, 64 MB) with the app's data, AI, web and utilities
- **Encryption, IDs & QR codes, one-time codes, files, documents, contact mail, automation agent**

**The guide:** open **`/docs`** on your API for step-by-step connection (JavaScript, Python, cURL, PHP, Flutter/Dart), saving and reading every kind of data, a full shop example, and every service and utility with examples.

**Console accounts:** anyone can open the console, create an account, make apps, get their API keys and use every service visually. Each account sees only its own apps. The server owner signs in with `MASTER_KEY` (the "Server owner?" link) and sees every app and account. Set `SIGNUPS=off` to close sign-ups.

Storage is MongoDB when `MONGODB_URI` is set, otherwise a JSON file (for local development).

## Start here

1. **Set it up:** open **`/setup`** on your API (e.g. `https://masterapi-xxxx.onrender.com/setup`). It walks you through MongoDB Atlas, Render and your Hugging Face token, and ticks each step off when it really works (it reads `/api/health`, and **Test AI** sends a real chat).
2. **Connect any app in one line.** Paste this into any web page (the console's **Connect** button gives it to you with your key filled in), and `api` is ready:

```html
<script src="https://YOUR-API/sdk.js?key=mk_live_…"></script>
<script>
  api.data('todos').create({ title: 'Buy milk' });
  api.weather('Johannesburg').then((w) => console.log(w.current.temperature));
</script>
```

   Or load the library and connect yourself:

```html
<script src="https://YOUR-API/sdk.js"></script>
<script>
  const api = MasterAPI.connect({ url: 'https://YOUR-API', key: 'mk_live_…' });
  await api.data('products').create({ name: 'Pen', price: 10 });
  const { data } = await api.data('products').list({ sort: '-price' });
  await api.auth.login({ email, password });          // remembers the signed-in user
  const text = await api.ai.ask('Write a tagline');   // your HF_TOKEN stays on the server
</script>
```

Even shorter: `MasterAPI.connect('mk_live_…')` (the address is taken from where `sdk.js` was loaded), or `MasterAPI.connect()` in Node with `MASTERAPI_URL` and `MASTERAPI_KEY` set. Any HTTP client can send the key as `X-API-Key`, `Authorization: Bearer mk_live_…` or `?key=`, and `/v1/…` is a short form of `/api/v1/…`. Bodies can be JSON, HTML form fields, or JSON sent as `text/plain` (which skips the browser's CORS preflight).

**On phones and slow networks:** responses are gzipped, browsers cache the CORS preflight for a day, `api.ready()` wakes a sleeping free server while your app loads, every call takes `{ signal }` so a screen can cancel it, busy (429) and gateway (502/504) answers are retried once for any call, and `api.ai.stream()` falls back to a single piece on browsers that cannot stream. For CRUD, `api.data(c).save(id, doc)` creates or updates by id (`PUT …?upsert=true`), and `first(where)` returns one match or `null`.

Also available as an ES module (`import MasterAPI from 'https://YOUR-API/sdk.mjs'`) and for Node 18+ (`curl -o masterapi-sdk.js https://YOUR-API/sdk.js`, then `require('./masterapi-sdk.js')`). It covers data, accounts, settings, counters, files, mail and AI, throws clear errors (`e.status`, `e.message`), and waits and retries once while a sleeping free Render server wakes up. Step 4 of `/setup` creates an app key and gives you ready-to-paste code for HTML, React/Vite, Node, Python and cURL, with your address and key filled in, then tests the connection.

 (27 Nov 2026)

**Status: v3, the one backend for all my apps.** Suggested GitHub name: `masterapi`.

| | |
|---|---|
| **Services** | **Data** (CRUD on any collection) · **Accounts** (sign-up / log-in per app) · **Settings & counters** · **AI chat** (Hugging Face models with fallbacks) · **Contact mail** (saved, then emailed) · **Webhooks** |
| **Works and tested** | 37 automated end-to-end tests (`npm test`) on the file store. AI and mail are tested against stand-ins for Hugging Face and the email provider: model fallback, slow and refused models, input checks, per-app limits, escaped email, provider failures, and the "not configured" cases. The console and `/try` were checked in a browser |
| **Not yet verified** | Saving to **MongoDB Atlas**, the **real Hugging Face** service (which models your token can use), the **real email provider**, and a live Render deployment. None of these can be reached from where this was built |
| **Used by** | The portfolio (chat, contact form, profile and admin passcode, guestbook, visit counter) and the household budget app (sync) |
| **Next** | Connect the stock manager (real accounts and shared stock), the realtime chat (message history) and the video site |

**Health:** `/api/health` says honestly whether storage is persistent and whether AI and mail are configured. The console shows the same.

## Run it

```bash
npm install
cp .env.example .env     # set MASTER_KEY and TOKEN_SECRET (and MONGODB_URI)
npm start                # http://localhost:3000  — docs at /api/docs
npm test                 # 171 end-to-end tests
```

To run the tests against a real MongoDB, set `TEST_MONGODB_URI` (e.g. `TEST_MONGODB_URI=mongodb://127.0.0.1:27017 npm test`). Every test file then uses a throwaway database. All of them pass on MongoDB 7.

### Deploy on Render

The repo has a `render.yaml`, so Render sets most of it up for you:

1. Render dashboard → **New → Blueprint** → pick this repo → **Apply**.
2. When asked, paste your MongoDB Atlas connection string as `MONGODB_URI`. In Atlas, under Network Access, allow Render to connect (`0.0.0.0/0` is the simple option).
3. Render generates `MASTER_KEY` and `TOKEN_SECRET` itself. Open the service → **Environment** and copy `MASTER_KEY`: it is your sign-in for the console.
4. When the deploy is live, open the service URL and sign in.

5. For AI chat, add `HF_TOKEN`. For contact mail, add `RESEND_API_KEY` and `MAIL_TO`. The console's status line shows what is on.

If `MASTER_KEY` or `TOKEN_SECRET` is missing in production, the server still starts, the console stays locked, and the sign-in page and `/api/health` say what to add.

`CORS_ORIGINS` is `*` by default. Change it to your sites (comma-separated) once you know them. In production the server refuses to start without `MASTER_KEY` and `TOKEN_SECRET`, and refuses to start if `MONGODB_URI` is set but unreachable. If `MONGODB_URI` is not set at all, it still runs but keeps data in a file that is **lost on every restart**: it warns in the logs and `/api/health` shows `"persistent": false`. When it is set up properly, `/api/health` says `"storage":"mongodb"`.

The free plan sleeps after 15 minutes of no traffic, so the first request afterwards takes about 30 seconds.

## The console

The home page (`/`) is a simple console. Sign in with your `MASTER_KEY` to:

- **Apps** – create apps, copy their keys, disable, replace keys, set limits, allowed websites and webhooks, delete
- **Data** – browse collections, search, create, edit and delete documents
- **Users** – see, disable or delete the people who signed up through an app
- **Settings & counters** – edit key-value settings and counters
- **Services** – choose which services each app can use (Data, User accounts, Settings & counters, Files, Documents, AI chat & writing, Contact mail, Web reader, Encryption & hashing, IDs & QR codes, One-time codes, Automation agent), see which ones still need setting up on the server, and use any of them right there: chat with the AI, upload and download files, read or extract a PDF/Word file, send a test contact message and read the inbox, read a web page, run or save an agent goal

**Attaching an app** is three steps on the Apps tab: type a name and press **Create & connect**, copy the key and the ready-made code (HTML, React/Vite, Node, Python, cURL or just the two settings), then press **Test connection**. **Connect** on any app shows the same again. Apps can have an icon (an emoji or a picture), and **Name & icon** in the sidebar changes the console's own name and icon (also used when you install the console on your phone's home screen).

You can also add a user from the **Users** tab, and pick an app's services when you create it or later under **Details**. A service that is off answers `403` with a message that says how to turn it on.

The console works through the same API your apps use. With your master key it can also act as any app by sending `X-Master-Key` and `X-App-Id` instead of an app key.

## 1. Create an app (admin)

```bash
curl -X POST https://YOUR-API/api/admin/apps \
  -H "Authorization: Bearer $MASTER_KEY" -H "Content-Type: application/json" \
  -d '{"name":"Video site","allowedOrigins":["https://my-video-site.com"]}'
```

The response has `apiKey` (`mk_live_…`). **It is shown only once.** Only a hash of it is stored. If you lose it, call `POST /api/admin/apps/:id/rotate-key`.

| Admin route | |
|---|---|
| `GET /api/admin/apps` | list apps |
| `GET /api/admin/services` | the services an app can use, and whether this server is set up for each |
| `POST /api/admin/apps` | create (`name`, `description`, `rateLimitPerMinute`, `allowedOrigins`, `webhookUrl`, `contactEmail`, `services`) |
| `GET /api/admin/apps/:id` | details, collections, 30-day usage, webhook secret |
| `PATCH /api/admin/apps/:id` | change settings; `{"active": false}` disables it; `{"services": ["data","files"]}` turns services on or off |
| `POST /api/admin/apps/:id/rotate-key` | new key; the old one stops working |
| `DELETE /api/admin/apps/:id?purge=true` | delete (and with `purge`, all its data) |

## 2. Use it from your apps

Send `X-API-Key: mk_live_…` on every `/api/v1` request.

```js
const API = "https://YOUR-API/api/v1";
const api = (path, opts = {}) =>
  fetch(API + path, {
    ...opts,
    headers: { "X-API-Key": process.env.MASTERAPI_KEY, "Content-Type": "application/json", ...opts.headers },
  }).then((r) => r.json());

await api("/data/products", { method: "POST", body: JSON.stringify({ name: "Pen", price: 10 }) });
const { data, pagination } = await api("/data/products?sort=-price&limit=20&page=1");
```

### Data

| Route | |
|---|---|
| `GET /data` | your collections and their sizes |
| `GET /data/:collection` | list. `?limit=20&page=2` (or `offset`), `?sort=-createdAt,name`, `?fields=name,price`, `?status=active` (exact match), `?where={"price":{"$lt":50}}` |
| `POST /data/:collection/query` | same, with a JSON body `{ filter, sort, limit, offset, fields }` |
| `GET /data/:collection/count` | count matching documents |
| `GET /data/:collection/:id` | one document |
| `POST /data/:collection` | create one `{…}` or many `[{…}, …]` (max 1000). You may pass your own `id`. |
| `PATCH /data/:collection/:id` | merge fields (`null` removes a field) |
| `PUT /data/:collection/:id` | replace the document |
| `DELETE /data/:collection/:id` | delete one |
| `PATCH /data/:collection` | bulk update `{ "filter": {…}, "set": {…} }` |
| `DELETE /data/:collection` | bulk delete `{ "filter": {…} }`, or `?all=true` |

Filter operators: `$eq $ne $gt $gte $lt $lte $in $nin $exists $contains $startsWith`, plus `$or` and `$and`. `$contains` and `$startsWith` ignore case. Other operators (like `$where`) are rejected.

Every document gets `id`, `createdAt` and `updatedAt`. When a logged-in user creates a document it also gets `ownerId`, and `?mine=true` returns only that user's documents.

### User accounts (for the people using your app)

| Route | |
|---|---|
| `POST /auth/register` | `{ email, password, name?, profile? }` → `{ token, user }` |
| `POST /auth/login` | `{ email, password }` → `{ token, user }` |
| `GET /auth/me` · `PATCH /auth/me` · `DELETE /auth/me` | needs `Authorization: Bearer <token>` |
| `POST /auth/me/password` | `{ currentPassword, newPassword }` |
| `GET /auth/users?q=` · `PATCH /auth/users/:id` · `DELETE /auth/users/:id` | manage users (call from your server) |

Passwords need at least 8 characters with a letter and a number, and are hashed with scrypt. After 10 failed logins, that email is locked out for 15 minutes. Tokens last 7 days by default. Each app's users and tokens are separate.

### Key-value and counters

```
GET/PUT/DELETE /kv/:key        PUT body: { "value": anything }
GET /kv?prefix=feature.
GET /counters/:name            POST /counters/:name/increment  { "by": 1 }
```

### AI chat

```bash
curl -X POST $API/api/v1/ai/chat -H "X-API-Key: $KEY" -H "Content-Type: application/json" \
  -d '{"system":"You are a friendly assistant for my shop.","history":[...],"prompt":"Do you ship abroad?"}'
# → { "reply": "…", "model": "Qwen/Qwen3-4B-Instruct-2507", "ms": 1800 }
```

Send `prompt` (or a `messages` list), an optional `system` prompt and earlier turns in `history`. The server tries the models in order (`HF_MODEL`, `HF_MODELS`, then `Qwen/Qwen4-35B-A3B:cheapest`, `Qwen/Qwen3-4B-Instruct-2507`, `Qwen/Qwen2.5-3B-Instruct`, `Qwen/Qwen2.5-7B-Instruct`, `meta-llama/Llama-3.2-3B-Instruct` and `deepseek-ai/DeepSeek-V4-Flash`) and returns the first answer. It calls `https://router.huggingface.co/v1/chat/completions` directly with your `HF_TOKEN`, exactly like the Hugging Face curl example. A model that is missing, slow (45 s) or failing is skipped, and the error lists each model with Hugging Face's reason; a refused token stops at once with a clear message. One request never takes longer than 90 s. Each app gets 20 chats a minute. Only this server holds the Hugging Face token, so your apps never need it. `GET /ai/status` shows whether AI is on and which models are in use.

### Documents: PDF parser and AI extraction

```bash
# Read a PDF / Word file as text (the file is the raw request body)
curl -X POST $API/api/v1/docs/parse -H "X-API-Key: $KEY" -H "X-Filename: cv.pdf" --data-binary @cv.pdf
# Turn it into structured data: schema = resume | statement | receipt, or your own ?fields=invoice_number,due_date
curl -X POST "$API/api/v1/docs/extract?schema=resume" -H "X-API-Key: $KEY" --data-binary @cv.pdf
# → { "data": { "name": "…", "skills": […], "experience": […] }, "method": "ai", "warnings": [] }
```

Files up to 10 MB; the type is detected from the file itself (PDF, `.docx`, text). Scanned PDFs with no text layer are reported with a warning (there is no OCR). Extraction asks the AI service for JSON and cleans the result (dates to `YYYY-MM-DD`, amounts to numbers, bad links dropped). Long bank statements are read in pieces and merged. If AI is off or fails, simple rules still find contact details, links, skills and statement lines, and `method` says `"rules"`. Each app gets `DOCS_PER_MINUTE` (default 20) requests a minute.

### Files: store, read, edit and organise any file

```bash
# Upload any file (the file is the body). Folders are just paths.
curl -X POST "$API/api/v1/files?path=docs/cv.pdf" -H "X-API-Key: $KEY" --data-binary @cv.pdf
# JSON files: send the data, read it back, change one field without re-sending the rest
curl -X POST $API/api/v1/files -H "X-API-Key: $KEY" -H "Content-Type: application/json" -d '{"path":"settings/app.json","json":{"theme":"dark","beta":false}}'
curl -X PATCH "$API/api/v1/files/settings%2Fapp.json/json" -H "X-API-Key: $KEY" -H "Content-Type: application/json" -d '{"beta":true}'
curl "$API/api/v1/files/settings%2Fapp.json/json" -H "X-API-Key: $KEY"
curl "$API/api/v1/files?prefix=docs/" -H "X-API-Key: $KEY"           # list a folder
curl -O -J "$API/api/v1/files/docs%2Fcv.pdf/content" -H "X-API-Key: $KEY"   # download
```

Any type of file, up to 10 MB each (`FILE_MAX_MB`) and 100 MB per app (`FILE_QUOTA_MB`). A file is found by its **id** or by its **path** (write `/` as `%2F` in the URL). Every file records its type (taken from the bytes and the name, not just the header), size, SHA-256 and version. Creating at an existing path gives `409`; `PUT` replaces it and bumps the version; send `If-Match: <sha256>` and a stale write gets `412` instead of silently overwriting someone else's change. `.json` files are checked as valid JSON before they are stored (`422` otherwise); `PATCH …/json` is an RFC 7396 merge-patch. You can rename or move (`PATCH {path}`), tag, copy, and delete a file or a whole folder. Downloads are sent as attachments with a locked-down content policy, so an uploaded HTML file can never run in your API's origin. Bytes live in MongoDB when `MONGODB_URI` is set (they survive Render restarts), otherwise on disk next to the data file. Raw uploads can be 10 MB; the JSON `contentBase64` form is limited to about 3.7 MB by the 5 MB JSON body limit.

### Writing assistant: documents, slides, CVs

```bash
# Rewrite / summarise / translate / review a CV ... text, a stored file (PDF or Word), or a web page
curl -X POST $API/api/v1/ai/write -H "X-API-Key: $KEY" -H "Content-Type: application/json" \
  -d '{"task":"cv-tailor","path":"docs/cv.pdf","instructions":"Job: junior data engineer at a bank"}'
# Analyse anything: summary, key points, people/companies/dates/amounts, sentiment, action items, and an answer
curl -X POST $API/api/v1/ai/analyze -H "X-API-Key: $KEY" -H "Content-Type: application/json" -d '{"url":"https://example.com/report","question":"What changed this year?"}'
# Make a real Word document or PowerPoint deck and store it in Files
curl -X POST $API/api/v1/ai/generate -H "X-API-Key: $KEY" -H "Content-Type: application/json" \
  -d '{"kind":"slides","prompt":"Pitch for a budgeting app for students","slideCount":8,"save":{"path":"decks/pitch.pptx"}}'
```

Tasks for `/ai/write`: `draft, summarize, rewrite, proofread, translate, expand, shorten, bullets, email, minutes, explain, cv-review, cv-tailor, cover-letter` (the CV tasks are told never to invent facts). `/ai/generate` asks the model for a *structure* (headings and paragraphs, or slides and bullets) and then builds a valid `.docx` / `.pptx` / `.md` / `.html` itself, so the file always opens. Use `source` to build from a stored file ("turn this CV into a one-page summary"). `POST /docs/build` makes the same files from a structure you send, with no AI at all. Long input is read in parts and the response says when only part was used.

**The model.** The first built-in model is `Qwen/Qwen4-35B-A3B:cheapest` (`:cheapest` lets Hugging Face pick the cheapest provider; it can also read images). If it is busy the server falls back to small free models: `Qwen/Qwen3-4B-Instruct-2507`, `Qwen2.5-3B-Instruct`, `Qwen2.5-7B-Instruct` and `Llama-3.2-3B-Instruct`, then `deepseek-ai/DeepSeek-V4-Flash`. Change the order with `HF_MODEL` / `HF_MODELS`. Quality is that of a small model: good for drafting, summarising and structuring, not a replacement for proofreading.

### Web access and the automation agent

```bash
curl -X POST $API/api/v1/web/fetch -H "X-API-Key: $KEY" -H "Content-Type: application/json" -d '{"url":"https://example.com"}'
curl -X POST $API/api/v1/agent/run -H "X-API-Key: $KEY" -H "Content-Type: application/json" \
  -d '{"goal":"Read https://example.com/pricing and write a short comparison table to agent/pricing.md","maxSteps":6}'
```

`/web/fetch` returns the readable text, title and links of a web page (also JSON and PDFs). `/web/extract` turns a page into structured fields. `/agent/run` is a small agent: it picks one tool at a time (`web_fetch`, `http_request`, `list_files`, `read_file`, `write_file`, `finish`), sees the result and continues for at most 10 steps and ~85 seconds, then returns the answer and every step it took. Saved goals live under `/automations` (create once, `POST /automations/:id/run` whenever, from a cron service or a webhook). Safety: the web is **read-only** unless a run sets `allowWrites` *and* lists the hosts it may send data to (`allowHosts`); files can only be written inside `agent/`; text from web pages is treated as data, not instructions; private and internal network addresses are blocked on every redirect hop; one run at a time per app, 6 runs a minute. A 4-billion-parameter model is good at simple, well-described tasks (look something up, compare, summarise, fill a file) and will make mistakes on long or ambiguous ones, so check the `steps` it returns.

### Free AI

Hugging Face stopped giving free accounts monthly credits on 15 October 2026, so the API now also talks to free providers. All of them use the same request; a model is written `provider:model`:

| Provider | Cost | Set on the server | Example model |
|---|---|---|---|
| LLM7 | free, **no key** (on by default; messages go to llm7.io; `FREE_AI=off` turns it off) | nothing | `llm7:default`, `llm7:fast` |
| xAI Grok | paid, your key; tried first when set | `XAI_API_KEY` (`XAI_MODEL`, default `grok-4.7`) | `xai:grok-4.7` |
| Groq | free key | `GROQ_API_KEY` | `groq:llama-3.1-8b-instant` |
| Google Gemini | free key | `GEMINI_API_KEY` | `gemini:gemini-flash-latest` |
| OpenRouter | one key, hundreds of models (many free); tried first when set | `OPENROUTER_API_KEY` (`OPENROUTER_MODEL`, default `openrouter/free`) | `openrouter:openrouter/free` |
| Cerebras | free key | `CEREBRAS_API_KEY` | `cerebras:llama3.1-8b` |
| Ollama | free, runs on your own machine | `OLLAMA_URL` | `ollama:llama3.2` |
| Hugging Face | PRO or bought credits | `HF_TOKEN` | `Qwen/Qwen3-4B-Instruct-2507` |

The order is: `HF_MODEL` / `HF_MODELS` / `AI_MODELS`, then every free provider that is set up, then the Hugging Face defaults. Change it in the console (Services → AI chat & writing), which also shows which providers are ready and links to their free keys.

**Web answers.** If no model answers (or none is set up), `/ai/chat` answers simple questions from DuckDuckGo and Wikipedia, with `"model": "web:wikipedia"`, `sources` and a `note` saying why. Ask for it directly with `"model": "web"`. Turn it off per request with `"webFallback": false`, or with `AI_WEB_FALLBACK=off`. Writing, analysis, extraction and the agent still need a real model.

### Streaming and choosing the AI model

Add `"stream": true` to `/ai/chat` to get the reply as it is written (Server-Sent Events: `data: {"delta":"…"}` pieces, then `data: {"done":true,"reply":"…","model":"…"}`). From the client library: `await api.ai.stream('What is the capital of France?', (piece) => show(piece))`. It uses the same Hugging Face endpoint and format as `@huggingface/inference`'s `chatCompletionStream`, so any model your token can call works, for example `deepseek-ai/DeepSeek-V4-Flash`. Messages can also carry images, in the same form as the Hugging Face router (`content: [{"type":"text","text":"Describe this"},{"type":"image_url","image_url":{"url":"https://…"}}]`) for models that can see, such as `Qwen/Qwen4-35B-A3B:cheapest`. When a model fails, the error says why for each model tried (Hugging Face's own message), and **Test every model** in the console checks them all at once. Pick a model per request with `"model"`, or change the list and default for all apps in the console (**Services → AI chat & writing → Models**) without a redeploy. `HF_MODEL=deepseek-ai/DeepSeek-V4-Flash` on the server does the same.

### Encryption & hashing, IDs & QR codes, one-time codes

```bash
curl -X POST $API/api/v1/crypto/encrypt -H "X-API-Key: $KEY" -H "Content-Type: application/json" -d '{"text":"card 4111…"}'   # → { ciphertext }
curl -X POST $API/api/v1/crypto/decrypt -H "X-API-Key: $KEY" -H "Content-Type: application/json" -d '{"ciphertext":"v1.t.…"}'
curl -X POST $API/api/v1/ids/sequence/invoice -H "X-API-Key: $KEY" -H "Content-Type: application/json" -d '{"prefix":"INV-"}'   # → INV-0001
curl -X POST $API/api/v1/otp/send -H "X-API-Key: $KEY" -H "Content-Type: application/json" -d '{"to":"jo@example.com"}'
curl -X POST $API/api/v1/otp/verify -H "X-API-Key: $KEY" -H "Content-Type: application/json" -d '{"to":"jo@example.com","code":"123456"}'
```

- **Encryption & hashing:** AES-256-GCM encrypt/decrypt for text or JSON, with a key per app (one app can never decrypt another's data); `hash` (SHA-256/512/384, SHA-1, MD5), `hmac`, `password/hash` and `password/verify` (scrypt), `random`. The server key is `ENCRYPTION_KEY` if you set it; otherwise one is made once and kept in the database. Do not change or lose it, or old ciphertexts can no longer be read.
- **IDs & QR codes:** `GET /ids/uuid`, `GET /ids/short` (easy-to-read IDs), `POST /ids/sequence/:name` (INV-0001, INV-0002…), `GET /qr?text=…&format=svg|png` (an image) or `POST /qr` (a data URL).
- **One-time codes:** 6-digit codes to confirm an email or phone. Emailed for you (needs mail set up), or returned with `"deliver":"none"` so you can send them by SMS. They last 10 minutes, allow 5 tries and work once.

### Contact mail

```bash
curl -X POST $API/api/v1/mail/contact -H "X-API-Key: $KEY" -H "Content-Type: application/json" \
  -d '{"name":"Jo","email":"jo@example.com","subject":"Hello","message":"Nice site"}'
# → { "ok": true, "saved": true, "emailed": true }
```

The message is **always saved** (collection `contact_messages`) and then emailed to the app's contact address (set it in the console, or use `MAIL_TO` for all apps). If the email provider fails you still get `saved: true`, `emailed: false` and a `note`. The email escapes whatever the visitor typed. It sends through Resend over HTTPS, because Render's free plan blocks SMTP. Each app is limited to 30 messages an hour.

### Webhooks

Set `webhookUrl` on an app to receive `document.created`, `document.updated`, `document.deleted`, `document.bulk_updated` and `document.bulk_deleted` events. Check the `X-MasterAPI-Signature` header like this:

```js
crypto.createHmac("sha256", WEBHOOK_SECRET).update(rawBody).digest("hex") === req.headers["x-masterapi-signature"]
```

## Security notes

- **Keep API keys on servers.** A key in browser code can be read by anyone. If you must call from a browser, set `allowedOrigins` on the app. Note that this only stops other websites, not scripts. A key in browser code also gives full access to `/auth/users`.
- Each app has a per-minute rate limit (`X-RateLimit-*` headers; `429` when exceeded).
- Old clients using `/api/data/:collection` still work. New code should use `/api/v1`.

## Layout

```
index.js            starts the server
src/config.js       environment settings
src/app.js          Express app and routing
src/lib/            storage (MongoDB / JSON), query language, keys & tokens, middleware, webhooks
src/lib/catalog.js  the services an app can turn on or off
src/routes/         admin, data, users, services (kv, counters), AI, mail, docs, files, assistant, web and agent
public/index.html   the console (single page, no build step)
render.yaml         Render Blueprint
test/api.test.js    end-to-end tests
```
