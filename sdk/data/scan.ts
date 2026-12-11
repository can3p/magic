// Just enough SQL lexing to vet a query and find the tables it names: strings, quoted identifiers and
// comments are skipped, so a `;` or a table name inside them does not count.

export type Scan = { words: string[]; semicolons: number[]; end: number };

export function scan(sql: string): Scan {
  const words: string[] = [];
  const semicolons: number[] = [];
  let i = 0;
  let end = 0; // index after the last token that is not a comment or `;`
  const n = sql.length;
  while (i < n) {
    const c = sql[i] as string;
    const next = sql[i + 1];
    if (c === "-" && next === "-") {
      while (i < n && sql[i] !== "\n") i++;
    } else if (c === "/" && next === "*") {
      const close = sql.indexOf("*/", i + 2);
      i = close < 0 ? n : close + 2;
    } else if (c === "'" || c === '"' || c === "`" || c === "[") {
      const q = c === "[" ? "]" : c;
      let j = i + 1;
      let text = "";
      while (j < n) {
        if (sql[j] === q) {
          if (q !== "]" && sql[j + 1] === q) {
            text += q;
            j += 2;
            continue;
          }
          break;
        }
        text += sql[j];
        j++;
      }
      if (c !== "'") words.push(text.toLowerCase());
      i = j + 1;
      end = i;
    } else if (c === ";") {
      semicolons.push(i);
      i++;
    } else if (/[A-Za-z0-9_$]/.test(c)) {
      let j = i;
      while (j < n && /[A-Za-z0-9_$]/.test(sql[j] as string)) j++;
      words.push(sql.slice(i, j).toLowerCase());
      i = j;
      end = i;
    } else {
      if (!/\s/.test(c)) end = i + 1;
      i++;
    }
  }
  return { words, semicolons, end };
}

/** Throws unless `sql` is one SELECT or WITH statement (a trailing `;` is fine). SQLite's `query_only` is the second lock. */
export function assertReadOnly(sql: string): Scan {
  const s = scan(sql);
  const first = s.words[0];
  if (first !== "select" && first !== "with") {
    throw new Error("query() runs one SELECT (or WITH ... SELECT) statement; it cannot change data");
  }
  if (s.semicolons.some((p) => p < s.end))
    throw new Error("query() runs a single statement; remove the extra ';'");
  return s;
}
