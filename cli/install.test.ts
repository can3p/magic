import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { inflateRawSync } from "node:zlib";
import { buildMcpb, claudeCodeCommand, crc32, shellQuote } from "./install.ts";

/** A minimal zip reader that checks the structure independently of the writer. */
function readZip(buf: Uint8Array, modes?: Record<string, number>): Record<string, string> {
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const eocd = buf.length - 22;
  expect(v.getUint32(eocd, true)).toBe(0x06054b50);
  const count = v.getUint16(eocd + 10, true);
  let p = v.getUint32(eocd + 16, true);
  const out: Record<string, string> = {};
  for (let i = 0; i < count; i++) {
    expect(v.getUint32(p, true)).toBe(0x02014b50);
    const crc = v.getUint32(p + 16, true);
    const csize = v.getUint32(p + 20, true);
    const usize = v.getUint32(p + 24, true);
    const nlen = v.getUint16(p + 28, true);
    const mode = v.getUint32(p + 38, true) >>> 16;
    const lho = v.getUint32(p + 42, true);
    const name = new TextDecoder().decode(buf.subarray(p + 46, p + 46 + nlen));
    const lnlen = v.getUint16(lho + 26, true);
    const start = lho + 30 + lnlen;
    const data = inflateRawSync(buf.subarray(start, start + csize));
    expect(data.length).toBe(usize);
    expect(crc32(data)).toBe(crc);
    if (modes) modes[name] = mode & 0o7777;
    out[name] = new TextDecoder().decode(data);
    p += 46 + nlen;
  }
  return out;
}

const BUN = "/Users/a b/Applications/Magic.app/Contents/MacOS/bun";
const JS = "/Users/a b/Applications/Magic.app/Contents/Resources/app/cli/magic.js";

test("the .mcpb holds manifest.json and an executable server/magic.sh the manifest points at", () => {
  const modes: Record<string, number> = {};
  const files = readZip(buildMcpb(BUN, JS, "1.2.3"), modes);
  expect(Object.keys(files)).toEqual(["manifest.json", "server/magic.sh"]);
  expect(modes["server/magic.sh"]).toBe(0o755);
  const m = JSON.parse(files["manifest.json"] as string);
  expect(m.manifest_version).toBe("0.3");
  expect(m.name).toBe("magic");
  expect(m.version).toBe("1.2.3");
  expect(typeof m.description).toBe("string");
  expect(m.author.name).toBeTruthy();
  expect(m.server.type).toBe("binary");
  expect(m.server.entry_point).toBe("server/magic.sh");
  expect(m.server.mcp_config).toEqual({
    command: "/bin/sh",
    args: [`\${__dirname}/server/magic.sh`],
    env: {},
  });
});

test("the extracted magic.sh runs exactly <bun> <magic.js> mcp, paths with spaces and quotes intact", () => {
  const dir = mkdtempSync(join(tmpdir(), "mcpb-run-"));
  const bun = join(dir, "it's a dir", "bun");
  const js = join(dir, "my app", "magic.js");
  mkdirSync(dirname(bun), { recursive: true });
  mkdirSync(dirname(js), { recursive: true });
  writeFileSync(bun, '#!/bin/sh\nfor a in "$@"; do printf "[%s]" "$a"; done\n', { mode: 0o755 });
  writeFileSync(js, "");
  const script = join(dir, "magic.sh");
  writeFileSync(script, readZip(buildMcpb(bun, js))["server/magic.sh"] as string);
  const r = Bun.spawnSync(["/bin/sh", script]);
  expect(r.stdout.toString()).toBe(`[${js}][mcp]`);
});

test("the .mcpb is a zip that unzip accepts", () => {
  const dir = mkdtempSync(join(tmpdir(), "mcpb-"));
  const file = join(dir, "magic.mcpb");
  writeFileSync(file, buildMcpb(BUN, JS));
  const r = Bun.spawnSync(["unzip", "-t", file]);
  if (r.exitCode === 127 || r.exitCode === null) return; // unzip not installed
  expect(r.stdout.toString()).toContain("No errors detected");
});

test("crc32 matches the known check value", () => {
  expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
});

test("the Claude Code line quotes paths with spaces and quotes", () => {
  expect(claudeCodeCommand(BUN, JS)).toBe(`claude mcp add -s user magic -- '${BUN}' '${JS}' mcp`);
  expect(claudeCodeCommand("/a/bun", "/a/magic.js")).toBe(
    "claude mcp add -s user magic -- /a/bun /a/magic.js mcp",
  );
  expect(shellQuote("it's")).toBe(`'it'\\''s'`);
});

test("the quoted line round-trips through a real shell", () => {
  const tricky = "/tmp/a b/it's $HOME/bun";
  const out = Bun.spawnSync(["sh", "-c", `printf '%s\\n' ${shellQuote(tricky)}`]).stdout.toString();
  expect(out).toBe(`${tricky}\n`);
});
