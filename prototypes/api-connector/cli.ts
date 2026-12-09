// CLI harness to exercise the API connector prototype against the real API.
// Never prints file_url / upload_url (E3) or the token.
//
//   node cli.ts inspect [days]               H2/H3: counts by direction × type (raw, before filtering)
//   node cli.ts list [days] [type]           E10/E14: my pushes, newest first
//   node cli.ts last [type]                  E8/E9
//   node cli.ts download [type] [outdir]     E11: download last file/image push
//   node cli.ts push-note <text> [title]     E4
//   node cli.ts push-link <url> [title]      E5
//   node cli.ts push-file <path> [body]      E6/E7

import { readFile, writeFile, mkdir } from "node:fs/promises";
import { basename, join } from "node:path";
import { PushbulletClient, PushbulletError, RESOURCE_TYPES, resourceType, type Push, type ResourceType } from "./pushbullet.ts";

function fmtDate(ts: number): string {
  const d = new Date(ts * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function descriptor(p: Push): string {
  switch (resourceType(p)) {
    case "image":
    case "file":
      return `${p.file_name} (${p.file_type})`;
    case "link":
      return p.title || p.url || "";
    case "text": {
      const text = [p.title, p.body].filter(Boolean).join(" — ").replace(/\s+/g, " ");
      return text.length > 80 ? text.slice(0, 80) + "…" : text;
    }
  }
}

const line = (p: Push) => `${fmtDate(p.created)} · ${resourceType(p).padEnd(5)} · ${descriptor(p)}  [${p.iden}]`;

function parseType(s: string | undefined): ResourceType | undefined {
  if (s === undefined) return undefined;
  if (!RESOURCE_TYPES.includes(s as ResourceType)) throw new Error(`type must be one of ${RESOURCE_TYPES.join("|")}`);
  return s as ResourceType;
}

async function main(): Promise<void> {
  const [cmd, a, b] = process.argv.slice(2);
  const pb = PushbulletClient.fromEnv();

  switch (cmd) {
    case "inspect": {
      const raw = await pb.listRaw(a ? Number(a) : 30);
      const counts = new Map<string, number>();
      for (const p of raw) {
        const key = `direction=${p.direction ?? "?"}  type=${p.type}  →  ${resourceType(p)}${p.channel_iden ? "  (channel)" : ""}`;
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      console.log(`${raw.length} active pushes created in the window`);
      for (const [k, n] of [...counts].sort()) console.log(`  ${String(n).padStart(4)}  ${k}`);
      const images = raw.filter((p) => resourceType(p) === "image");
      console.log(`image pushes with image_url present: ${images.filter((p) => p.image_url).length}/${images.length}`);
      break;
    }
    case "list": {
      const pushes = await pb.list({ days: a ? Number(a) : 30, type: parseType(b) });
      console.log(`${pushes.length} pushes`);
      for (const p of pushes) console.log(line(p));
      break;
    }
    case "last": {
      const p = await pb.last({ type: parseType(a) });
      console.log(p ? line(p) : `No ${a ?? ""} pushes found in the last 30 days`.replace("  ", " "));
      if (p && resourceType(p) === "text") console.log(`\n${p.title ? p.title + "\n" : ""}${p.body ?? ""}`);
      if (p && resourceType(p) === "link") console.log(`\n${p.url}`);
      break;
    }
    case "download": {
      const type = parseType(a) ?? "file";
      if (type !== "file" && type !== "image") throw new Error("download type must be file|image");
      const p = await pb.last({ type });
      if (!p) return console.log(`No ${type} pushes found in the last 30 days`);
      const f = await pb.download(p);
      const outDir = b ?? ".";
      await mkdir(outDir, { recursive: true });
      const out = join(outDir, f.fileName);
      await writeFile(out, f.data);
      console.log(`Downloaded ${f.fileName} (${f.fileType}, ${f.data.byteLength} bytes) → ${out}`);
      break;
    }
    case "push-note": {
      if (!a) throw new Error("usage: push-note <text> [title]");
      console.log("Pushed:", line(await pb.pushNote(a, b)));
      break;
    }
    case "push-link": {
      if (!a) throw new Error("usage: push-link <url> [title]");
      console.log("Pushed:", line(await pb.pushLink(a, b)));
      break;
    }
    case "push-file": {
      if (!a) throw new Error("usage: push-file <path> [body]");
      const data = new Uint8Array(await readFile(a));
      console.log("Pushed:", line(await pb.pushFile({ data, fileName: basename(a), body: b })));
      break;
    }
    default:
      console.log("commands: inspect | list | last | download | push-note | push-link | push-file  (see header of cli.ts)");
  }
}

main().catch((e) => {
  console.error(e instanceof PushbulletError ? `PushbulletError: ${e.message}` : e);
  process.exit(1);
});
