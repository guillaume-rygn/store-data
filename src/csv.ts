import { createGzip, createGunzip } from "node:zlib";
import { createReadStream, createWriteStream, renameSync, rmSync } from "node:fs";
import { createInterface } from "node:readline";
import { once } from "node:events";

// readline also splits on U+2028/U+2029, so strip them with CR/LF.
const clean = (v: unknown) => (v === null || v === undefined ? "" : String(v).replace(/[\r\n\u2028\u2029]+/g, " "));
const quote = (s: string) => (/[",]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

// Stream rows into a gzipped CSV with a header line. Returns the row count.
// Writes to PATH.tmp and renames at the end: an interrupted export never leaves a truncated file.
export async function writeCsvGz(path: string, columns: string[], rows: Iterable<Record<string, unknown>>) {
  const tmp = `${path}.tmp`;
  try {
    const n = await writeTo(tmp, columns, rows);
    renameSync(tmp, path);
    return n;
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

async function writeTo(path: string, columns: string[], rows: Iterable<Record<string, unknown>>) {
  const gz = createGzip({ level: 9 });
  const out = gz.pipe(createWriteStream(path));
  let n = 0, buf: string[] = [columns.join(",")];
  const flush = async () => {
    if (!gz.write(buf.join("\n") + "\n")) await once(gz, "drain");
    buf = [];
  };
  for (const r of rows) {
    buf.push(columns.map((c) => quote(clean(r[c]))).join(","));
    n++;
    if (buf.length >= 5000) await flush();
  }
  await flush();
  gz.end();
  await once(out, "finish");
  return n;
}

function parseLine(line: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i <= line.length) {
    if (line[i] === '"') {
      let s = "";
      i++;
      while (i < line.length) {
        if (line[i] === '"' && line[i + 1] === '"') { s += '"'; i += 2; }
        else if (line[i] === '"') { i++; break; }
        else s += line[i++];
      }
      out.push(s);
      i++; // comma
    } else {
      const j = line.indexOf(",", i);
      const end = j === -1 ? line.length : j;
      out.push(line.slice(i, end));
      i = end + 1;
    }
  }
  return out;
}

// Yield each data row as { column: string } ("" for empty fields).
// A corrupt or truncated file throws (readline alone would not surface gunzip errors).
export async function* readCsvGz(path: string): AsyncGenerator<Record<string, string>> {
  const file = createReadStream(path);
  const gunzip = createGunzip();
  let failure: Error | null = null;
  const rl = createInterface({ input: gunzip, crlfDelay: Infinity });
  const fail = (err: Error) => { failure ??= err; rl.close(); };
  file.on("error", fail);
  gunzip.on("error", fail);
  rl.on("error", fail);
  file.pipe(gunzip);
  let header: string[] | null = null;
  for await (const line of rl) {
    if (failure) break;
    if (!line) continue;
    const cells = parseLine(line);
    if (!header) { header = cells; continue; }
    const row: Record<string, string> = {};
    header.forEach((h, k) => (row[h] = cells[k] ?? ""));
    yield row;
  }
  if (failure) throw new Error(`${path}: ${(failure as Error).message}`);
}
