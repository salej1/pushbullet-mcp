// Prototype: "API connector" — Groups 1 & 2 of the breakdown (E1–E11, E15).
// Zero dependencies: uses the runtime's fetch / FormData / Blob (Node 24+, also available on Cloudflare Workers).

const API = "https://api.pushbullet.com/v2";
const DAY_SECONDS = 86_400;

export type ResourceType = "text" | "link" | "image" | "file";
export const RESOURCE_TYPES: ResourceType[] = ["text", "link", "image", "file"];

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
  channel_iden?: string;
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

/** E9: API types are note|link|file; "image" is a file push with an image/* MIME type (A4). */
export function resourceType(p: Push): ResourceType {
  if (p.type === "note") return "text";
  if (p.type === "link") return "link";
  return p.file_type?.startsWith("image/") ? "image" : "file";
}

const MIME_BY_EXT: Record<string, string> = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  heic: "image/heic",
  svg: "image/svg+xml",
  md: "text/markdown",
  markdown: "text/markdown",
  txt: "text/plain",
  csv: "text/csv",
  json: "application/json",
  html: "text/html",
  zip: "application/zip",
};

/** E6: infer MIME type from extension; fallback application/octet-stream. */
export function guessMimeType(fileName: string): string {
  const ext = fileName.split(".").pop()?.toLowerCase() ?? "";
  return MIME_BY_EXT[ext] ?? "application/octet-stream";
}

/** E2: turn a non-2xx response into a readable error. E3: never include URLs. */
async function toError(res: Response, what: string): Promise<PushbulletError> {
  let detail = "";
  try {
    const json = (await res.json()) as { error?: { message?: string } };
    detail = json.error?.message ?? "";
  } catch {
    /* body not JSON */
  }
  if (res.status === 401) return new PushbulletError("Pushbullet rejected the access token (401)", 401);
  if (res.status === 429) {
    return new PushbulletError(`Pushbullet rate limit or monthly quota reached (429)${detail ? `: ${detail}` : ""}`, 429);
  }
  return new PushbulletError(`${what} failed (HTTP ${res.status})${detail ? `: ${detail}` : ""}`, res.status);
}

export class PushbulletClient {
  #token: string;

  /** E1: refuse to construct without a token. */
  constructor(token: string | undefined) {
    if (!token) throw new PushbulletError("PUSHBULLET_ACCESS_TOKEN is not set");
    this.#token = token;
  }

  static fromEnv(env: Record<string, string | undefined> = process.env): PushbulletClient {
    return new PushbulletClient(env.PUSHBULLET_ACCESS_TOKEN);
  }

  /** E1/E2: authenticated call to api.pushbullet.com only. */
  async #api<T>(
    method: "GET" | "POST",
    path: string,
    opts: { query?: Record<string, string | number | boolean | undefined>; body?: unknown } = {},
  ): Promise<T> {
    const url = new URL(API + path);
    for (const [k, v] of Object.entries(opts.query ?? {})) {
      if (v !== undefined) url.searchParams.set(k, String(v));
    }
    const headers: Record<string, string> = { "Access-Token": this.#token };
    if (opts.body !== undefined) headers["Content-Type"] = "application/json";

    let res: Response;
    try {
      res = await fetch(url, {
        method,
        headers,
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      });
    } catch (e) {
      throw new PushbulletError(`Network error calling Pushbullet ${method} ${path}: ${(e as Error).message}`);
    }
    if (!res.ok) throw await toError(res, `Pushbullet ${method} ${path}`);
    return (await res.json()) as T;
  }

  // ---------- Push (E4–E7) — no target → broadcast to all devices (A6) ----------

  /** E4 */
  pushNote(body: string, title?: string): Promise<Push> {
    return this.#api<Push>("POST", "/pushes", { body: { type: "note", body, title } });
  }

  /** E5 */
  pushLink(url: string, title?: string, body?: string): Promise<Push> {
    return this.#api<Push>("POST", "/pushes", { body: { type: "link", url, title, body } });
  }

  /** E6/E7: upload-request → multipart upload (field "file") → file push. */
  async pushFile(args: { data: Uint8Array; fileName: string; fileType?: string; body?: string }): Promise<Push> {
    const requested = args.fileType ?? guessMimeType(args.fileName);

    const up = await this.#api<{ file_name: string; file_type: string; file_url: string; upload_url: string }>(
      "POST",
      "/upload-request",
      { body: { file_name: args.fileName, file_type: requested } },
    );

    const form = new FormData();
    form.append("file", new Blob([args.data], { type: up.file_type }), up.file_name);

    let res: Response;
    try {
      // No Access-Token here: the token only goes to api.pushbullet.com (E1).
      res = await fetch(up.upload_url, { method: "POST", body: form });
    } catch (e) {
      throw new PushbulletError(`Network error uploading file: ${(e as Error).message}`);
    }
    if (!res.ok) throw await toError(res, "File upload");

    return this.#api<Push>("POST", "/pushes", {
      body: {
        type: "file",
        file_name: up.file_name,
        file_type: up.file_type,
        file_url: up.file_url,
        body: args.body,
      },
    });
  }

  // ---------- Pull (E8–E11, E15) ----------

  /** Raw page-walk of active pushes modified in the last `days` — no direction/type filtering. */
  async listRaw(days = 30): Promise<Push[]> {
    const cutoff = Date.now() / 1000 - days * DAY_SECONDS;
    const all: Push[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.#api<{ pushes: Push[]; cursor?: string }>("GET", "/pushes", {
        query: { active: true, modified_after: cutoff, limit: 500, cursor },
      });
      all.push(...page.pushes);
      cursor = page.cursor;
    } while (cursor);
    return all.filter((p) => p.active && p.created >= cutoff);
  }

  /** E10 + E15: my own pushes from the last `days`, optionally by type, newest first. */
  async list(opts: { days?: number; type?: ResourceType } = {}): Promise<Push[]> {
    const pushes = await this.listRaw(opts.days ?? 30);
    return pushes
      .filter((p) => p.direction === "self")
      .filter((p) => !opts.type || resourceType(p) === opts.type)
      .sort((a, b) => b.created - a.created);
  }

  /** E8 / E9: newest of my own pushes (optionally of a type) in the last `days`, or null. */
  async last(opts: { days?: number; type?: ResourceType } = {}): Promise<Push | null> {
    return (await this.list(opts))[0] ?? null;
  }

  /** E11: plain GET on file_url — no token needed (A9). */
  async download(push: Push): Promise<DownloadedFile> {
    if (push.type !== "file" || !push.file_url) {
      throw new PushbulletError(`Push ${push.iden} is not a file push`);
    }
    let res: Response;
    try {
      res = await fetch(push.file_url);
    } catch (e) {
      throw new PushbulletError(`Network error downloading ${push.file_name}: ${(e as Error).message}`);
    }
    if (!res.ok) throw await toError(res, `Download of ${push.file_name}`);
    return {
      data: new Uint8Array(await res.arrayBuffer()),
      fileName: push.file_name ?? "file",
      fileType: push.file_type ?? res.headers.get("content-type") ?? "application/octet-stream",
    };
  }
}
