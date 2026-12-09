# pushbullet-mcp-server

A local MCP server that lets an AI agent (e.g. Claude Cowork) **push** text, links, files and images to all your Pushbullet devices, and **pull** your recent pushes back into the conversation.

Design, constraints and decisions: [`SPEC.md`](SPEC.md) and [`journal.md`](journal.md).

## Tools
| Tool | What it does |
|---|---|
| `pushbullet_push_text` | Send a note to all devices |
| `pushbullet_push_link` | Send a URL to all devices |
| `pushbullet_push_file` | Send a file/image by absolute path, bare file name (searched in your folders), or base64 |
| `pushbullet_list_pushes` | List your own pushes from the last 1–30 days, optionally by type |
| `pushbullet_get_latest` | Bring your latest push (optionally by type) into the conversation — images inline, other files embedded |

## Requirements
- Node.js ≥ 24 (runs the TypeScript sources directly — no build step)
- A Pushbullet access token: Pushbullet → Settings → Account → *Create Access Token*

## Setup
```bash
npm install
npm test                 # unit tests (no network)
PUSHBULLET_ACCESS_TOKEN=… npm run smoke              # read-only check against your account
PUSHBULLET_ACCESS_TOKEN=… SMOKE_PUSH=1 npm run smoke # also sends 5 test pushes (incl. an 11 MB file)
```

## Claude Desktop / Cowork
Add to `~/Library/Application Support/Claude/claude_desktop_config.json`, then restart Claude Desktop:
```json
{
  "mcpServers": {
    "pushbullet": {
      "command": "/absolute/path/to/node",
      "args": ["/absolute/path/to/pushbullet-mcp/src/index.ts"],
      "env": { "PUSHBULLET_ACCESS_TOKEN": "your-token" }
    }
  }
}
```
Use the absolute path from `which node` — Claude Desktop doesn't load your shell profile.

## Configuration
| Env var | Default | Purpose |
|---|---|---|
| `PUSHBULLET_ACCESS_TOKEN` | — (required) | Pushbullet token. Has full account access: keep it out of code and logs. |
| `PUSHBULLET_FILE_DIRS` | `~/Downloads:~/Desktop:~/Documents` | Folders searched (3 levels deep) when the agent passes a bare file name |
| `PUSHBULLET_DOWNLOAD_DIR` | `~/Downloads/Pushbullet` | Where pulled files are saved (on request, or when too large to embed) |

## Notes
- Pushes always go to **all** your devices. Pulls only include your **own** pushes from the last 30 days.
- Pushbullet file links are public to anyone who has them; the server never logs or returns them.
- Free Pushbullet accounts are limited to 500 pushes/month and 25 MB per file.
