/**
 * Self-check: starts the server over stdio as an MCP client would, and calls its tools.
 * READ-ONLY by default. Set SMOKE_PUSH=1 to also send test pushes (uses quota, notifies devices).
 *   node scripts/smoke.ts
 */
import { strict as assert } from "node:assert";
import { Client } from "@modelcontextprotocol/client";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/client/stdio";

type Block = { type: string; text?: string; data?: string; mimeType?: string; resource?: { mimeType?: string; blob?: string } };
const summarize = (blocks: Block[]) =>
  blocks.map((b) =>
    b.type === "text" ? `text: ${b.text!.split("\n").join(" | ")}`
    : b.type === "image" ? `image: ${b.mimeType}, ${Math.round((b.data!.length * 3) / 4)} bytes`
    : b.type === "resource" ? `resource: ${b.resource?.mimeType}, ${Math.round(((b.resource?.blob?.length ?? 0) * 3) / 4)} bytes`
    : b.type,
  );

const client = new Client({ name: "smoke-test", version: "1.0.0" });
await client.connect(
  new StdioClientTransport({
    command: "node",
    args: ["src/index.ts"],
    env: {
      ...getDefaultEnvironment(),
      PUSHBULLET_ACCESS_TOKEN: process.env.PUSHBULLET_ACCESS_TOKEN ?? "",
      PUSHBULLET_DOWNLOAD_DIR: process.env.PUSHBULLET_DOWNLOAD_DIR ?? "",
    },
  }),
);

async function call(name: string, args: Record<string, unknown>) {
  const r = await client.callTool({ name, arguments: args });
  console.log(`\n▶ ${name} ${JSON.stringify(args).slice(0, 120)}${r.isError ? "  [isError]" : ""}`);
  for (const line of summarize(r.content as Block[])) console.log(`   ${line}`);
  return r;
}

const { tools } = await client.listTools();
console.log("tools:", tools.map((t) => t.name).join(", "));
assert.equal(tools.length, 5);

assert.ok(!(await call("pushbullet_list_pushes", { days: 30, limit: 5 })).isError);
assert.ok(!(await call("pushbullet_list_pushes", { type: "image" })).isError);
for (const type of ["text", "link"]) assert.ok(!(await call("pushbullet_get_latest", { type })).isError);
const img = await call("pushbullet_get_latest", { type: "image" });
assert.ok((img.content as Block[]).some((b) => b.type === "image"), "image should be inline");
const file = await call("pushbullet_get_latest", { type: "file" });
assert.ok(!file.isError);

// Invalid input must come back as a readable tool error
assert.equal((await call("pushbullet_list_pushes", { days: 90 })).isError, true);
assert.equal((await call("pushbullet_push_file", {})).isError, true);
assert.equal((await call("pushbullet_push_file", { file_path: "relative.pdf" })).isError, true);

if (process.env.SMOKE_PUSH === "1") {
  assert.ok(!(await call("pushbullet_push_text", { text: "MCP prototype test — text (P2)", title: "MCP test" })).isError);
  assert.ok(!(await call("pushbullet_push_link", { url: "https://modelcontextprotocol.io/", title: "MCP test — link (P2)" })).isError);
  assert.ok(!(await call("pushbullet_push_file", { file_path: process.env.SMOKE_FILE, body: "MCP test — file by path (P2)" })).isError);
  const tinyPng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  assert.ok(!(await call("pushbullet_push_file", { content_base64: tinyPng, file_name: "mcp-test-base64.png", body: "MCP test — image by base64 (P2)" })).isError);
}

await client.close();
console.log("\nSmoke test passed");
