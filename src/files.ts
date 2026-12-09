// Local file handling for the MCP layer: resolve files to push (SPEC §7.2), decide/save pulled files (§7.3), MIME guess.

import { access, mkdir, readdir, realpath, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, extname, isAbsolute, join } from "node:path";

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024; // K7
export const INLINE_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
export const INLINE_FILE_MAX_BYTES = 10 * 1024 * 1024;
export const SEARCH_DEPTH = 3;
const MAX_LISTED_MATCHES = 5;
const SKIP_DIRS = new Set(["node_modules"]);

export class FileInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FileInputError";
  }
}

// ---------- config ----------

export function expandHome(p: string, home = homedir()): string {
  return p === "~" ? home : p.startsWith("~/") ? join(home, p.slice(2)) : p;
}

/** PUSHBULLET_FILE_DIRS (colon-separated) or the default Downloads:Desktop:Documents. */
export function fileDirsFromEnv(env: Record<string, string | undefined> = process.env, home = homedir()): string[] {
  const raw = env.PUSHBULLET_FILE_DIRS?.trim() || "~/Downloads:~/Desktop:~/Documents";
  return raw.split(":").map((d) => d.trim()).filter(Boolean).map((d) => expandHome(d, home));
}

export function downloadDirFromEnv(env: Record<string, string | undefined> = process.env, home = homedir()): string {
  return expandHome(env.PUSHBULLET_DOWNLOAD_DIR?.trim() || "~/Downloads/Pushbullet", home);
}

// ---------- formatting ----------

export function fmtDate(ts: number): string {
  const d = new Date(ts * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function fmtSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

// ---------- MIME ----------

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

export function guessMimeType(fileName: string): string {
  return MIME_BY_EXT[extname(fileName).slice(1).toLowerCase()] ?? "application/octet-stream";
}

// ---------- resolving a file to push (§7.2) ----------

interface Match {
  path: string;
  mtimeMs: number;
  size: number;
}

async function searchDir(root: string, name: string, depth: number, out: Match[]): Promise<void> {
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return; // missing or unreadable folder: skip
  }
  for (const e of entries) {
    if (e.name.startsWith(".")) continue;
    const full = join(root, e.name);
    if (e.name === name && (e.isFile() || e.isSymbolicLink())) {
      const st = await stat(full).catch(() => null);
      if (st?.isFile()) out.push({ path: full, mtimeMs: st.mtimeMs, size: st.size });
    } else if (e.isDirectory() && depth < SEARCH_DEPTH && !SKIP_DIRS.has(e.name)) {
      await searchDir(full, name, depth + 1, out); // symlinked dirs are not followed (no loops)
    }
  }
}

/** Find every file called `name` in `dirs` (depth ≤ 3), deduplicated by real path, newest first. */
export async function findByName(name: string, dirs: string[]): Promise<Match[]> {
  const found: Match[] = [];
  for (const d of dirs) await searchDir(d, name, 0, found);
  const seen = new Set<string>();
  const unique: Match[] = [];
  for (const m of found) {
    const real = await realpath(m.path).catch(() => m.path);
    if (!seen.has(real)) {
      seen.add(real);
      unique.push(m);
    }
  }
  return unique.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

async function checkFile(path: string): Promise<{ path: string; size: number }> {
  const st = await stat(path).catch(() => null);
  if (!st) throw new FileInputError(`No file exists at "${path}".`);
  if (!st.isFile()) throw new FileInputError(`"${path}" is not a regular file.`);
  if (st.size > MAX_UPLOAD_BYTES) {
    throw new FileInputError(`"${basename(path)}" is ${fmtSize(st.size)}; Pushbullet's limit is 25 MB.`);
  }
  await access(path).catch(() => {
    throw new FileInputError(`"${path}" exists but can't be read by the MCP server.`);
  });
  return { path, size: st.size };
}

/** §7.2: absolute path → as is; bare name → search dirs; relative path with "/" → error. */
export async function resolveFilePath(input: string, dirs: string[]): Promise<{ path: string; size: number }> {
  const value = expandHome(input.trim());
  if (isAbsolute(value)) return checkFile(value);
  if (value.includes("/") || value.includes("\\")) {
    throw new FileInputError(`"${input}" is a relative path. Pass an absolute file_path, or just the file name to search ${dirs.join(", ")}.`);
  }

  const matches = await findByName(value, dirs);
  if (matches.length === 0) {
    throw new FileInputError(`Couldn't find "${value}" in ${dirs.join(", ")}. Pass an absolute file_path, or send the content with content_base64.`);
  }
  if (matches.length > 1) {
    const shown = matches.slice(0, MAX_LISTED_MATCHES).map(
      (m) => `- ${m.path} (modified ${fmtDate(m.mtimeMs / 1000)}, ${fmtSize(m.size)})`,
    );
    const more = matches.length > MAX_LISTED_MATCHES ? [`- …and ${matches.length - MAX_LISTED_MATCHES} more`] : [];
    throw new FileInputError(
      [`Found ${matches.length} files named "${value}":`, ...shown, ...more,
        "Do not guess: ask the user which file they mean, then call pushbullet_push_file again with that absolute file_path."].join("\n"),
    );
  }
  return checkFile(matches[0].path);
}

// ---------- returning pulled files (§7.3) ----------

export type Delivery = "inline" | "save" | "both";

export interface DeliveryPlan {
  inline: boolean;
  save: boolean;
  /** true when the file had to be saved because it is too large to return inline */
  autoSaved: boolean;
}

export function planDelivery(kind: "image" | "file", size: number, delivery: Delivery): DeliveryPlan {
  const limit = kind === "image" ? INLINE_IMAGE_MAX_BYTES : INLINE_FILE_MAX_BYTES;
  const fits = size <= limit;
  const wantsInline = delivery !== "save";
  const wantsSave = delivery !== "inline";
  return {
    inline: wantsInline && fits,
    save: wantsSave || (wantsInline && !fits),
    autoSaved: wantsInline && !fits && !wantsSave,
  };
}

export function savedFileName(createdTs: number, name: string): string {
  const clean = basename(name).replace(/[^\w.\- ]+/g, "_").trim() || "file";
  return `${fmtDate(createdTs).replace(/[: ]/g, "-")}_${clean}`;
}

/** Write to `dir` without overwriting: name.ext, name-1.ext, name-2.ext, … Returns the absolute path. */
export async function saveFile(dir: string, fileName: string, data: Uint8Array): Promise<string> {
  await mkdir(dir, { recursive: true });
  const ext = extname(fileName);
  const stem = fileName.slice(0, fileName.length - ext.length);
  for (let i = 0; ; i++) {
    const candidate = join(dir, i === 0 ? fileName : `${stem}-${i}${ext}`);
    try {
      await writeFile(candidate, data, { flag: "wx" });
      return candidate;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
  }
}
