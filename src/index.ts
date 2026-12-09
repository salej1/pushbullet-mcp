#!/usr/bin/env node
/**
 * Pushbullet MCP server (SPEC §7). Local stdio transport.
 * stdout carries the MCP protocol — log only to stderr, and never log URLs or the token (K1, K2).
 *
 * Env: PUSHBULLET_ACCESS_TOKEN (required), PUSHBULLET_FILE_DIRS, PUSHBULLET_DOWNLOAD_DIR (SPEC §8.3).
 */
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import * as z from "zod/v4";
import {
  downloadDirFromEnv,
  FileInputError,
  fileDirsFromEnv,
  fmtDate,
  fmtSize,
  guessMimeType,
  MAX_UPLOAD_BYTES,
  planDelivery,
  resolveFilePath,
  savedFileName,
  saveFile,
} from "./files.ts";
import { PushbulletClient, RESOURCE_TYPES, resourceType, type Push } from "./pushbullet.ts";

const LIST_BODY_CHARS = 80;

let pb: PushbulletClient;
try {
  pb = PushbulletClient.fromEnv();
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}
const FILE_DIRS = fileDirsFromEnv();
const DOWNLOAD_DIR = downloadDirFromEnv();

// ---------- formatting ----------

function descriptor(p: Push): string {
  switch (resourceType(p)) {
    case "image":
    case "file":
      return p.file_name ?? "(unnamed file)";
    case "link":
      return p.title || p.url || "(link)";
    case "text": {
      const t = [p.title, p.body].filter(Boolean).join(" — ").replace(/\s+/g, " ");
      return t.length > LIST_BODY_CHARS ? t.slice(0, LIST_BODY_CHARS) + "…" : t;
    }
  }
}

const listLine = (p: Push) => `- ${fmtDate(p.created)} · ${resourceType(p)} · ${descriptor(p)} (id: ${p.iden})`;
const noneFound = (type: string | undefined, days: number) => `No ${type ? `${type} ` : ""}pushes found in the last ${days} days.`;

type Block =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string }
  | { type: "resource"; resource: { uri: string; mimeType: string; blob: string } };

const typeSchema = z.enum(RESOURCE_TYPES);
const pushAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true };

// ---------- server ----------

function createServer(): McpServer {
  const server = new McpServer({ name: "pushbullet-mcp-server", version: "1.0.0" });

  server.registerTool(
    "pushbullet_push_text",
    {
      title: "Push text to my devices",
      description:
        "Send a piece of text (a note) to all of the user's Pushbullet devices (phone and laptops). " +
        "Use for snippets like an account number, an address, or a message. For URLs use pushbullet_push_link; for files use pushbullet_push_file.",
      inputSchema: z.strictObject({
        text: z.string().min(1).describe("The text to send"),
        title: z.string().optional().describe("Optional short title shown in the notification"),
      }),
      annotations: pushAnnotations,
    },
    async ({ text, title }, ctx) => {
      const p = await pb.pushNote(text, title, ctx.mcpReq.signal);
      return { content: [{ type: "text", text: `Sent text to all devices (id: ${p.iden}).` }] };
    },
  );

  server.registerTool(
    "pushbullet_push_link",
    {
      title: "Push a link to my devices",
      description: "Send a URL to all of the user's Pushbullet devices, with an optional title and message.",
      inputSchema: z.strictObject({
        url: z.url().describe("The URL to send, e.g. https://example.com/ticket"),
        title: z.string().optional().describe("Optional title, e.g. 'Flight ticket'"),
        body: z.string().optional().describe("Optional message shown with the link"),
      }),
      annotations: pushAnnotations,
    },
    async ({ url, title, body }, ctx) => {
      const p = await pb.pushLink(url, title, body, ctx.mcpReq.signal);
      return { content: [{ type: "text", text: `Sent link to all devices (id: ${p.iden}).` }] };
    },
  );

  server.registerTool(
    "pushbullet_push_file",
    {
      title: "Push a file or image to my devices",
      description:
        "Send a file (PDF, image, Markdown, text, etc.) to all of the user's Pushbullet devices; images show a preview. Max 25 MB.\n" +
        "Provide EXACTLY ONE of:\n" +
        "- file_path: an absolute path, OR just the file name (e.g. the name of a file attached to the conversation, like 'ticket.pdf') — " +
        `the server then searches the user's folders (${FILE_DIRS.join(", ")}). If several files match, the error lists them: ask the user which one, then retry with its absolute path.\n` +
        "- content_base64: the file's bytes base64-encoded, for small content that isn't saved on disk (requires file_name).",
      inputSchema: z.strictObject({
        file_path: z.string().min(1).optional()
          .describe("Absolute path (e.g. /Users/me/Documents/ticket.pdf) or a bare file name to search for (e.g. ticket.pdf)"),
        content_base64: z.string().min(1).optional().describe("File content encoded as base64 (alternative to file_path)"),
        file_name: z.string().min(1).optional()
          .describe("File name shown on the devices, e.g. 'ticket.pdf'. Required with content_base64; defaults to the file's own name"),
        mime_type: z.string().optional().describe("MIME type, e.g. 'application/pdf'. Inferred from the file name if omitted"),
        body: z.string().optional().describe("Optional message shown with the file"),
      }),
      annotations: pushAnnotations,
    },
    async ({ file_path, content_base64, file_name, mime_type, body }, ctx) => {
      if (!!file_path === !!content_base64) throw new FileInputError("Provide exactly one of file_path or content_base64.");

      let data: Uint8Array;
      let name: string;
      if (file_path) {
        const resolved = await resolveFilePath(file_path, FILE_DIRS);
        data = new Uint8Array(await readFile(resolved.path));
        name = file_name || basename(resolved.path);
      } else {
        if (!file_name) throw new FileInputError("file_name is required with content_base64.");
        data = new Uint8Array(Buffer.from(content_base64!, "base64"));
        if (data.byteLength === 0) throw new FileInputError("content_base64 decoded to 0 bytes; check the encoding.");
        if (data.byteLength > MAX_UPLOAD_BYTES) {
          throw new FileInputError(`"${file_name}" is ${fmtSize(data.byteLength)}; Pushbullet's limit is 25 MB.`);
        }
        name = file_name;
      }

      const p = await pb.pushFile({ data, fileName: name, fileType: mime_type || guessMimeType(name), body }, ctx.mcpReq.signal);
      return {
        content: [{
          type: "text",
          text: `Sent ${resourceType(p)} "${p.file_name}" (${p.file_type}, ${fmtSize(data.byteLength)}) to all devices (id: ${p.iden}).`,
        }],
      };
    },
  );

  server.registerTool(
    "pushbullet_list_pushes",
    {
      title: "List my recent pushes",
      description:
        "List the user's own Pushbullet pushes from the last N days (max 30), newest first: date, type (text|link|image|file), " +
        "and a short descriptor (file name, link title or URL, or the first 80 characters of text). " +
        "Use pushbullet_get_latest to bring an item's content into the conversation.",
      inputSchema: z.strictObject({
        days: z.number().int().min(1).max(30).default(30).describe("How many days back to look (1–30)"),
        type: typeSchema.optional().describe("Only this type: text, link, image, or file"),
        limit: z.number().int().min(1).max(200).default(50).describe("Max items to return"),
        offset: z.number().int().min(0).default(0).describe("Items to skip, for pagination"),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ days, type, limit, offset }, ctx) => {
      const all = await pb.list({ days, type, signal: ctx.mcpReq.signal });
      if (all.length === 0) return { content: [{ type: "text", text: noneFound(type, days) }] };
      const page = all.slice(offset, offset + limit);
      if (page.length === 0) {
        return { content: [{ type: "text", text: `Only ${all.length} pushes exist; offset ${offset} is past the end.` }] };
      }
      const lines = [
        `${all.length} ${type ? `${type} ` : ""}pushes in the last ${days} days (showing ${offset + 1}–${offset + page.length}):`,
        ...page.map(listLine),
      ];
      if (offset + page.length < all.length) lines.push(`More: call again with offset=${offset + page.length}.`);
      return { content: [{ type: "text", text: lines.join("\n") }] };
    },
  );

  server.registerTool(
    "pushbullet_get_latest",
    {
      title: "Get my latest push",
      description:
        "Bring the user's most recent Pushbullet push (optionally of a given type) from the last 30 days into the conversation. " +
        "Text and links are returned as text. Images are returned as an image you can see; other files (e.g. PDFs) as an embedded file you can read. " +
        `Files too large to embed are saved to ${DOWNLOAD_DIR} and the path is returned. ` +
        "Examples: 'get the last image from Pushbullet' -> type='image'; 'what did I last push?' -> no type.",
      inputSchema: z.strictObject({
        type: typeSchema.optional().describe("text, link, image, or file. Omit for the latest push of any type"),
        delivery: z.enum(["inline", "save", "both"]).default("inline")
          .describe("For files/images: 'inline' (default) returns the content in the result; 'save' writes it to the download folder; 'both' does both"),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ type, delivery }, ctx) => {
      const signal = ctx.mcpReq.signal;
      const p = await pb.last({ type, signal });
      if (!p) return { content: [{ type: "text", text: noneFound(type, 30) }] };

      const kind = resourceType(p);
      const header = `${kind} · ${fmtDate(p.created)} · id: ${p.iden}`;
      if (kind === "text") {
        return { content: [{ type: "text", text: `${header}\n\n${p.title ? `${p.title}\n` : ""}${p.body ?? ""}` }] };
      }
      if (kind === "link") {
        return { content: [{ type: "text", text: [header, "", p.title, p.url, p.body].filter((x) => x !== undefined).join("\n").trim() }] };
      }

      const f = await pb.download(p, signal);
      const size = f.data.byteLength;
      const plan = planDelivery(kind, size, delivery);
      const notes = [`${header}\nFile: ${f.fileName} (${f.fileType}, ${fmtSize(size)})`];
      const blocks: Block[] = [];

      if (plan.save) {
        const out = await saveFile(DOWNLOAD_DIR, savedFileName(p.created, f.fileName), f.data);
        notes.push(plan.autoSaved ? `Too large to include inline; saved to: ${out}` : `Saved to: ${out}`);
      }
      if (plan.inline) {
        const b64 = Buffer.from(f.data).toString("base64");
        if (kind === "image") {
          blocks.push({ type: "image", data: b64, mimeType: f.fileType });
        } else {
          // Opaque URI — never the public file_url (K2).
          blocks.push({ type: "resource", resource: { uri: `pushbullet://push/${p.iden}/${encodeURIComponent(f.fileName)}`, mimeType: f.fileType, blob: b64 } });
        }
      }
      return { content: [{ type: "text", text: notes.join("\n") }, ...blocks] };
    },
  );

  return server;
}

serveStdio(createServer);
console.error(`pushbullet-mcp-server running on stdio; file search: ${FILE_DIRS.join(", ")}; downloads: ${DOWNLOAD_DIR}`);
