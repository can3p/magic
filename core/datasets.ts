// Bundled-dataset validation (task C), run by the store before a write is saved: for every
// `data/<name>/` the write touches, `dataset.json` must be a valid DatasetJson whose `file` exists in
// that folder, whose id column exists and is unique. Reads data, never runs it.
import { Database } from "bun:sqlite";
import { DATA_PREFIX, MAX_DATA_FILE_BYTES, TABLE_NAME, type WriteError } from "./contracts.ts";

/** Reads a file of the candidate tree (after the write's changes); undefined if it doesn't exist. */
export type ReadCandidate = (path: string) => Promise<Uint8Array | undefined>;

const FORMATS = ["csv", "json", "sqlite"];
const TYPES = ["text", "integer", "real"];
const decoder = new TextDecoder("utf-8", { fatal: true });

class Bad extends Error {}

/** RFC 4180: quoted fields with `""` escapes and embedded newlines; CRLF or LF rows. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let i = 0;
  if (text.charCodeAt(0) === 0xfeff) i = 1;
  let started = false; // the current row has any content
  for (; i < text.length; i++) {
    const ch = text[i] as string;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
    } else if (ch === '"' && field === "") {
      quoted = true;
      started = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
      started = true;
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      if (started || field !== "") {
        row.push(field);
        rows.push(row);
      }
      row = [];
      field = "";
      started = false;
    } else {
      field += ch;
      started = true;
    }
  }
  if (quoted) throw new Bad("a quoted CSV field is never closed (missing closing double quote)");
  if (started || field !== "") {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

type Column = { names: string[]; ids: unknown[]; rows: number };

function readCsv(bytes: Uint8Array, idCol: string): Column {
  const all = parseCsv(decoder.decode(bytes));
  const header = all[0];
  if (!header) throw new Bad("the CSV file is empty; it needs a header row");
  const idx = header.indexOf(idCol);
  if (idx < 0) throw new Bad(`id column "${idCol}" is not in the CSV header (${header.join(", ")})`);
  const ids: unknown[] = [];
  for (let r = 1; r < all.length; r++) {
    const row = all[r] as string[];
    if (row.length !== header.length)
      throw new Bad(`CSV line ${r + 1} has ${row.length} fields, the header has ${header.length}`);
    ids.push(row[idx]);
  }
  return { names: header, ids, rows: ids.length };
}

function readJson(bytes: Uint8Array, idCol: string): Column {
  let data: unknown;
  try {
    data = JSON.parse(decoder.decode(bytes));
  } catch (e) {
    throw new Bad(`the JSON file does not parse: ${(e as Error).message}`);
  }
  if (!Array.isArray(data)) throw new Bad("the JSON file must be an array of flat objects");
  const names = new Set<string>();
  const ids: unknown[] = [];
  data.forEach((o, i) => {
    if (o === null || typeof o !== "object" || Array.isArray(o))
      throw new Bad(`JSON item ${i} is not an object`);
    for (const [k, v] of Object.entries(o)) {
      if (v !== null && typeof v === "object")
        throw new Bad(`JSON item ${i}, key "${k}" is nested; objects must be flat`);
      names.add(k);
    }
    ids.push((o as Record<string, unknown>)[idCol]);
  });
  if (data.length > 0 && !names.has(idCol))
    throw new Bad(`id column "${idCol}" is in no item of the JSON file`);
  return { names: [...names], ids, rows: data.length };
}

const quoteIdent = (s: string) => `"${s.replaceAll('"', '""')}"`;

function readSqlite(bytes: Uint8Array, table: string, idCol: string): Column {
  let db: Database;
  try {
    db = Database.deserialize(bytes);
  } catch (e) {
    throw new Bad(`the file is not a readable SQLite database: ${(e as Error).message}`);
  }
  try {
    const cols = db.query(`PRAGMA table_info(${quoteIdent(table)})`).all() as { name: string }[];
    if (cols.length === 0)
      throw new Bad(`the SQLite file has no table "${table}"; set "table" in dataset.json`);
    const names = cols.map((c) => c.name);
    if (!names.includes(idCol))
      throw new Bad(`id column "${idCol}" is not in table "${table}" (${names.join(", ")})`);
    const rows = db.query(`SELECT ${quoteIdent(idCol)} AS id FROM ${quoteIdent(table)}`).all() as {
      id: unknown;
    }[];
    return { names, ids: rows.map((r) => r.id), rows: rows.length };
  } catch (e) {
    if (e instanceof Bad) throw e;
    throw new Bad(`reading the SQLite file failed: ${(e as Error).message}`);
  } finally {
    db.close();
  }
}

function checkIds(ids: unknown[], idCol: string): void {
  const seen = new Map<string, number>();
  for (let i = 0; i < ids.length; i++) {
    const v = ids[i];
    if (
      v === null ||
      v === undefined ||
      v === "" ||
      (typeof v !== "string" && typeof v !== "number" && typeof v !== "bigint")
    )
      throw new Bad(
        `row ${i + 1} has no usable "${idCol}" value (null, empty or not a string/number); every row needs a stable id`,
      );
    const key = `${typeof v === "string" ? "s" : "n"}:${String(v)}`;
    const first = seen.get(key);
    if (first !== undefined)
      throw new Bad(`id "${String(v)}" in column "${idCol}" is not unique (rows ${first} and ${i + 1})`);
    seen.set(key, i + 1);
  }
}

/** Validate one dataset; returns the message of the first problem, or undefined. */
async function checkOne(read: ReadCandidate, name: string, raw: Uint8Array): Promise<string | undefined> {
  const dir = `${DATA_PREFIX}${name}/`;
  try {
    let json: unknown;
    try {
      json = JSON.parse(decoder.decode(raw));
    } catch (e) {
      throw new Bad(`dataset.json is not valid JSON: ${(e as Error).message}`);
    }
    if (json === null || typeof json !== "object" || Array.isArray(json))
      throw new Bad("dataset.json must be a JSON object");
    const d = json as Record<string, unknown>;
    const str = (k: string): string => {
      if (typeof d[k] !== "string" || d[k] === "")
        throw new Bad(`dataset.json "${k}" must be a non-empty string`);
      return d[k] as string;
    };
    if (str("name") !== name)
      throw new Bad(`dataset.json "name" is "${d.name}" but the folder is "${name}"; they must be equal`);
    if (!TABLE_NAME.test(name))
      throw new Bad(
        `dataset name "${name}" must match ${TABLE_NAME} (lowercase letters, digits, underscore)`,
      );
    const file = str("file");
    if (file.includes("/") || file.includes("\\") || file === "." || file === ".." || file.startsWith("."))
      throw new Bad(`dataset.json "file" ("${file}") must be a plain file name in ${dir}, not a path`);
    const format = d.format;
    if (typeof format !== "string" || !FORMATS.includes(format))
      throw new Bad(`dataset.json "format" must be one of ${FORMATS.join(", ")}`);
    const idCol = str("id");
    if (typeof d.version !== "string" && typeof d.version !== "number")
      throw new Bad(`dataset.json "version" must be a string or number`);
    if (d.table !== undefined && (typeof d.table !== "string" || d.table === ""))
      throw new Bad(`dataset.json "table" must be a non-empty string`);
    if (d.rows !== undefined && (!Number.isInteger(d.rows) || (d.rows as number) < 0))
      throw new Bad(`dataset.json "rows" must be a non-negative integer`);
    for (const k of ["source", "license", "recipe"])
      if (d[k] !== undefined && typeof d[k] !== "string")
        throw new Bad(`dataset.json "${k}" must be a string`);
    if (d.columns !== undefined) {
      if (!Array.isArray(d.columns))
        throw new Bad(`dataset.json "columns" must be an array of {name, type?}`);
      for (const c of d.columns as unknown[]) {
        const cc = c as { name?: unknown; type?: unknown } | null;
        if (
          !cc ||
          typeof cc.name !== "string" ||
          (cc.type !== undefined && !TYPES.includes(cc.type as string))
        )
          throw new Bad(
            `dataset.json "columns" entries need a string "name" and an optional "type" of ${TYPES.join(", ")}`,
          );
      }
    }

    const bytes = await read(dir + file);
    if (!bytes) throw new Bad(`"file" ("${file}") does not exist in ${dir}; write it there`);
    if (bytes.byteLength > MAX_DATA_FILE_BYTES)
      throw new Bad(`${file} is ${bytes.byteLength} bytes; the limit is ${MAX_DATA_FILE_BYTES}`);

    const col =
      format === "csv"
        ? readCsv(bytes, idCol)
        : format === "json"
          ? readJson(bytes, idCol)
          : readSqlite(bytes, typeof d.table === "string" ? d.table : name, idCol);
    checkIds(col.ids, idCol);
    if (d.rows !== undefined && d.rows !== col.rows)
      throw new Bad(`dataset.json "rows" is ${d.rows} but ${file} has ${col.rows} rows`);
    for (const c of (d.columns ?? []) as { name: string }[])
      if (!col.names.includes(c.name))
        throw new Bad(
          `dataset.json "columns" lists "${c.name}", which is not in ${file} (${col.names.join(", ")})`,
        );
    return undefined;
  } catch (e) {
    if (e instanceof Bad) return e.message;
    return `could not read the dataset: ${(e as Error).message}`;
  }
}

/**
 * Errors (kind "dataset") for the datasets touched by `changedPaths` (written or deleted paths). A
 * `data/<name>/` folder whose files are all deleted is fine (the dataset is gone).
 */
export async function checkDatasets(read: ReadCandidate, changedPaths: string[]): Promise<WriteError[]> {
  const touched = new Map<string, string[]>();
  for (const p of changedPaths) {
    if (!p.startsWith(DATA_PREFIX)) continue;
    const rest = p.slice(DATA_PREFIX.length);
    const slash = rest.indexOf("/");
    if (slash <= 0) continue;
    const name = rest.slice(0, slash);
    touched.set(name, [...(touched.get(name) ?? []), p]);
  }
  const errors: WriteError[] = [];
  for (const [name, paths] of touched) {
    const path = `${DATA_PREFIX}${name}/dataset.json`;
    const err = (message: string) => errors.push({ kind: "dataset", path, message });
    const raw = await read(path);
    if (!raw) {
      let alive = false;
      for (const p of paths) if (p !== path && (await read(p))) alive = true;
      if (alive)
        err(
          `${DATA_PREFIX}${name}/ has files but no dataset.json; add one (name, file, format, id, version) or delete the folder`,
        );
      continue;
    }
    const msg = await checkOne(read, name, raw);
    if (msg) err(msg);
  }
  return errors;
}
