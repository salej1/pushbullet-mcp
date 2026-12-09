// API connector — the only code that talks to Pushbullet (SPEC §4, §8.4).
// Zero dependencies: web-standard fetch / FormData / Blob / AbortSignal only (K8).

const API = "https://api.pushbullet.com/v2";
const DAY_SECONDS = 86_400;
export const REQUEST_TIMEOUT_MS = 30_000;

export type ResourceType = "text" | "link" | "image" | "file";
export const RESOURCE_TYPES = ["text", "link", "image", "file"] as const;

/** Subset of the Pushbullet push object we use. Timestamps are float Unix seconds. */
export interface Push {
  iden: string;
  active: boolean;
  created: number;
  modified: number;
  type?: "note" | "link" | "file";
  direction?: "self" | "outgoing" | "incoming";
  title?: string;
  body?: string;
  url?: string;
  file_name?: string;
  file_type?: string;
  file_url?: string;
  image_url?: string;
}

export interface DownloadedFile {
  data: Uint8Array;
  fileName: string;
  fileType: string;
}

export class PushbulletError extends Error {
  status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "PushbulletError";
    this.status = status;
  }
}

/** Type mapping (SPEC §5): note→text, link→link, file+image/*→image, other file→file. */
export function resourceType(p: Pick<Push, "type" | "file_type">): ResourceType {
  if (p.type === "note") return "text";
  if (p.type === "link") return "link";
  return p.file_type?.startsWith("image/") ? "image" : "file";
}

/** Non-2xx → readable error. Never includes URLs (K2). */
async function toError(res: Response, what: string): Promise<PushbulletError> {
  let detail = "";
  try {
    const json = (await res.json()) as { error?: { message?: string } };
    detail = json.error?.message ?? "";
  } catch {
    /* body not JSON */
  }
  if (res.status === 401) {
    return new PushbulletError("Pushbullet rejected the access token (401). Check PUSHBULLET_ACCESS_TOKEN.", 401);
  }
  if (res.status === 429) {
    return new PushbulletError(`Pushbullet rate limit or monthly quota reached (429)${detail ? `: ${detail}` : ""}`, 429);
  }
  return new PushbulletError(`${what} failed (HTTP ${res.status})${detail ? `: ${detail}` : ""}`, res.status);
}

/** fetch with a 30 s timeout that also honors the caller's cancellation signal. `what` labels errors (no URLs). */
async function request(url: string | URL, init: RequestInit, what: string, signal?: AbortSignal): Promise<Response> {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  } catch (e) {
    const err = e as Error;
    if (err.name === "TimeoutError") {
      throw new PushbulletError(`Pushbullet did not respond within ${REQUEST_TIMEOUT_MS / 1000} s (${what}). Try again.`);
    }
    if (err.name === "AbortError") throw new PushbulletError(`${what} was cancelled.`);
    throw new PushbulletError(`Network error during ${what}: ${err.message}`);
  }
}

export class PushbulletClient {
  #token: string;

  constructor(token: string | undefined) {
    if (!token) throw new PushbulletError("PUSHBULLET_ACCESS_TOKEN is not set");
    this.#token = token;
  }

  static fromEnv(env: Record<string, string | undefined> = process.env): PushbulletClient {
    return new PushbulletClient(env.PUSHBULLET_ACCESS_TOKEN);
  }

  /** Authenticated JSON call to api.pushbullet.com — the only place the token is sent (K1). */
  async #api<T>(
    method: "GET" | "POST",
    path: string,
    opts: { query?: Record<string, string | number | boolean | undefined>; body?: unknown; signal?: AbortSignal } = {},
  ): Promise<T> {
    const url = new URL(API + path);
    for (const [k, v] of Object.entries(opts.query ?? {})) {
      if (v !== undefined) url.searchParams.set(k, String(v));
    }
    const headers: Record<string, string> = { "Access-Token": this.#token };
    if (opts.body !== undefined) headers["Content-Type"] = "application/json";
    const what = `Pushbullet ${method} ${path}`;
    const res = await request(
      url,
      { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) },
      what,
      opts.signal,
    );
    if (!res.ok) throw await toError(res, what);
    return (await res.json()) as T;
  }

  // ---------- Push — no target → all devices (K5) ----------

  pushNote(body: string, title?: string, signal?: AbortSignal): Promise<Push> {
    return this.#api<Push>("POST", "/pushes", { body: { type: "note", body, title }, signal });
  }

  pushLink(url: string, title?: string, body?: string, signal?: AbortSignal): Promise<Push> {
    return this.#api<Push>("POST", "/pushes", { body: { type: "link", url, title, body }, signal });
  }

  /** upload-request → multipart upload (single field "file", no token) → file push. */
  async pushFile(
    args: { data: Uint8Array; fileName: string; fileType: string; body?: string },
    signal?: AbortSignal,
  ): Promise<Push> {
    const up = await this.#api<{ file_name: string; file_type: string; file_url: string; upload_url: string }>(
      "POST",
      "/upload-request",
      { body: { file_name: args.fileName, file_type: args.fileType }, signal },
    );

    const form = new FormData();
    form.append("file", new Blob([args.data], { type: up.file_type }), up.file_name);
    const res = await request(up.upload_url, { method: "POST", body: form }, "file upload", signal);
    if (!res.ok) throw await toError(res, "File upload");

    return this.#api<Push>("POST", "/pushes", {
      body: { type: "file", file_name: up.file_name, file_type: up.file_type, file_url: up.file_url, body: args.body },
      signal,
    });
  }

  // ---------- Pull (K6) ----------

  /** My own active pushes created in the last `days`, optionally of one type, newest first. */
  async list(opts: { days?: number; type?: ResourceType; signal?: AbortSignal } = {}): Promise<Push[]> {
    const cutoff = Date.now() / 1000 - (opts.days ?? 30) * DAY_SECONDS;
    const all: Push[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.#api<{ pushes: Push[]; cursor?: string }>("GET", "/pushes", {
        query: { active: true, modified_after: cutoff, limit: 500, cursor },
        signal: opts.signal,
      });
      all.push(...page.pushes);
      cursor = page.cursor;
    } while (cursor);
    return all
      .filter((p) => p.active && p.created >= cutoff && p.direction === "self")
      .filter((p) => !opts.type || resourceType(p) === opts.type)
      .sort((a, b) => b.created - a.created);
  }

  async last(opts: { days?: number; type?: ResourceType; signal?: AbortSignal } = {}): Promise<Push | null> {
    return (await this.list(opts))[0] ?? null;
  }

  /** Plain GET on file_url — no token (A9). */
  async download(push: Push, signal?: AbortSignal): Promise<DownloadedFile> {
    if (push.type !== "file" || !push.file_url) throw new PushbulletError(`Push ${push.iden} is not a file push`);
    const what = `download of "${push.file_name}"`;
    const res = await request(push.file_url, {}, what, signal);
    if (!res.ok) throw await toError(res, `Download of "${push.file_name}"`);
    return {
      data: new Uint8Array(await res.arrayBuffer()),
      fileName: push.file_name ?? "file",
      fileType: push.file_type ?? res.headers.get("content-type") ?? "application/octet-stream",
    };
  }
}
