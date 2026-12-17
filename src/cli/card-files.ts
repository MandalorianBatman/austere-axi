// The files attached to a card (`card post --file`). Their bytes are copied into hub.db, once for each content,
// so editing or deleting the source changes nothing on the card. A name is only ever a database key, never a path.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type * as sqlite from "node:sqlite";
import { pictureType } from "./card-pictures.ts";
import type { CardFile } from "../shared/hub-api.ts";

export const MAX_FILE_BYTES = 8 * 1024 * 1024;
export const MAX_FILES = 8;

export const CARD_FILES_SCHEMA = `
CREATE TABLE IF NOT EXISTS card_files (
  card_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  name TEXT NOT NULL,
  hash TEXT NOT NULL,
  PRIMARY KEY (card_id, name)
);
CREATE TABLE IF NOT EXISTS card_file_data (
  hash TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  size INTEGER NOT NULL,
  data BLOB NOT NULL
);
`;

export interface AttachedFile {
  name: string;
  /** Read from the bytes, never from the name. */
  type: string;
  data: Uint8Array;
}

const OTHER = "application/octet-stream";

// MP4 brands a browser plays; `ftyp` alone is also HEIC, AVIF, M4A and QuickTime.
const MP4_BRANDS = new Set([
  "isom",
  "iso2",
  "iso4",
  "iso5",
  "iso6",
  "mp41",
  "mp42",
  "avc1",
  "M4V ",
  "dash",
]);

/**
 * The type the bytes are. Anything that reads as UTF-8 is plain text, HTML and SVG included: a browser shows its
 * source and runs nothing. What is none of the known types can be saved and not viewed.
 */
function fileType(data: Buffer): string {
  const picture = pictureType(data);
  if (picture) return picture;
  const head = data.toString("latin1", 0, 64);
  if (head.startsWith("GIF87a") || head.startsWith("GIF89a")) return "image/gif";
  if (head.startsWith("%PDF-")) return "application/pdf";
  if (head.slice(4, 8) === "ftyp" && MP4_BRANDS.has(head.slice(8, 12))) return "video/mp4";
  if (head.startsWith("\x1a\x45\xdf\xa3") && head.includes("webm")) return "video/webm";
  if (data.includes(0)) return OTHER;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    return OTHER;
  }
  return "text/plain";
}

/** A picture, PDF, video or text: what the card offers View for. */
export function viewable(type: string): boolean {
  return type !== OTHER;
}

/** The files of `--file`, read and checked; a string says what is wrong with the first that is not. */
export function readFiles(files: string[]): AttachedFile[] | string {
  if (files.length > MAX_FILES) return `at most ${MAX_FILES} --file files on a card`;
  const out: AttachedFile[] = [];
  const over = (file: string) => `${file} is over ${MAX_FILE_BYTES / 1024 / 1024} MB`;
  for (const file of files) {
    const name = path.basename(file);
    // oxlint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f]/.test(name))
      return `${JSON.stringify(file)}: a file name may not hold control characters; rename it`;
    if (out.some((f) => f.name === name))
      return `two --file files are named ${name}; a card lists a file by its name`;
    let data: Buffer;
    try {
      const st = fs.statSync(file);
      // Checked before reading: a pipe or a device would block or never end.
      if (!st.isFile()) return `cannot read the file ${file}: not a file`;
      if (st.size > MAX_FILE_BYTES) return over(file);
      data = fs.readFileSync(file);
    } catch (err) {
      return `cannot read the file ${file}: ${err instanceof Error ? err.message : String(err)}`;
    }
    // Again on the bytes: a log still being written grows after its size was read.
    if (data.length > MAX_FILE_BYTES) return over(file);
    out.push({ name, type: fileType(data), data });
  }
  return out;
}

export function dropFiles(db: sqlite.DatabaseSync, cardId: string): void {
  if (!db.prepare("DELETE FROM card_files WHERE card_id = ?").run(cardId).changes) return;
  // Another card may hold the same content.
  db.exec("DELETE FROM card_file_data WHERE hash NOT IN (SELECT hash FROM card_files)");
}

/** Give the card these files and no others; false when it already had exactly them. Call inside a transaction. */
export function setFiles(db: sqlite.DatabaseSync, cardId: string, files: AttachedFile[]): boolean {
  const hashed = files.map((f) => ({
    ...f,
    hash: crypto.createHash("sha256").update(f.data).digest("hex"),
  }));
  const old = db
    .prepare("SELECT name, hash FROM card_files WHERE card_id = ? ORDER BY position")
    .all(cardId) as { name: string; hash: string }[];
  if (
    old.length === hashed.length &&
    hashed.every((f, i) => old[i].name === f.name && old[i].hash === f.hash)
  )
    return false;
  dropFiles(db, cardId);
  const keep = db.prepare(
    "INSERT INTO card_file_data (hash, type, size, data) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING",
  );
  const add = db.prepare(
    "INSERT INTO card_files (card_id, position, name, hash) VALUES (?, ?, ?, ?)",
  );
  hashed.forEach((f, i) => {
    keep.run(f.hash, f.type, f.data.byteLength, f.data);
    add.run(cardId, i, f.name, f.hash);
  });
  return true;
}

export function hasFiles(db: sqlite.DatabaseSync, cardId: string): boolean {
  return !!db.prepare("SELECT 1 FROM card_files WHERE card_id = ? LIMIT 1").get(cardId);
}

/** What the cards list of their files (of `ids`, or of every card), by card id. */
export function filesOf(db: sqlite.DatabaseSync, ids?: string[]): Map<string, CardFile[]> {
  const rows = db
    .prepare(
      `SELECT f.card_id, f.name, d.type, d.size FROM card_files f JOIN card_file_data d ON d.hash = f.hash
       ${ids ? `WHERE f.card_id IN (${ids.map(() => "?").join(",")})` : ""} ORDER BY f.card_id, f.position`,
    )
    .all(...(ids ?? [])) as { card_id: string; name: string; type: string; size: number }[];
  const out = new Map<string, CardFile[]>();
  for (const r of rows) {
    const list = out.get(r.card_id) ?? [];
    list.push({ name: r.name, size: r.size, view: viewable(r.type) });
    out.set(r.card_id, list);
  }
  return out;
}

export function getFile(
  db: sqlite.DatabaseSync,
  cardId: string,
  name: string,
): AttachedFile | undefined {
  return db
    .prepare(
      "SELECT f.name, d.type, d.data FROM card_files f JOIN card_file_data d ON d.hash = f.hash WHERE f.card_id = ? AND f.name = ?",
    )
    .get(cardId, name) as AttachedFile | undefined;
}
