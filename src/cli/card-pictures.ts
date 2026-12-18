// The pictures of a card's body (`card post --picture`): kept in hub.db beside the card, so they are
// replaced and cleared in the same transaction as the body that names them, and a name is only ever a
// database key, never a path.
import fs from "node:fs";
import path from "node:path";
import type * as sqlite from "node:sqlite";
import { parseArtifact } from "./check.ts";

export const MAX_PICTURE_BYTES = 8 * 1024 * 1024;
export const MAX_PICTURES = 8;

export const CARD_PICTURES_SCHEMA = `
CREATE TABLE IF NOT EXISTS card_pictures (
  card_id TEXT NOT NULL,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  data BLOB NOT NULL,
  PRIMARY KEY (card_id, name)
);
`;

export interface Picture {
  /** The file's own name, which the body writes as the Image's src. */
  name: string;
  type: string;
  data: Uint8Array;
}

/** The type the bytes are, whatever the name says; null for anything but PNG, JPEG and WebP. */
export function pictureType(data: Buffer): string | null {
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])))
    return "image/png";
  if (data.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return "image/jpeg";
  if (data.toString("latin1", 0, 4) === "RIFF" && data.toString("latin1", 8, 12) === "WEBP")
    return "image/webp";
  return null;
}

// A browser reads these in a relative src as a path, a query, a fragment, an escape or a scheme, and
// strips a space at either end, so the name would not come back as written.
// oxlint-disable-next-line no-control-regex
const UNUSABLE_NAME = /^[. ]| $|[\\/#?%:\u0000-\u001f]/;

/** The files of `--picture`, read and checked; a string says what is wrong with the first that is not. */
export function readPictures(files: string[]): Picture[] | string {
  if (files.length > MAX_PICTURES) return `at most ${MAX_PICTURES} --picture files on a card`;
  const pictures: Picture[] = [];
  for (const file of files) {
    const name = path.basename(file);
    if (UNUSABLE_NAME.test(name))
      return `${file}: a body cannot name ${JSON.stringify(name)}; rename it without a leading dot or space, a trailing space, or \\ # ? % :`;
    if (pictures.some((p) => p.name === name))
      return `two --picture files are named ${name}; the body names a picture by its file name`;
    let data: Buffer;
    try {
      const st = fs.statSync(file);
      // Checked before reading: a pipe or a device would block or never end.
      if (!st.isFile()) return `cannot read the picture ${file}: not a file`;
      if (st.size > MAX_PICTURE_BYTES)
        return `${file} is over ${MAX_PICTURE_BYTES / 1024 / 1024} MB; scale it down or save it as JPEG or WebP`;
      data = fs.readFileSync(file);
    } catch (err) {
      return `cannot read the picture ${file}: ${err instanceof Error ? err.message : String(err)}`;
    }
    const type = pictureType(data);
    if (!type) return `${file} is not a PNG, JPEG or WebP picture`;
    pictures.push({ name, type, data });
  }
  return pictures;
}

/** Every `src` in the body's drawn tree, without a leading `./`, that is not an address with a scheme or host. */
function namedPictures(body: string): Set<string> {
  const names = new Set<string>();
  const walk = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    for (const [key, value] of Object.entries(node)) {
      if (key !== "src" || typeof value !== "string") walk(value);
      // Two letters at least before the colon: `C:` is a drive, not a scheme.
      else if (value && !/^(?:[a-z][a-z0-9+.-]+:|\/\/)/i.test(value))
        names.add(value.replace(/^(?:\.\/)+/, ""));
    }
  };
  walk(parseArtifact(`<script type="text/openui">${body}\n</script>`)?.root);
  return names;
}

/** Which names the body asks for without being given them, and which given pictures it never names. */
export function matchPictures(
  body: string | null,
  pictures: Picture[],
): { unknown: string[]; unused: string[] } {
  const named = body == null ? new Set<string>() : namedPictures(body);
  const given = new Set(pictures.map((p) => p.name));
  return {
    unknown: [...named].filter((n) => !given.has(n)),
    unused: [...given].filter((n) => !named.has(n)),
  };
}

export function dropPictures(db: sqlite.DatabaseSync, cardId: string): void {
  db.prepare("DELETE FROM card_pictures WHERE card_id = ?").run(cardId);
}

/** Give the card these pictures and no others; false when it already had exactly them. */
export function setPictures(db: sqlite.DatabaseSync, cardId: string, pictures: Picture[]): boolean {
  const old = db
    .prepare("SELECT name, data FROM card_pictures WHERE card_id = ?")
    .all(cardId) as unknown as Pick<Picture, "name" | "data">[];
  const same =
    old.length === pictures.length &&
    pictures.every((p) =>
      old.some((o) => o.name === p.name && Buffer.compare(o.data, p.data) === 0),
    );
  if (same) return false;
  dropPictures(db, cardId);
  const add = db.prepare(
    "INSERT INTO card_pictures (card_id, name, type, data) VALUES (?, ?, ?, ?)",
  );
  for (const p of pictures) add.run(cardId, p.name, p.type, p.data);
  return true;
}

/** Every picture the card keeps, for a patch that adds to them. */
export function keptPictures(db: sqlite.DatabaseSync, cardId: string): Picture[] {
  return db
    .prepare("SELECT name, type, data FROM card_pictures WHERE card_id = ? ORDER BY name")
    .all(cardId) as unknown as Picture[];
}

export function hasPictures(db: sqlite.DatabaseSync, cardId: string): boolean {
  return !!db.prepare("SELECT 1 FROM card_pictures WHERE card_id = ? LIMIT 1").get(cardId);
}

export function getPicture(
  db: sqlite.DatabaseSync,
  cardId: string,
  name: string,
): Picture | undefined {
  return db
    .prepare("SELECT name, type, data FROM card_pictures WHERE card_id = ? AND name = ?")
    .get(cardId, name) as Picture | undefined;
}

/**
 * What the cards list of their pictures (of `ids`, or of every card), by card id: each name and byte size, in name
 * order. A frame loads its pictures by address, so it loads again when this changes and not otherwise.
 */
export function picturesOf(db: sqlite.DatabaseSync, ids?: string[]): Map<string, string> {
  const rows = db
    .prepare(
      `SELECT card_id, name, length(data) AS size FROM card_pictures
       ${ids ? `WHERE card_id IN (${ids.map(() => "?").join(",")})` : ""} ORDER BY card_id, name`,
    )
    .all(...(ids ?? [])) as { card_id: string; name: string; size: number }[];
  const out = new Map<string, string>();
  for (const r of rows) {
    const prev = out.get(r.card_id);
    out.set(r.card_id, `${prev ? `${prev},` : ""}${encodeURIComponent(r.name)}:${r.size}`);
  }
  return out;
}
