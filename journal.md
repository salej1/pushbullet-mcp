# Problem Statement
I need to be able to push and read resources from my Pushbullet account from my AI agent conversation

# Background
I use pushbullet to share content between my devices, I have it in my work laptop, my phone and my personal laptop, it's very useful to share images, bus and plane tickets, QR codes, payment receipts, images, photos,PDFs, etc.

Very frequently, I create a resource in an AI agent conversation or need the agent to read a resource that I shared with mylsef via Pushbullet and I have to manually download it, copy / paste it and send it, which is inefficient. I want to be able to have any sort of resource (a md file, a piece of text, an account number, an image, a file, etc) in my agent conversation, instruct the agent to share it via pushbullet and get it pushed through, then I can access it from my other devices / agents. Likewise, if I instruct my agent to pull a resource from pushbullet and bring it into the conversation it should be able to do it. 

Pushbullet's API offers other functions, I'm not interested in managing settings or other type of actions through the MCP other than file and text sharing.

# Desired Outcome
The wollowing behaviors are intended to happen in a UI-conversational agent type where you can attach resources to the conversation (e.g. Claude Cowork):

- I ask the agent to share [a piece of text / a file / an image / a link] from the conversation → it shows up on my phone and both laptops within 10 seconds, and I can open it.
- I ask the agent for "the last image" → the image is added as a resource to the agent conversation
- I ask the agent to list my pushes from the last month → I see a list of pushes showing (date, type, [file name, Link text, lead text] )


# Scope
## Push types
The mechanism must be able to share:
- Text
- Files
- Images
- Links

## Push
When a resource is pushed, it will go to all devices

## Pull
In order to identify the resource to be pulled, the solution needs to offer these options:
- Last resource by type (e.g. last image, last link, last file, last image)
- Last resource
- List resources by date and type showing (date, type, [file name, Link text, lead text] ) within the last month

When a resource is pulled from pushbullet, it needs to be attached to the agent conversation

# Constraints
- The access token is read from an environment variable and never put in the code.
- Personal use, running locally for now; deploying to Cloudflare is possible later.
- File URLs returned by Pushbullet are public capability URLs (see [A10]); the MCP server must not log or expose them beyond the conversation.
- Only pushing and reading pushes; no settings or other API features.

# Observations
## Known
- Pushbullet effectively allows me to share resources (text, links, files, images) between my devices immediately.
- In order to add a new device I just need to login into pushbullet from that device
- Pushbullet offers an API to programatically use it, documentation is here - https://docs.pushbullet.com/
- Pushbullet offers a Chrome extension but it's deprecated
- The Pushbullet web page offers a UI where resources can be pushed (via drop vile or paste text / image) an pulled via copy, open file in the browser or save file. 
- On the mobile phone, it uses an app where resources can pushed via "share to" action and pulled either from the app UI or notifications.
- Images, files, text and links can be added to the conversation context in Claude Cowork.
- The file size limit is big enough for PDFs and photos I regularly use.
- Pushes and files are kept long enough for "the last month" to work.
- In the UI, images are the only file type that show a preview. (In the API there is no image type — see [A4].)
- I do not have an access token yet
- I have never used the API before
- Claude Cowork will be able to use a personal MCP server running in my laptop
- Claude Cowork will be able to pull a resource from an MCP server and add it to the conversation

## Assumed
(API = Pushbullet API)
(Resolution of each item lives in Phase 1.3)
- The API allows to list pushes by date → [A2] partially confirmed
- The API allows to show the push type → [A3] confirmed
- The API allows to retrieve a pushed resource → [A7]/[A9]
- The API allows to push a resource to all devices → [A6] confirmed
- The API allows authentication using an access token → [A1] confirmed
- A pulled file can be downloaded with the access token → [A9] confirmed (no token needed)
- My resources can only be pulled using my access token → [A10] refuted (file URLs are public)
- The API can filter by type → [A5] refuted



# Phase 1.2 — System Anatomy 

## Components (hierarchical)
- **Me (user)**
- **My devices**
  - Phone — Pushbullet mobile app
  - Work laptop — Pushbullet web UI (browser)
  - Personal laptop — Pushbullet web UI (browser)
    - Claude Cowork (desktop app)
      - Conversation (holds attached resources)
      - Agent (the model; decides when to call tools)
      - MCP client (built into Cowork; connects to MCP servers) ?
    - Pushbullet MCP server (local process) ?
      - Access token — read from an environment variable
    - Local filesystem ? (does a pulled/pushed file ever land on disk?)
- **Pushbullet cloud**
  - Pushbullet API (authenticated with access token)
  - Push storage (push history: type, date, title/body/link/file name)
  - File storage (where uploaded files live; file URLs)
  - Delivery service (sends new pushes out to my devices)
- **Resource** — text | link | file | image (the thing that moves)

## Diagram
```mermaid
flowchart LR
  U[Me] -->|instruction| A[Agent]
  A <-->|tool call / result ?| MC[MCP client in Cowork]
  MC <-->|transport ?| S[Pushbullet MCP server]
  E[(Env var: token)] -->|read at startup| S
  S <-->|HTTPS + token| API[Pushbullet API]
  API --> D[Pushbulelt Web]
  D --> API 
  PA[Pushbullet app] --> P[Phone]
  P[Phone] --> PA[Pushbullet app]
  PA[Pushbullet app] --> API
  API --> PA[Pushbullet app]
  D --> L1[Work laptop]
  L1[Work laptop] --> D
  D --> L2[Personal laptop]
  L2[Personal laptop] --> D
  A -->|attach ?| C[Conversation]
  C -->|resource content ?| A
```

## Interactions — Push (PDF in conversation → opens on phone)
1. Me → Agent : "share this PDF via Pushbullet"
2. Conversation → Agent : Grab PDF file from context
3. Agent → MCP server : push request carrying the resource
4. Env var → MCP server : access token
5. MCP server → Pushbullet API : create push (for files: upload and push)
6. Pushbullet API → Pushbullet : Push file
7. Delivery → Phone, both laptops : new push notification 
8. Me → Phone : open the PDF

## Interactions — Pull (photo shared from phone → shown in conversation)
1. Me → Phone app : share photo to Pushbullet
2. Phone app → Pushbullet API : upload + push
3. Me → Agent : "get the last image from Pushbullet"
4. Agent → MCP server : pull request with criteria (last / by type / list last month)
5. MCP server → Pushbullet API : list pushes
6. MCP server → Pushbullet API : download the image (id)
7. MCP server → Agent : resource returned (either as file, text or link)
8. Agent → Conversation : attach the image to context
9. Me : use the image in the conversation

## Open gaps (?) — feed into Phase 1.3
- How Cowork connects to a local MCP server?
>>> This is irrelevant, Cowork is capable of connecting to MCP servers, it doesnt matter how, that is a known
- How a file in the conversation is handed to the MCP server
>>> This is irrelevant, Cowork is capable of sharing files to MCP servers, it doesnt matter how, that is a known
- How the MCP server hands a file back to the agent, and whether the agent can attach it
>>> This is irrelevant, Cowork is capable of receiving files from MCP servers, it doesnt matter how, that is a known
- Upload flow for files in the Pushbullet API
>>> yes, we need to figure this out
- Server-side filtering by date/type
>>> yes, we need to figure this out
- Auth required to push and download files  
>>> yes, we need to figure this out
- Push delivery latency when the push comes from the API
>>> Irrelevant for now

# Phase 1.3 — Assumptions (evidence: https://docs.pushbullet.com/, read 2026-12-09)

- **[A1]** MCP server authenticates with the Pushbullet API using my access token — **CONFIRMED**. Header `Access-Token: <token>`. Token has *full account access*, no set expiry.
- **[A2]** MCP server can list pushes created within a date range — **PARTIALLY CONFIRMED**. `GET /v2/pushes` supports `modified_after` (not *created*), `active=true` (exclude deleted), `limit` (max 500), `cursor` (pagination). Results are newest-modified first. A push modified later (e.g. dismissed) can reappear → filter by `created` on our side.
- **[A3]** The API exposes the push type — **CONFIRMED**. `type` is one of `note` | `link` | `file`.
- **[A4]** The API identifies images as distinct from other files — **REFUTED as a type, CONFIRMED as a property**. There is no `image` type. An image is a `file` push with `file_type` matching `image/*`, plus `image_url`, `image_width`, `image_height`.
- **[A5]** The API can filter pushes by type — **REFUTED**. No `type` parameter. Filtering must happen in the MCP server after fetching.
- **[A6]** MCP server can push a resource to all devices — **CONFIRMED**. `POST /v2/pushes` with no target → "broadcast to all of the user's devices".
- **[A7]** MCP server can push text, links, and files — **CONFIRMED**. note: `title`, `body`; link: `title`, `body`, `url`; file: `body`, `file_name`, `file_type`, `file_url`.
- **[A8]** File upload is possible in one agent action — **CONFIRMED** (3 internal steps): `POST /v2/upload-request` (`file_name`, `file_type`) → returns `upload_url`, `file_url` → POST the file to `upload_url` as multipart/form-data (204 on success) → create `file` push with the returned values.
- **[A9]** A pulled file can be downloaded by the MCP server — **CONFIRMED** (2026-12-09). Test: plain unauthenticated GET of a real `file_url` (`dl4.pushbulletusercontent2.com/<32-char-id>/image.png`) → HTTP 200, `image/png`, 385,772 bytes, valid PNG. No token needed for the download step.
- **[A10]** My resources can only be pulled using my access token — **REFUTED** (same test as A9). File URLs are unguessable but public: anyone holding the URL can download the file. *Finding* (not necessarily a problem): the token protects *discovering* pushes (listing), not *downloading* files. Treat `file_url` values as secrets — e.g. don't log them.
- **[A11]** Pushes and files are kept for at least a month — **[DEFERRED]**. Docs state no retention policy. Justification: in years of use I've never needed a file that was no longer available, so current retention is sufficient; it doesn't block anything.
- **[A12]** File size is enough for my PDFs/photos — **PARTIALLY CONFIRMED**. User object has `max_upload_size` (example 26214400 = 25 MiB).

## New items raised by the docs
- Free accounts are limited to **500 pushes per month**; going over returns an error on push. → Accepted: 500/month is enough for my usage.
- Timestamps are float Unix seconds (e.g. `1381092887.398433`).
- Deleted pushes appear in lists with `active=false` and no content unless `active=true` is passed.
- Rate limiting exists (`X-Ratelimit-*` headers, 429), cost-based, no hard numbers given.
- The exact multipart form field name for the upload step wasn't confirmed verbatim.
- End-to-end encryption applies to ephemerals/SMS, not to pushes — not a concern for this scope.

# Phase 1.6 — Classify Unknowns

## [EXECUTE] — ready to act on (traced to confirmed assumptions)

### 1. Authenticated API calls
- **E1 Token handling** — read token from an env var at startup; fail with a clear message if it's missing or rejected (401). Send it as the `Access-Token` header on every API call. *(A1, Constraints)*
- **E2 API error handling** — surface Pushbullet errors (400, 401, 403, 429, quota exceeded, 5XX) as clear messages rather than crashing. *(A1, D3)*
- **E3 Don't expose file URLs** — never log `file_url`/`upload_url`. *(A10, Constraints — approved)*

### 2. Pushing and pulling via the API
- **E4 Push text** — create a `note` push (`title`, `body`) with no target → all devices. *(A1, A6, A7)*
- **E5 Push link** — create a `link` push (`url`, optional `title`, `body`) with no target. *(A1, A6, A7)*
- **E6 Push file** — 3 internal steps: `POST /v2/upload-request` → upload to `upload_url` (multipart, single field `file`) → create `file` push with returned `file_name`, `file_type`, `file_url`. *(A8, R1)*
- **E7 Push image** — same as E6 with an `image/*` `file_type`; Pushbullet generates the preview. *(A4, A8)*
- **E8 Pull last resource** — `GET /v2/pushes?active=true&limit=<small>`, take the newest by `created`. *(A1, A2, A3)*
- **E9 Pull last by type** — fetch pushes (paginating with `cursor` as needed) and classify in the server: `note` → text, `link` → link, `file` + `image/*` → image, other `file` → file. Return the newest match. *(A3, A4, A5)*
- **E10 List last month** — `modified_after = now − 30 days`, `active=true`, follow `cursor`; then keep only pushes with `created ≥ now − 30 days`. "Last month" = **last 30 days** (decided). *(A2, A3)*
- **E15 Only my own pushes** — every pull (E8, E9, E10) keeps only pushes with `direction = "self"`; pushes from other people (`incoming`), pushes I sent to others (`outgoing`) and channel pushes are filtered out (decided; was D5). To be confirmed in the first pull prototype that my device-to-device pushes are `self`. *(A3, push object fields)*
- **E11 Download pulled file** — GET `file_url` (no token needed) to obtain the file bytes. *(A9)*

### 3. MCP ↔ Agent interaction
- **E12 Accept a resource from the agent** — the agent hands the server text, a link, or a file/image to push (input format decided in Phase 3). *(Known: Cowork can share files with MCP servers)*
- **E13 Return a pulled resource to the agent** — text/link returned as text; file/image returned as content so the agent can attach it to the conversation (return format decided in Phase 3). *(A9; Known: Cowork can receive files from MCP servers)*
- **E14 Present the push list** — show each push as date, type, and [file name | link title/url | first chars of body]. *(A3, Scope)*

## [RESEARCH] — blocks something
- ~~**R1 Upload form field name**~~ — **RESOLVED (2026-12-09) → unblocks E6, E7.** The official docs example is `curl -i -X POST <upload_url> -F file=@cat.jpg` → `HTTP/1.1 204 No Content`. The field name is **`file`**, and it is the only form field. (The rendered docs page hides it because Cloudflare's email obfuscation mistakes `file=@cat.jpg` for an email address; decoded from the raw HTML.) Older third-party posts mention extra S3 fields (`awsaccesskeyid`, `policy`, `signature`) — those came from the now-DEPRECATED `data` object of the old flow; current `upload_url`s are `upload.pushbullet.com/upload-legacy/...` and need only `file`. To be confirmed by the first upload prototype in Phase 3.

## [DEFERRED] — doesn't block, with justification
- **D1 Retention policy (A11)** — never needed a file that was gone; current retention is enough.
- **D2 Delivery latency from API pushes** — marked irrelevant for now; Pushbullet delivery is out of my control.
- **D3 Rate limits** — personal, low-volume use; 500 pushes/month accepted. Surface API errors (429, quota) as-is.
- **D4 File size pre-check** — known limit is enough for my files; rely on Pushbullet's error if exceeded.
- ~~**D5 Pushes from other senders/channels**~~ — moved to [EXECUTE] E15 (decision: filter them out).
- **D6 Cloudflare deployment** — out of scope for v1 (local only).
- **D7 End-to-end encryption** — applies to ephemerals/SMS, not pushes.

# Phase 2 — Problem Breakdown

> Items keep their E-numbers from 1.6 for traceability. Groups are in dependency order (1 → 2 → 3); items inside each group are ordered by risk (highest first). Values marked *(proposed)* are my defaults — confirm or change.

## 2.1 — Final breakdown

### Group 1 — Authenticated API calls
- **E1 Token handling** — On startup, read the token from env var `PUSHBULLET_ACCESS_TOKEN` *(proposed name)*. If missing → server refuses to start with message "PUSHBULLET_ACCESS_TOKEN is not set". Send `Access-Token: <token>` on every `api.pushbullet.com` call. On 401 → error "Pushbullet rejected the access token". Never send the token to `upload_url` or `file_url`.
- **E2 API error handling** — Any non-2xx from Pushbullet is returned to the agent as an error with the HTTP status and Pushbullet's error message; the server keeps running. 429 / monthly quota → error states the limit was hit. Network failures → same treatment.
- **E3 Don't expose file URLs** — `file_url` and `upload_url` never appear in logs or error messages. *(They are still returned to the agent when needed — see E13.)*

### Group 2 — Pushing and pulling via the API
- **E6 Push file** *(highest risk: 3-step flow, multipart upload)* — Given file bytes, file name, and MIME type: `POST /v2/upload-request` (`file_name`, `file_type`) → `POST upload_url` multipart with single field `file` (expect 204) → `POST /v2/pushes` `type=file` with the returned `file_name`, `file_type`, `file_url`, optional `body`. No target (→ all devices). If MIME type is unknown, infer from extension; fallback `application/octet-stream` *(proposed)*. Files over the account limit (~25 MiB) → Pushbullet's error surfaced via E2.
- **E7 Push image** — Exactly E6 with an `image/*` MIME type. Success = image shows with preview on phone and both laptops.
- **E9 Pull last by type** — Types: `text` (`note`), `link` (`link`), `image` (`file` + `file_type` starts with `image/`), `file` (any other `file`). Fetch pushes newest-first (`active=true`, follow `cursor`), apply E15, return the first match. Search window: last 30 days *(proposed)*. No match → "No <type> pushes found in the last 30 days".
- **E15 Only my own pushes** — All pulls (E8, E9, E10) keep only `direction = "self"`. First pull prototype must confirm my device-to-device pushes are `self`.
- **E10 List last 30 days** — `modified_after = now − 30 days`, `active=true`, follow `cursor` until exhausted; keep `created ≥ now − 30 days`; apply E15; sort by `created` newest first. Optional type filter (same 4 types as E9) *(proposed)*.
- **E11 Download pulled file** — Plain GET on `file_url` (no token). Non-200 → error via E2.
- **E8 Pull last resource** — Newest push by `created` after E15, any type, within last 30 days *(proposed)*. No pushes → "No pushes found in the last 30 days".
- **E4 Push text** — `type=note`, `body` = text, optional `title`. No target.
- **E5 Push link** — `type=link`, `url` required, optional `title`, `body`. No target.

### Group 3 — MCP ↔ Agent interaction
- **E12 Accept a resource from the agent** *(highest risk in group)* — Must handle end-to-end: plain text, a URL, and files of at least these types: **PDF, PNG, JPG, Markdown (.md), plain text (.txt)** *(proposed list)*. The agent chooses: share as **text** (note), **link**, or **file**. Open question: a `.md` file — push as a note (readable inline) or as a file? *(proposed: as a file unless I say "as text")*. Input format → decided in Phase 3.
- **E13 Return a pulled resource to the agent** — Text push → title + body. Link push → title + url + body. File/image push → the file content (so the agent can attach it to the conversation; images in a form the agent can see) plus metadata: file name, MIME type, created date. Return format → decided in Phase 3.
- **E14 Present the push list** — One line per push: `YYYY-MM-DD HH:MM` (local time) · type (`text|link|image|file`) · descriptor. Descriptor = file name (file/image), title or url (link), first **80 characters** of body (text) *(proposed)*. Include each push's id so the agent can fetch a specific one afterwards? *(open — would add a "pull by id" item)*.

## 2.2 — Conditions & Constraints
- **Security:** token lives only in env var `PUSHBULLET_ACCESS_TOKEN`; never in code, logs, or messages. `file_url`/`upload_url` never logged (A10: they are public capability URLs).
- **Deployment:** personal use, runs locally for v1; Cloudflare is future work.
- **Client:** Claude Cowork (the agent attaches resources; the MCP server only delivers them).
- **API scope:** only pushes, upload-request, and file download. No devices, chats, subscriptions, SMS, ephemerals, settings.
- **Targeting:** every push goes to all my devices (no target parameter).
- **Pull scope:** only my own pushes (`direction = "self"`), only active (not deleted), only the last 30 days.
- **Limits accepted:** 500 pushes/month (free tier); ~25 MiB max upload; no published retention policy (D1).
- **Push types:** API has only `note`, `link`, `file`; "image" is derived from `file_type = image/*`; type filtering happens in the server.
- **Timestamps:** API uses float Unix seconds; date filtering for "last 30 days" uses `created`, not `modified`.

# Phase 3 — Propose Solutions

## Prototype 1 — "API connector" (Groups 1 & 2) — `prototypes/api-connector/`
**Solution chosen:** a small TypeScript client (`pushbullet.ts`) with zero dependencies — uses the built-in `fetch`/`FormData`/`Blob` of Node 24 (runs `.ts` natively). The same APIs exist on Cloudflare Workers, which keeps the future deployment path open. `cli.ts` is a harness to exercise it against the real API.
**Alternatives considered:** an existing Pushbullet npm/Python library — rejected: we need only ~5 endpoints, and a library adds a dependency to audit for a token with full account access.

| Item | Implemented as |
|---|---|
| E1 | `PushbulletClient.fromEnv()` — refuses to start without `PUSHBULLET_ACCESS_TOKEN`; token sent only to `api.pushbullet.com` |
| E2 | `toError()` — 401 / 429 / other → `PushbulletError` with status + Pushbullet message |
| E3 | Errors and CLI output never include `file_url` / `upload_url` |
| E4–E7 | `pushNote`, `pushLink`, `pushFile` (upload-request → multipart `file` → file push) |
| E8–E10, E15 | `listRaw` (cursor paging, `active`, `modified_after`, then `created` cutoff), `list` (`direction=self`, type filter, newest first), `last` |
| E11 | `download` — unauthenticated GET on `file_url` |

### Prototype tests
| # | Hypothesis / check | How | Result |
|---|---|---|---|
| T1 | Missing token → clear refusal (E1) | `node cli.ts list` without env var | ✅ "PUSHBULLET_ACCESS_TOKEN is not set" |
| T2 | Bad token → clear 401 error (E1, E2) | env var = `bogus` | ✅ "Pushbullet rejected the access token (401)" |
| T3 | Type classification & MIME inference | unit check of `resourceType` / `guessMimeType` | ✅ note→text, link→link, image/png→image, pdf→file; unknown ext → octet-stream |
| T4 | My device-to-device pushes are `direction=self` (E15) | `node cli.ts inspect` | ✅ 16/16 pushes in last 30 days are `self` (incl. ones from phone/laptops). ⚠️ No `incoming`/`outgoing`/channel pushes exist, so the *exclusion* path is untested |
| T5 | Images = `file` + `image/*` with `image_url` (A4) | `node cli.ts inspect` | ✅ 5 image pushes are `type=file` + `image/*`; `image_url` present on 5/5 |
| T6 | Listing last 30 days, filtered, newest first (E10) | `node cli.ts list` / `list 30 image` | ✅ 16 pushes newest-first; type filter returns only images; 1-day window works |
| T7 | Last by type (E8/E9) | `node cli.ts last image` etc. | ✅ last / text / link / image / file each return the correct newest push |
| T8 | Download file without token (E11) | `node cli.ts download image <dir>` | ✅ PNG 385,772 B and PDF 4,051,809 B downloaded intact, no token |
| T9 | Push note / link arrive on all devices (E4/E5) | `push-note`, `push-link` | ✅ API accepted both; visible in list immediately. ✅ Delivered to phone + both laptops |
| T10 | Upload uses only form field `file`, 204 (R1, E6/E7) | `push-file` with a PDF and a PNG | ✅ Single `file` field accepted; PDF classified `file`, PNG classified `image`; full 3-step push ≈1 s. ✅ Delivered to all devices; image shows preview |

### Prototype 1 — findings (2026-12-09)
- Groups 1 & 2 are **validated against the real API**: every [EXECUTE] item in E1–E11 works as specified.
- R1 confirmed in practice: the upload needs only the multipart field `file` — no legacy S3 fields.
- Running the CLI from a non-interactive shell does not see the token exported in `~/.zshrc` — the MCP server config must pass the env var explicitly (input for Prototype 2).
- Open: E15 exclusion path untested (no non-self pushes exist). Low risk — it's a single equality filter.
- 4 test pushes used (T9/T10) of the 500/month quota.

## Prototype 2 — "MCP" (Group 3) — `prototypes/mcp/`
**Key risk (deferred from 1.2):** the *form* a file takes between Cowork and the MCP server, in both directions.

**Brainstorm → filter:**
| Direction | Option | Notes |
|---|---|---|
| Agent → server | `file_path` (server reads local disk) | Cheap for big files; only works if the file exists on this computer at a path the server can read |
| Agent → server | `content_base64` in the tool call | Works for files that only exist in the conversation; ~33% overhead, costly for large files; the agent must have the bytes, not just "see" the image |
| Server → agent | MCP `image` block | Model can see the image |
| Server → agent | MCP embedded `resource` (blob) | Client support for non-image files unknown |
| Server → agent | Save to `~/Downloads/Pushbullet` + return path | Always works on disk; agent/user can attach from there |
→ The prototype implements **all** of them; Cowork testing decides which survive.

**Solution:** TypeScript MCP server (SDK v2 `@modelcontextprotocol/server` 2.5.0, Zod 4), stdio transport, reuses Prototype 1's `pushbullet.ts` unchanged. Tools: `pushbullet_push_text`, `pushbullet_push_link`, `pushbullet_push_file` (path *or* base64), `pushbullet_list_pushes` (days ≤ 30, type, limit/offset, shows ids), `pushbullet_get_latest` (type, delivery = inline | save | both).

### Prototype 2 tests
| # | Check | Result |
|---|---|---|
| M1 | Server starts over stdio; 5 tools listed; typecheck clean | ✅ |
| M2 | List last 30 days / by type, with ids and pagination hint | ✅ |
| M3 | Get latest text / link → text | ✅ |
| M4 | Get latest image → inline `image` block + saved file | ✅ |
| M5 | Get latest file (PDF) → embedded `resource` + saved file | ✅ |
| M6 | Invalid inputs → readable tool errors (days > 30, no file, relative path) | ✅ |
| C1 | Cowork lists the tools | ✅ (2026-12-09, run by me in Cowork) |
| C2 | Cowork: "send this text to my devices" | ✅ (2026-12-09, run by me in Cowork) |
| C3 | Cowork: push a PDF attached to the conversation — which input mode does the agent use, does it work? | ✅ (2026-12-09, run by me in Cowork) |
| C4 | Cowork: push an image attached to the conversation | ✅ (2026-12-09, run by me in Cowork) |
| C5 | Cowork: "get my last image" — does the agent see it / is it in the conversation? | ✅ (2026-12-09, run by me in Cowork) |
| C6 | Cowork: "get my last PDF" — does the embedded resource work, or only the saved path? | ✅ (2026-12-09, run by me in Cowork) |
| C7 | Cowork: "list my pushes from the last week" | ✅ (2026-12-09, run by me in Cowork) |

### Prototype 2 — findings (2026-12-09)
- C1–C7 all passed in Claude Cowork: tools listed, text/PDF/image pushed from the conversation, latest image and PDF pulled into the conversation, list works.
- Server is registered in `claude_desktop_config.json` with the token in its `env` block (Desktop doesn't load `~/.zshrc`).
- **C3/C4 input mode:** the agent used `file_path`. It knew the file name from the attachment, but **I had to tell it which directory the file was in** (friction). `content_base64` was not used.
- **C6 output form:** the agent read the PDF from the **embedded resource** in the tool result (the saved copy was not needed).

### Decisions after Prototype 2 (2026-12-09)
- **File lookup:** a bare file name (e.g. `ticket.pdf`) is searched for in a configured list of folders (env var), default Downloads, Desktop, Documents. Not found / ambiguous → error that lets the agent recover. *New mechanism — not prototyped; verified by tests during implementation.*
- **Base64 input:** kept as a fallback for content that isn't on disk yet.
- **Pulled files:** default is inline only; saving to disk is on request, and automatic when the file is too large to embed.
- **Default search folders confirmed:** in C3/C4 the files were in `~/Downloads` (one test) and `~/Documents` (the other) — both covered by the defaults.
- **Ambiguous file name:** the agent must ask me which file; the server never guesses.

# Phase 5 — Implementation (2026-12-09)
Built per `SPEC.md` at the repo root: `src/pushbullet.ts`, `src/files.ts`, `src/index.ts`, `scripts/smoke.ts`, `test/*.test.ts`, `README.md`. Prototypes left untouched in `prototypes/`.

**Verification during implementation**
- `tsc --noEmit` clean.
- 26 unit tests pass (`npm test`), no network — includes F1–F5 logic, and fetch-mocked connector tests.
- Read-only smoke test against my real account passes (tools listed; list/get for all types; image inline; PDF embedded; F5 default saves nothing; `delivery=save` writes one file; F2/F3 errors; validation errors).

**Deviations / additions vs. spec (logged per method)**
- Formatting helpers (`fmtDate`, `fmtSize`) live in `src/files.ts` (spec didn't place them) — no extra file.
- `file_path` also accepts `~/…` paths (expanded to home). Small addition.
- `list_pushes` with an `offset` past the end returns a clear message instead of an empty list.
- File search does not follow symlinked folders (avoids loops) and matches the file name exactly (case-sensitive).
- MIME guessing moved fully to the MCP layer (`files.ts`, per spec §8.1); the connector's `pushFile` now requires `fileType`.
- **Gap closed:** E15 exclusion (incoming/outgoing pushes filtered out), untestable on my account, is now covered by a mocked unit test.
- Not yet run: `SMOKE_PUSH=1` (5 real pushes incl. an 11 MB file for F4 end-to-end) and Cowork C1–C7 against the final server → Phase 6.

# Phase 6 — Insights and Feedback

## Automated acceptance (2026-12-09, final server)
| Test | Result |
|---|---|
| Unit tests (26) incl. T1/T2, upload field `file` + no token, E15 exclusion, F1–F5 logic | ✅ |
| Smoke, read-only: M1–M6, F2, F3, F5, `delivery=save` | ✅ |
| Smoke, `SMOKE_PUSH=1`: push text, link | ✅ |
| F1 — `.md` pushed by bare file name found in a configured folder | ✅ |
| Image pushed via `content_base64` | ✅ |
| F4 — 11 MB file pushed, then pulled → "Too large to include inline; saved to …", no inline block | ✅ |
| Total pushes used by Phase 6 smoke: 5 | — |

## Manual acceptance in Cowork (2026-12-09, final server) — ✅ all passed
- C1–C7 re-run ✅ — incl. C3/C4 pushing an attachment by bare file name with no folder hint (fixes the prototype friction), C5/C6 inline pull with nothing saved.
- F2 ✅ — a file name present in two folders → the agent asked me which one.
- Desired Outcome ✅ — pushes visible on all devices within 10 s; "last image" lands in the conversation; 30-day list shows date, type, descriptor.

# Future Work

## Review of [DEFERRED] items
| Item | Status now | Reason |
|---|---|---|
| D1 Retention | Closed | Still true: never needed an expired file. |
| D2 Delivery latency | **Closed — validated** | Cowork tests: pushes reached all devices within 10 s. |
| D3 Rate limits | Stays deferred | Low volume; 429/quota errors are surfaced clearly (unit-tested). |
| D4 File size pre-check | **Closed — implemented** | Server rejects files > 25 MB locally before uploading. |
| D6 Cloudflare deployment | → **FW1** | Still wanted "down the line". |
| D7 End-to-end encryption | Closed | Doesn't apply to pushes. |

## Action items
- **FW1 — Deploy to Cloudflare (remote MCP).** Context: the API connector already uses only web-standard APIs (K8), so it runs on Workers unchanged. Needed: Streamable HTTP transport (SDK `createMcpHandler`, `export default` on Workers); **authentication in front of the server** (the token has full account access — e.g. Cloudflare Access or OAuth); token as a Worker secret. Behavior changes: `file_path` lookup and saving to disk don't exist remotely → files go in via `content_base64` only and come out inline only; re-test whether Cowork can pass attachments that way (prototype showed the agent prefers paths). Unlocks FW6.
- **FW2 — Move the token out of plain text.** Today it sits in `claude_desktop_config.json`. Option: a launcher that reads it from the macOS Keychain (`security find-generic-password`) and starts the server. Low effort.
- **FW3 — Pull a specific push by id.** Open question from Phase 2, never decided: the list shows ids, but only the *latest* push can be pulled. Add `pushbullet_get_push(id)` if I find myself wanting an older item.
- ~~**FW4 — Version control.**~~ **Done 2026-12-09:** private repo https://github.com/salej1/pushbullet-mcp (`main`). Scanned before commit: no token, no real file URLs, no personal push content.
- **FW5 — Housekeeping.** Decide whether `prototypes/` stays as reference or is removed; delete test pushes ("MCP test", "MCP smoke", the 11 MB `.bin`) from Pushbullet.
- **FW6 — Other clients (Gemini, ChatGPT).** Narrowed out in Pre-work. They need a remote MCP server → depends on FW1.
- **FW7 — Watch for friction (no action yet).** File-name matching is exact/case-sensitive; base64 input is unused so far. Revisit only if either causes a problem.

## Status (2026-12-09)
X Workflow complete for v1. Future Work items FW1–FW7 are parked here; to be picked up later.
