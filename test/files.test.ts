import { strict as assert } from "node:assert";
import { mkdtemp, mkdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import {
  expandHome,
  FileInputError,
  fileDirsFromEnv,
  downloadDirFromEnv,
  guessMimeType,
  INLINE_FILE_MAX_BYTES,
  INLINE_IMAGE_MAX_BYTES,
  planDelivery,
  resolveFilePath,
  savedFileName,
  saveFile,
} from "../src/files.ts";

let root: string;
let downloads: string;
let documents: string;

before(async () => {
  root = await mkdtemp(join(tmpdir(), "pb-mcp-test-"));
  downloads = join(root, "Downloads");
  documents = join(root, "Documents");
  await mkdir(join(downloads, "a", "b", "c", "d"), { recursive: true });
  await mkdir(join(documents, ".hidden"), { recursive: true });
  await mkdir(join(documents, "node_modules"), { recursive: true });
  await writeFile(join(downloads, "unique.pdf"), "pdf");
  await writeFile(join(downloads, "dup.png"), "1");
  await writeFile(join(documents, "dup.png"), "22");
  await utimes(join(documents, "dup.png"), new Date(), new Date(Date.now() - 86_400_000));
  await writeFile(join(downloads, "a", "b", "c", "deep3.txt"), "ok"); // depth 3 → found
  await writeFile(join(downloads, "a", "b", "c", "d", "deep4.txt"), "no"); // depth 4 → not found
  await writeFile(join(documents, ".hidden", "secret.txt"), "x");
  await writeFile(join(documents, "node_modules", "mod.txt"), "x");
});
after(() => rm(root, { recursive: true, force: true }));

describe("config", () => {
  it("expands ~", () => {
    assert.equal(expandHome("~/x", "/h"), "/h/x");
    assert.equal(expandHome("~", "/h"), "/h");
    assert.equal(expandHome("/abs", "/h"), "/abs");
  });
  it("defaults to Downloads, Desktop, Documents", () => {
    assert.deepEqual(fileDirsFromEnv({}, "/h"), ["/h/Downloads", "/h/Desktop", "/h/Documents"]);
  });
  it("parses PUSHBULLET_FILE_DIRS", () => {
    assert.deepEqual(fileDirsFromEnv({ PUSHBULLET_FILE_DIRS: "~/A: /b ::" }, "/h"), ["/h/A", "/b"]);
  });
  it("defaults download dir", () => {
    assert.equal(downloadDirFromEnv({}, "/h"), "/h/Downloads/Pushbullet");
  });
});

describe("guessMimeType", () => {
  it("maps common extensions and falls back", () => {
    assert.equal(guessMimeType("a.PDF"), "application/pdf");
    assert.equal(guessMimeType("b.jpg"), "image/jpeg");
    assert.equal(guessMimeType("c.md"), "text/markdown");
    assert.equal(guessMimeType("noext"), "application/octet-stream");
  });
});

describe("resolveFilePath (§7.2)", () => {
  const dirs = () => [downloads, documents, join(root, "Missing")];

  it("F1: finds a unique bare file name", async () => {
    const r = await resolveFilePath("unique.pdf", dirs());
    assert.equal(r.path, join(downloads, "unique.pdf"));
    assert.equal(r.size, 3);
  });
  it("uses absolute paths directly", async () => {
    const p = join(downloads, "unique.pdf");
    assert.equal((await resolveFilePath(p, [])).path, p);
  });
  it("finds files up to 3 levels deep, not deeper", async () => {
    assert.ok((await resolveFilePath("deep3.txt", dirs())).path.endsWith("deep3.txt"));
    await assert.rejects(resolveFilePath("deep4.txt", dirs()), /Couldn't find/);
  });
  it("skips hidden folders and node_modules", async () => {
    await assert.rejects(resolveFilePath("secret.txt", dirs()), /Couldn't find/);
    await assert.rejects(resolveFilePath("mod.txt", dirs()), /Couldn't find/);
  });
  it("F2: ambiguous name → error listing paths, newest first, telling the agent to ask", async () => {
    const err = await resolveFilePath("dup.png", dirs()).then(() => null, (e) => e);
    assert.ok(err instanceof FileInputError);
    assert.match(err.message, /Found 2 files named "dup.png"/);
    assert.ok(err.message.indexOf(join(downloads, "dup.png")) < err.message.indexOf(join(documents, "dup.png")));
    assert.match(err.message, /ask the user which file/);
  });
  it("F3: not found → recoverable error naming the folders", async () => {
    await assert.rejects(resolveFilePath("nope.pdf", dirs()), (e: Error) =>
      e instanceof FileInputError && e.message.includes(downloads) && e.message.includes("content_base64"));
  });
  it("rejects relative paths with a slash", async () => {
    await assert.rejects(resolveFilePath("a/unique.pdf", dirs()), /relative path/);
  });
  it("rejects missing absolute paths and directories", async () => {
    await assert.rejects(resolveFilePath(join(root, "nope.pdf"), []), /No file exists/);
    await assert.rejects(resolveFilePath(downloads, []), /not a regular file/);
  });
});

describe("planDelivery (§7.3)", () => {
  it("F5: inline default returns content and saves nothing", () => {
    assert.deepEqual(planDelivery("file", 1000, "inline"), { inline: true, save: false, autoSaved: false });
    assert.deepEqual(planDelivery("image", 1000, "inline"), { inline: true, save: false, autoSaved: false });
  });
  it("F4: too large for inline → auto-saved", () => {
    assert.deepEqual(planDelivery("file", INLINE_FILE_MAX_BYTES + 1, "inline"), { inline: false, save: true, autoSaved: true });
    assert.deepEqual(planDelivery("image", INLINE_IMAGE_MAX_BYTES + 1, "inline"), { inline: false, save: true, autoSaved: true });
  });
  it("honors save and both", () => {
    assert.deepEqual(planDelivery("file", 1000, "save"), { inline: false, save: true, autoSaved: false });
    assert.deepEqual(planDelivery("file", 1000, "both"), { inline: true, save: true, autoSaved: false });
    assert.deepEqual(planDelivery("file", INLINE_FILE_MAX_BYTES + 1, "both"), { inline: false, save: true, autoSaved: false });
  });
});

describe("saving pulled files", () => {
  it("sanitizes names and prefixes the date", () => {
    const name = savedFileName(0, "../we!rd:name.pdf");
    assert.match(name, /^\d{4}-\d{2}-\d{2}-\d{2}-\d{2}_we_rd_name\.pdf$/);
  });
  it("never overwrites", async () => {
    const dir = join(root, "out");
    const a = await saveFile(dir, "x.pdf", new Uint8Array([1]));
    const b = await saveFile(dir, "x.pdf", new Uint8Array([2]));
    assert.notEqual(a, b);
    assert.ok(b.endsWith("x-1.pdf"));
    assert.deepEqual([...(await readFile(a))], [1]);
  });
});
