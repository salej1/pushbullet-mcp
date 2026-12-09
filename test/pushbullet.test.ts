import { strict as assert } from "node:assert";
import { afterEach, describe, it } from "node:test";
import { PushbulletClient, PushbulletError, resourceType, type Push } from "../src/pushbullet.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

type Call = { url: string; init: RequestInit };
function mockFetch(handler: (url: string, init: RequestInit) => Response | Promise<Response>): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input);
    calls.push({ url, init });
    return handler(url, init);
  }) as typeof fetch;
  return calls;
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const headerOf = (c: Call, name: string) => new Headers(c.init.headers).get(name);

const now = Date.now() / 1000;
const push = (over: Partial<Push>): Push => ({ iden: "x", active: true, created: now - 60, modified: now - 60, type: "note", direction: "self", ...over });

describe("resourceType", () => {
  it("maps API types", () => {
    assert.equal(resourceType({ type: "note" }), "text");
    assert.equal(resourceType({ type: "link" }), "link");
    assert.equal(resourceType({ type: "file", file_type: "image/png" }), "image");
    assert.equal(resourceType({ type: "file", file_type: "application/pdf" }), "file");
  });
});

describe("PushbulletClient", () => {
  it("T1: refuses to start without a token", () => {
    assert.throws(() => PushbulletClient.fromEnv({}), /PUSHBULLET_ACCESS_TOKEN is not set/);
  });

  it("T2: 401 → clear error", async () => {
    mockFetch(() => json({ error: { message: "bad" } }, 401));
    await assert.rejects(new PushbulletClient("t").pushNote("hi"), /rejected the access token \(401\)/);
  });

  it("429 → quota message; other errors carry status and Pushbullet message, never URLs", async () => {
    mockFetch(() => json({ error: { message: "slow down" } }, 429));
    await assert.rejects(new PushbulletClient("t").pushNote("hi"), /quota reached \(429\): slow down/);
    mockFetch(() => json({ error: { message: "nope" } }, 400));
    const err = await new PushbulletClient("t").pushNote("hi").then(() => null, (e) => e);
    assert.ok(err instanceof PushbulletError && err.status === 400);
    assert.doesNotMatch(err.message, /https?:\/\//);
  });

  it("sends the token only to api.pushbullet.com; file upload uses field 'file' and no token", async () => {
    const calls = mockFetch((url) => {
      if (url.endsWith("/upload-request")) {
        return json({ file_name: "a.pdf", file_type: "application/pdf", file_url: "https://dl.example/a.pdf", upload_url: "https://upload.example/u" });
      }
      if (url === "https://upload.example/u") return new Response(null, { status: 204 });
      return json(push({ type: "file", file_name: "a.pdf", file_type: "application/pdf" }));
    });
    const p = await new PushbulletClient("secret").pushFile({ data: new Uint8Array([1, 2]), fileName: "a.pdf", fileType: "application/pdf" });
    assert.equal(p.type, "file");
    assert.equal(calls.length, 3);
    assert.equal(headerOf(calls[0], "Access-Token"), "secret");
    assert.equal(headerOf(calls[1], "Access-Token"), null);
    const form = calls[1].init.body as FormData;
    assert.deepEqual([...form.keys()], ["file"]);
    const created = JSON.parse(String(calls[2].init.body));
    assert.deepEqual(
      { type: created.type, file_url: created.file_url, target: created.device_iden },
      { type: "file", file_url: "https://dl.example/a.pdf", target: undefined },
    );
  });

  it("E15/K6: list keeps only my own, active, recent pushes, follows cursor, newest first, filters by type", async () => {
    const calls = mockFetch((url) => {
      const u = new URL(url);
      if (!u.searchParams.get("cursor")) {
        return json({
          cursor: "page2",
          pushes: [
            push({ iden: "self-note", created: now - 100 }),
            push({ iden: "incoming", direction: "incoming" }),
            push({ iden: "outgoing", direction: "outgoing" }),
            push({ iden: "deleted", active: false }),
            push({ iden: "old-but-modified", created: now - 40 * 86_400 }),
          ],
        });
      }
      return json({ pushes: [push({ iden: "self-image", created: now - 10, type: "file", file_type: "image/png" })] });
    });
    const pb = new PushbulletClient("t");
    const all = await pb.list({ days: 30 });
    assert.deepEqual(all.map((p) => p.iden), ["self-image", "self-note"]);
    assert.equal(calls.length, 2);
    assert.equal(new URL(calls[0].url).searchParams.get("active"), "true");
    assert.ok(Number(new URL(calls[0].url).searchParams.get("modified_after")) > 0);

    const images = await pb.list({ type: "image" });
    assert.deepEqual(images.map((p) => p.iden), ["self-image"]);
    assert.equal((await pb.last({ type: "link" })), null);
  });

  it("download uses no token and rejects non-file pushes", async () => {
    const calls = mockFetch(() => new Response(new Uint8Array([9, 9, 9])));
    const pb = new PushbulletClient("t");
    const f = await pb.download(push({ type: "file", file_name: "a.png", file_type: "image/png", file_url: "https://dl.example/a.png" }));
    assert.equal(f.data.byteLength, 3);
    assert.equal(headerOf(calls[0], "Access-Token"), null);
    await assert.rejects(pb.download(push({ type: "note" })), /not a file push/);
  });

  it("honors cancellation", async () => {
    mockFetch((_url, init) => new Promise((_res, rej) => {
      init.signal?.addEventListener("abort", () => rej(Object.assign(new Error("aborted"), { name: "AbortError" })));
    }));
    const ac = new AbortController();
    const pending = new PushbulletClient("t").pushNote("hi", undefined, ac.signal);
    ac.abort();
    await assert.rejects(pending, /was cancelled/);
  });
});
