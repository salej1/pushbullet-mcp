#!/usr/bin/env node
/**
 * Prototype 2 — "MCP" (Group 3: E12–E14) on top of Prototype 1 (API connector).
 * Local stdio MCP server. Never write to stdout except via the SDK (it carries the protocol).
 *
 * Env:
 *   PUSHBULLET_ACCESS_TOKEN   required (E1)
 *   PUSHBULLET_DOWNLOAD_DIR   where pulled files are saved (default ~/Downloads/Pushbullet)
 */
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import * as z from "zod/v4";
import {
  PushbulletClient,
  RESOURCE_TYPES,
  resourceType,
  type Push,
} from "../../api-connector/pushbullet.ts";

const MAX_UPLOAD_BYTES = 25 * 1024 * 1024; // Pushbullet max_upload_size (A12)
const INLINE_IMAGE_MAX_BYTES = 5 * 1024 * 1024; // larger images are saved to disk only
const INLINE_FILE_MAX_BYTES = 10 * 1024 * 1024; // larger files are saved to disk only
const LIST_BODY_CHARS = 80; // E14

const DOWNLOAD_DIR = process.env.PUSHBULLET_DOWNLOAD_DIR || join(homedir(), "Downloads", "Pushbullet");

// E1: fail fast at startup if the token is missing.
let pb: PushbulletClient;
try {
  pb = PushbulletClient.fromEnv();
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}

// ---------- formatting (E14) ----------

function fmtDate(ts: number): string {
  const d = new Date(ts * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function fmtSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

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

function safeFileName(p: Push, name: string): string {
  const clean = basename(name).replace(/[^\w.\- ]+/g, "_") || "file";
  return `${fmtDate(p.created).replace(/[: ]/g, "-")}_${clean}`;
}

// ---------- server ----------

const typeSchema = z.enum(RESOURCE_TYPES as ["text", "link", "image", "file"]);

function createServer(): McpServer {
  const server = new McpServer({ name: "pushbullet-mcp-server", version: "0.1.0-prototype" });

  // E4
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
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async ({ text, title }) => {
      const p = await pb.pushNote(text, title);
      return { content: [{ type: "text", text: `Sent text to all devices (id: ${p.iden}).` }] };
    },
  );

  // E5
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
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async ({ url, title, body }) => {
      const p = await pb.pushLink(url, title, body);
      return { content: [{ type: "text", text: `Sent link to all devices (id: ${p.iden}).` }] };
    },
  );

  // E6/E7 + E12 — accepts a file either by local path or as base64 content (prototype tests both).
  server.registerTool(
    "pushbullet_push_file",
    {
      title: "Push a file or image to my devices",
      description:
        "Send a file (PDF, image, Markdown, text, etc.) to all of the user's Pushbullet devices. Images show a preview on the devices. " +
        "Provide EXACTLY ONE of: file_path (absolute path to a file on this computer — preferred, works for large files) " +
        "or content_base64 (the file's bytes, base64-encoded — for small files that only exist in the conversation; requires file_name). " +
        "Max 25 MB.",
      inputSchema: z.strictObject({
        file_path: z.string().optional().describe("Absolute path to a local file, e.g. /Users/me/Documents/ticket.pdf"),
        content_base64: z.string().optional().describe("File content encoded as base64 (alternative to file_path)"),
        file_name: z.string().optional().describe("File name shown on devices, e.g. 'ticket.pdf'. Required with content_base64; defaults to the path's name"),
        mime_type: z.string().optional().describe("MIME type, e.g. 'application/pdf'. Inferred from the file name if omitted"),
        body: z.string().optional().describe("Optional message shown with the file"),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async ({ file_path, content_base64, file_name, mime_type, body }) => {
      if (!!file_path === !!content_base64) {
        throw new Error("Provide exactly one of file_path or content_base64.");
      }
      let data: Uint8Array;
      let name: string;
      let source: string;
      if (file_path) {
        if (!isAbsolute(file_path)) throw new Error(`file_path must be absolute, got "${file_path}".`);
        const st = await stat(file_path).catch(() => null);
        if (!st || !st.isFile()) {
          throw new Error(`No file at "${file_path}" is readable from the MCP server. If the file only exists in the conversation, send it with content_base64 instead.`);
        }
        if (st.size > MAX_UPLOAD_BYTES) throw new Error(`File is ${fmtSize(st.size)}; Pushbullet's limit is 25 MB.`);
        data = new Uint8Array(await readFile(file_path));
        name = file_name || basename(file_path);
        source = "path";
      } else {
        if (!file_name) throw new Error("file_name is required with content_base64.");
        data = new Uint8Array(Buffer.from(content_base64!, "base64"));
        if (data.byteLength === 0) throw new Error("content_base64 decoded to 0 bytes; check the encoding.");
        if (data.byteLength > MAX_UPLOAD_BYTES) throw new Error(`File is ${fmtSize(data.byteLength)}; Pushbullet's limit is 25 MB.`);
        name = file_name;
        source = "base64";
      }
      console.error(`[push_file] source=${source} name=${name} size=${data.byteLength}`); // stderr; no URLs (E3)
      const p = await pb.pushFile({ data, fileName: name, fileType: mime_type, body });
      return {
        content: [{ type: "text", text: `Sent ${resourceType(p)} "${p.file_name}" (${p.file_type}, ${fmtSize(data.byteLength)}) to all devices (id: ${p.iden}).` }],
      };
    },
  );

  // E10 + E14 + E15
  server.registerTool(
    "pushbullet_list_pushes",
    {
      title: "List my recent pushes",
      description:
        "List the user's own Pushbullet pushes from the last N days (max 30), newest first: date, type (text|link|image|file), " +
        "and a short descriptor (file name, link title, or the first 80 characters of text). " +
        "Use pushbullet_get_latest to bring an item's content into the conversation.",
      inputSchema: z.strictObject({
        days: z.number().int().min(1).max(30).default(30).describe("How many days back to look (1–30)"),
        type: typeSchema.optional().describe("Only this type: text, link, image, or file"),
        limit: z.number().int().min(1).max(200).default(50).describe("Max items to return"),
        offset: z.number().int().min(0).default(0).describe("Items to skip, for pagination"),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ days, type, limit, offset }) => {
      const all = await pb.list({ days, type });
      const page = all.slice(offset, offset + limit);
      if (all.length === 0) {
        return { content: [{ type: "text", text: `No ${type ?? ""} pushes in the last ${days} days.`.replace("  ", " ") }] };
      }
      const lines = [`${all.length} ${type ?? ""} pushes in the last ${days} days (showing ${offset + 1}–${offset + page.length}):`.replace("  ", " "), ...page.map(listLine)];
      if (offset + page.length < all.length) lines.push(`More: call again with offset=${offset + page.length}.`);
      return { content: [{ type: "text", text: lines.join("\n") }] };
    },
  );

  // E8/E9 + E11 + E13 — returns content in several forms (prototype tests which ones Cowork can use).
  server.registerTool(
    "pushbullet_get_latest",
    {
      title: "Get my latest push",
      description:
        "Bring the user's most recent Pushbullet push (optionally of a given type) into the conversation. " +
        "Text and links are returned as text. Images are returned as an image you can see; other files are returned as an embedded file. " +
        "Files are also saved to the user's download folder and the local path is returned. " +
        "Examples: 'get the last image from Pushbullet' -> type='image'; 'what did I last push?' -> no type.",
      inputSchema: z.strictObject({
        type: typeSchema.optional().describe("text, link, image, or file. Omit for the latest push of any type"),
        delivery: z.enum(["inline", "save", "both"]).default("both")
          .describe("For files/images: 'inline' returns the content in the result, 'save' writes it to the download folder, 'both' does both"),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ type, delivery }) => {
      const p = await pb.last({ type });
      if (!p) return { content: [{ type: "text", text: `No ${type ?? ""} pushes found in the last 30 days.`.replace("  ", " ") }] };

      const kind = resourceType(p);
      const header = `${kind} · ${fmtDate(p.created)} · id: ${p.iden}`;
      if (kind === "text") {
        return { content: [{ type: "text", text: `${header}\n\n${p.title ? `${p.title}\n` : ""}${p.body ?? ""}` }] };
      }
      if (kind === "link") {
        return { content: [{ type: "text", text: `${header}\n\n${p.title ?? ""}\n${p.url}\n${p.body ?? ""}`.trim() }] };
      }

      const f = await pb.download(p);
      const notes: string[] = [`${header}\nFile: ${f.fileName} (${f.fileType}, ${fmtSize(f.data.byteLength)})`];
      const blocks: Array<
        | { type: "text"; text: string }
        | { type: "image"; data: string; mimeType: string }
        | { type: "resource"; resource: { uri: string; mimeType: string; blob: string } }
      > = [];

      if (delivery !== "inline") {
        await mkdir(DOWNLOAD_DIR, { recursive: true });
        const out = join(DOWNLOAD_DIR, safeFileName(p, f.fileName));
        await writeFile(out, f.data);
        notes.push(`Saved to: ${out}`);
      }
      if (delivery !== "save") {
        const b64 = Buffer.from(f.data).toString("base64");
        if (kind === "image" && f.data.byteLength <= INLINE_IMAGE_MAX_BYTES) {
          blocks.push({ type: "image", data: b64, mimeType: f.fileType });
          notes.push("Image included inline.");
        } else if (kind === "file" && f.data.byteLength <= INLINE_FILE_MAX_BYTES) {
          // URI is an opaque identifier — never the public file_url (E3).
          blocks.push({ type: "resource", resource: { uri: `pushbullet://push/${p.iden}/${encodeURIComponent(f.fileName)}`, mimeType: f.fileType, blob: b64 } });
          notes.push("File included inline as an embedded resource.");
        } else {
          notes.push("Too large to include inline; use the saved file.");
        }
      }
      return { content: [{ type: "text", text: notes.join("\n") }, ...blocks] };
    },
  );

  return server;
}

serveStdio(createServer);
console.error(`pushbullet-mcp-server (prototype) running on stdio; downloads → ${DOWNLOAD_DIR}`);
