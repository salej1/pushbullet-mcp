# Pushbullet MCP Server — Specification

> Source of truth for implementation (Phase 5). Derived from `journal.md` (Phases 1–3). Item ids (E#, A#, D#) refer to the journal.

## 1. Problem
I can't move resources (text, links, files, images) between an AI agent conversation (Claude Cowork) and my Pushbullet account. Today I download, copy/paste and re-send them by hand.

## 2. Background
- I use Pushbullet to share content (tickets, QR codes, receipts, photos, PDFs, account numbers, links) between my phone, work laptop and personal laptop.
- Pushbullet has a REST API (`https://api.pushbullet.com/v2`) authenticated by an access token with full account access.
- Two prototypes validated the approach (journal, Phase 3): an API connector tested against the real API (T1–T10), and an MCP server tested locally (M1–M6) and in Cowork (C1–C7).

## 3. Conditions & Constraints
| # | Condition |
|---|---|
| K1 | Token only in env var `PUSHBULLET_ACCESS_TOKEN`; never in code, logs, or tool output. |
| K2 | `file_url` / `upload_url` are public capability URLs (A10): never logged or shown in tool output. |
| K3 | Personal use; runs locally (stdio) in Claude Desktop / Cowork. Cloudflare deployment is future work. |
| K4 | API scope: pushes, upload-request, file download only. |
| K5 | Every push targets all my devices (no target parameter). |
| K6 | Pulls include only my own (`direction = "self"`), active pushes from the last 30 days. |
| K7 | Accepted limits: 500 pushes/month (free tier), 25 MiB per file, no published retention policy. |
| K8 | Runtime: Node ≥ 24; runtime code uses only web-standard APIs (`fetch`, `FormData`, `Blob`) plus `node:fs`/`node:path`/`node:os` in the MCP layer. |

## 4. Solution Proposal
A local MCP server (TypeScript, MCP TypeScript SDK v2) exposing five tools to the agent. It is built in two layers, matching the prototypes:
1. **API connector** (`src/pushbullet.ts`) — the only code that talks to Pushbullet. Zero dependencies.
2. **MCP layer** (`src/index.ts` + `src/files.ts`) — tool definitions, file input/output, formatting.

## 5. Theory of Operation
**Push (conversation → devices):** the agent calls a push tool → the MCP layer resolves the input (text, URL, or file from a path/name/base64) → the connector creates the push (files: upload-request → multipart upload with field `file` → file push) → Pushbullet delivers it to all devices.

**Pull (Pushbullet → conversation):** the agent calls list/get → the connector pages through `GET /v2/pushes` (`active=true`, `modified_after = now − 30 d`, `cursor`), filters by `created`, `direction = "self"`, and type → the MCP layer formats a list, or downloads the file (no token) and returns it inline (`image` block for images, embedded `resource` for other files) so the agent can use it in the conversation.

**Type mapping:** `note` → text · `link` → link · `file` with `file_type` `image/*` → image · other `file` → file.

## 6. Diagrams
```mermaid
flowchart LR
  U[Me] -->|instruction| A[Agent in Cowork]
  A <-->|MCP stdio| S[pushbullet-mcp-server]
  E[(PUSHBULLET_ACCESS_TOKEN)] --> S
  FS[(Local folders)] -->|read file to push| S
  S -->|save on request| DL[(Download folder)]
  S <-->|HTTPS + Access-Token| API[Pushbullet API]
  S -->|multipart, no token| UP[upload_url]
  S -->|GET, no token| F[file_url]
  API --> D[My phone + laptops]
```

## 7. Functional Spec

### 7.1 Tools
| Tool | Input | Behavior | Output |
|---|---|---|---|
| `pushbullet_push_text` | `text` (req), `title?` | Note push to all devices | "Sent text to all devices (id: …)" |
| `pushbullet_push_link` | `url` (req, valid URL), `title?`, `body?` | Link push to all devices | "Sent link to all devices (id: …)" |
| `pushbullet_push_file` | exactly one of `file_path` / `content_base64`; `file_name?` (req with base64), `mime_type?`, `body?` | See 7.2 for resolving `file_path`. Upload + file push. Images get previews on devices. | "Sent image/file "name" (type, size) to all devices (id: …)" |
| `pushbullet_list_pushes` | `days` 1–30 (default 30), `type?` (text\|link\|image\|file), `limit` 1–200 (default 50), `offset` (default 0) | My pushes, newest first | One line per push: `YYYY-MM-DD HH:MM · type · descriptor (id: …)`; descriptor = file name \| link title or URL \| first 80 chars of text. Ends with "More: call again with offset=N" when truncated. |
| `pushbullet_get_latest` | `type?`, `delivery` = `inline` (default) \| `save` \| `both` | Newest of my pushes (optionally of a type) in the last 30 days | Text: title + body. Link: title + URL + body. Image/file: see 7.3. |

Annotations: push tools `readOnlyHint=false, idempotentHint=false`; list `readOnlyHint=true, idempotentHint=true`; get_latest `readOnlyHint=false` (may write a file), `idempotentHint=true`. All `openWorldHint=true`, `destructiveHint=false`.

### 7.2 Resolving `file_path` (push)
1. **Absolute path** → use it directly.
2. **Bare file name** (no `/`) → search the folders in `PUSHBULLET_FILE_DIRS` (colon-separated; default `~/Downloads:~/Desktop:~/Documents` — Downloads and Documents are where my Cowork attachments were found in C3/C4), each up to **3 levels deep**, skipping hidden folders and `node_modules`.
   - Exactly one match → use it.
   - Several matches → **do not guess.** Return an error listing up to 5 matching absolute paths (with modification date and size) and instructing the agent to ask me which file I mean, then call again with the chosen absolute `file_path`.
   - No match → error: "Couldn't find "<name>" in <folders>. Pass an absolute file_path, or send the content with content_base64."
3. **Relative path with `/`** → error asking for an absolute path or bare file name.
4. Not a regular file, or > 25 MiB → error stating the problem.

### 7.3 Returning pulled files
- `inline` (default): images ≤ 5 MiB → MCP `image` block; other files ≤ 10 MiB → embedded `resource` (`uri = pushbullet://push/<id>/<file_name>`, never the `file_url`).
- If the file exceeds the inline limit → it is **saved automatically** and the result says so.
- `save` / `both`: write to `PUSHBULLET_DOWNLOAD_DIR` (default `~/Downloads/Pushbullet`) as `YYYY-MM-DD-HH-MM_<sanitized name>`; return the absolute path.
- Always include a text block: type, date, id, file name, MIME type, size.

### 7.4 Errors (returned as tool errors the agent can read)
| Situation | Message |
|---|---|
| Token missing at startup | Server exits: "PUSHBULLET_ACCESS_TOKEN is not set" |
| 401 | "Pushbullet rejected the access token (401). Check PUSHBULLET_ACCESS_TOKEN." |
| 429 / quota | "Pushbullet rate limit or monthly quota reached (429): …" |
| Other non-2xx | "<operation> failed (HTTP n): <Pushbullet message>" — no URLs |
| Network / timeout (30 s) | "Network error … / Pushbullet did not respond within 30 s. Try again." |
| No matching push | "No <type> pushes found in the last 30 days." |
| Invalid input | SDK validation error (e.g. days > 30) or the 7.2 messages |

## 8. Technical Spec

### 8.1 Project layout (repo root; prototypes stay in `prototypes/` for reference)
```
package.json          name pushbullet-mcp-server, type module, bin → src/index.ts
tsconfig.json         noEmit, allowImportingTsExtensions, erasableSyntaxOnly, strict
src/pushbullet.ts     API connector (from prototypes/api-connector, + AbortSignal/timeout)
src/files.ts          file resolution (7.2), save (7.3), MIME guess
src/index.ts          MCP server, 5 tools, stdio
scripts/smoke.ts      self-check client (read-only; SMOKE_PUSH=1 to push)
test/*.test.ts        unit tests (node:test) for files.ts and type mapping
README.md             setup + Claude Desktop config
```
Runs with `node src/index.ts` (Node 24 strips types natively — no build step).

### 8.2 Dependencies
Runtime: `@modelcontextprotocol/server` ^2.5.0, `zod` ^4.2.0. Dev: `@modelcontextprotocol/client` ^2.5.0, `typescript` ^5.9, `@types/node` ^24.

### 8.3 Environment
| Var | Required | Default |
|---|---|---|
| `PUSHBULLET_ACCESS_TOKEN` | yes | — |
| `PUSHBULLET_FILE_DIRS` | no | `~/Downloads:~/Desktop:~/Documents` |
| `PUSHBULLET_DOWNLOAD_DIR` | no | `~/Downloads/Pushbullet` |

### 8.4 API calls (connector)
| Purpose | Call |
|---|---|
| Create push | `POST /v2/pushes` JSON: `type` + fields per type; no target |
| Upload slot | `POST /v2/upload-request` JSON `{file_name, file_type}` → `{file_name, file_type, file_url, upload_url}` |
| Upload | `POST upload_url` multipart, single field `file`; expect 2xx (204); **no token** |
| List | `GET /v2/pushes?active=true&modified_after=<s>&limit=500[&cursor=]` — follow `cursor` |
| Download | `GET file_url`; **no token** |
All `api.pushbullet.com` calls send `Access-Token`; every request has a 30 s timeout and honors the MCP cancellation signal.

### 8.5 Claude Desktop config
```json
"pushbullet": {
  "command": "/Users/sergio/.nvm/versions/node/v24.22.1/bin/node",
  "args": ["/Users/sergio/git/pushbullet-mcp/src/index.ts"],
  "env": { "PUSHBULLET_ACCESS_TOKEN": "…" }
}
```

### 8.6 Acceptance tests (Phase 6)
- Re-run T1–T10 (connector), M1–M6 (smoke), C1–C7 (Cowork) against the final server.
- New: **F1** bare file name found in a default folder; **F2** ambiguous name → error listing paths; in Cowork the agent asks me which file before retrying; **F3** name not found → recoverable error; **F4** large file (> 10 MiB) pulled → auto-saved, path returned; **F5** `delivery=inline` default returns no saved file.
- Desired Outcome checks (journal): push of text/file/image/link visible on all devices within 10 s; "last image" lands in the conversation; 30-day list shows date, type, descriptor.
