import { expect, test } from "bun:test";
import { LineReader } from "./lines.ts";

test("LineReader joins split chunks, splits joined ones, keeps multibyte characters whole", () => {
  const r = new LineReader();
  const bytes = new TextEncoder().encode('{"a":"é"}\n{"b":1}\n{"c"');
  expect(r.push(bytes.slice(0, 7))).toEqual([]); // cuts inside the two-byte é
  expect(r.push(bytes.slice(7))).toEqual(['{"a":"é"}', '{"b":1}']);
  expect(r.push(":2}\n\n")).toEqual(['{"c":2}']);
});
