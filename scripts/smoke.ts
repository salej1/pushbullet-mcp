/**
 * Self-check against the real Pushbullet account: starts the server over stdio and calls its tools as Cowork would.
 * READ-ONLY by default. SMOKE_PUSH=1 also sends test pushes to all devices (uses quota):
 *   text, link, file by bare name (F1), image by base64, and an 11 MB file (F4).
 *   node scripts/smoke.ts
 */
import { strict as assert } from "node:assert";
import { randomBytes } from "node:crypto";
import { mkdtemp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/client/stdio";

type Block = { type: string; text?: string; data?: string; mimeType?: string; resource?: { mimeType?: string; blob?: string } };
type Result = { isError?: boolean; content: Block[] };
const b64bytes = (s = "") => Math.round((s.length * 3) / 4);
const summarize = (blocks: Block[]) =>
  blocks.map((b) =>
    b.type === "text" ? `text: ${b.text!.split("\n").join(" | ")}`
    : b.type === "image" ? `image: ${b.mimeType}, ${b64bytes(b.data)} bytes`
    : b.type === "resource" ? `resource: ${b.resource?.mimeType}, ${b64bytes(b.resource?.blob)} bytes`
    : b.type,
  );

const work = await mkdtemp(join(tmpdir(), "pb-smoke-"));
const dirA = join(work, "A");
const dirB = join(work, "B");
const downloads = join(work, "downloads");
await mkdir(dirA);
await mkdir(dirB);
await writeFile(join(dirA, "dup.txt"), "a");
await writeFile(join(dirB, "dup.txt"), "b");
const smokeTag = `pb-smoke-${Date.now()}`;
await writeFile(join(dirB, `${smokeTag}.md`), `# Pushbullet MCP smoke test\n\nFile pushed by bare name (F1).\n`);

const client = new Client({ name: "smoke-test", version: "1.0.0" });
await client.connect(
  new StdioClientTransport({
    command: process.execPath,
    args: ["src/index.ts"],
    env: {
      ...getDefaultEnvironment(),
      PUSHBULLET_ACCESS_TOKEN: process.env.PUSHBULLET_ACCESS_TOKEN ?? "",
      PUSHBULLET_FILE_DIRS: `${dirA}:${dirB}`,
      PUSHBULLET_DOWNLOAD_DIR: downloads,
    },
  }),
);

async function call(name: string, args: Record<string, unknown>): Promise<Result> {
  const r = (await client.callTool({ name, arguments: args })) as Result;
  console.log(`\n▶ ${name} ${JSON.stringify(args).slice(0, 100)}${r.isError ? "  [isError]" : ""}`);
  for (const line of summarize(r.content)) console.log(`   ${line.slice(0, 400)}`);
  return r;
}
const savedFiles = async () => (await readdir(downloads).catch(() => [] as string[])).length;

try {
  const { tools } = await client.listTools();
  console.log("tools:", tools.map((t) => t.name).join(", "));
  assert.deepEqual(tools.map((t) => t.name).sort(), [
    "pushbullet_get_latest", "pushbullet_list_pushes", "pushbullet_push_file", "pushbullet_push_link", "pushbullet_push_text",
  ]);

  // M2
  assert.ok(!(await call("pushbullet_list_pushes", { days: 30, limit: 5 })).isError);
  assert.ok(!(await call("pushbullet_list_pushes", { type: "image", limit: 3 })).isError);
  // M3
  for (const type of ["text", "link"]) assert.ok(!(await call("pushbullet_get_latest", { type })).isError);
  // M4 + F5: image inline by default, nothing saved
  const img = await call("pushbullet_get_latest", { type: "image" });
  assert.ok(img.content.some((b) => b.type === "image"), "image should be inline");
  // M5 + F5: file embedded by default, nothing saved
  const file = await call("pushbullet_get_latest", { type: "file" });
  assert.ok(!file.isError);
  assert.equal(await savedFiles(), 0, "F5: default inline delivery must not save files");
  // save on request
  const saved = await call("pushbullet_get_latest", { type: "image", delivery: "save" });
  assert.ok(!saved.content.some((b) => b.type === "image") && (await savedFiles()) === 1, "delivery=save writes one file, no inline image");

  // M6 + F2/F3 (errors happen before any push)
  assert.equal((await call("pushbullet_list_pushes", { days: 90 })).isError, true);
  assert.equal((await call("pushbullet_push_file", {})).isError, true);
  assert.equal((await call("pushbullet_push_file", { file_path: "rel/x.pdf" })).isError, true);
  const f2 = await call("pushbullet_push_file", { file_path: "dup.txt" });
  assert.ok(f2.isError && /Found 2 files/.test(f2.content[0].text!) && /ask the user/.test(f2.content[0].text!), "F2");
  const f3 = await call("pushbullet_push_file", { file_path: "missing.pdf" });
  assert.ok(f3.isError && /Couldn't find/.test(f3.content[0].text!), "F3");

  if (process.env.SMOKE_PUSH === "1") {
    assert.ok(!(await call("pushbullet_push_text", { text: "Pushbullet MCP smoke test — text", title: "MCP smoke" })).isError);
    assert.ok(!(await call("pushbullet_push_link", { url: "https://modelcontextprotocol.io/", title: "MCP smoke — link" })).isError);
    // F1: bare file name found in a configured folder
    assert.ok(!(await call("pushbullet_push_file", { file_path: `${smokeTag}.md`, body: "MCP smoke — file by name (F1)" })).isError, "F1");
    const tinyPng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    assert.ok(!(await call("pushbullet_push_file", { content_base64: tinyPng, file_name: "mcp-smoke.png", body: "MCP smoke — image by base64" })).isError);
    // F4: 11 MB file → pulled back → auto-saved, not inline
    const big = join(dirA, `${smokeTag}-11MB.bin`);
    await writeFile(big, randomBytes(11 * 1024 * 1024));
    assert.ok(!(await call("pushbullet_push_file", { file_path: big, body: "MCP smoke — 11 MB file (F4)" })).isError);
    const before = await savedFiles();
    const f4 = await call("pushbullet_get_latest", { type: "file" });
    assert.ok(!f4.isError && /Too large to include inline; saved to:/.test(f4.content[0].text!) && f4.content.length === 1, "F4");
    assert.equal(await savedFiles(), before + 1);
  }
  console.log("\nSmoke test passed");
} finally {
  await client.close();
  await rm(work, { recursive: true, force: true });
}
