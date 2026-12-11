// Connecting an agent to Magic: the .mcpb bundle Claude Desktop installs, and the `claude mcp add` line.
// Pure: the host passes the absolute paths of the app's bun binary and the bundled magic.js.
import { deflateRawSync } from "node:zlib";

export const MCP_SERVER_NAME = "magic";

/** POSIX single-quote: safe for any path, including spaces and quotes. */
export function shellQuote(s: string): string {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(s) ? s : `'${s.replaceAll("'", `'\\''`)}'`;
}

/** The line to paste into a terminal to add Magic to Claude Code, in user scope so it works in every folder. */
export function claudeCodeCommand(bun: string, magicJs: string): string {
  return `claude mcp add -s user ${MCP_SERVER_NAME} -- ${shellQuote(bun)} ${shellQuote(magicJs)} mcp`;
}

export const LAUNCHER_PATH = "server/magic.sh";

/** The script inside the bundle: runs `<bun> <magicJs> mcp`, paths single-quote-escaped. */
export function launcherScript(bun: string, magicJs: string): string {
  const q = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;
  return `#!/bin/sh\nexec ${q(bun)} ${q(magicJs)} mcp "$@"\n`;
}

/**
 * The MCPB manifest (spec 0.3, github.com/modelcontextprotocol/mcpb MANIFEST.md). The bundle is
 * self-contained: the server is server/magic.sh, which execs the app's bun on the bundled magic.js.
 */
export function mcpbManifest(version = "0.0.0-dev"): Record<string, unknown> {
  return {
    manifest_version: "0.3",
    name: MCP_SERVER_NAME,
    display_name: "Magic",
    version,
    description: "Build and change desktop apps live with Magic.",
    author: { name: "Magic" },
    server: {
      type: "binary",
      entry_point: LAUNCHER_PATH,
      mcp_config: { command: "/bin/sh", args: [`\${__dirname}/${LAUNCHER_PATH}`], env: {} },
    },
  };
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of data) c = (CRC_TABLE[(c ^ b) & 0xff] as number) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** A zip archive of the given files (deflated), no dependencies. */
export function zip(files: { name: string; data: Uint8Array; mode?: number }[]): Uint8Array {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  // DOS date 2020-01-01 00:00, fixed so the output is reproducible.
  const time = 0;
  const date = ((2020 - 1980) << 9) | (1 << 5) | 1;
  for (const f of files) {
    const name = enc.encode(f.name);
    const comp = deflateRawSync(f.data);
    const crc = crc32(f.data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true); // UTF-8 names
    local.setUint16(8, 8, true); // deflate
    local.setUint16(10, time, true);
    local.setUint16(12, date, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, comp.length, true);
    local.setUint32(22, f.data.length, true);
    local.setUint16(26, name.length, true);
    parts.push(new Uint8Array(local.buffer), name, comp);
    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true);
    cd.setUint16(4, 20, true);
    cd.setUint16(4, (3 << 8) | 20, true); // made by Unix, so the mode below applies
    cd.setUint16(6, 20, true);
    cd.setUint16(8, 0x0800, true);
    cd.setUint16(10, 8, true);
    cd.setUint16(12, time, true);
    cd.setUint16(14, date, true);
    cd.setUint32(16, crc, true);
    cd.setUint32(20, comp.length, true);
    cd.setUint32(24, f.data.length, true);
    cd.setUint16(28, name.length, true);
    cd.setUint32(38, ((f.mode ?? 0o644) | 0o100000) * 65536, true);
    cd.setUint32(42, offset, true);
    central.push(new Uint8Array(cd.buffer), name);
    offset += 30 + name.length + comp.length;
  }
  const cdSize = central.reduce((n, p) => n + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, cdSize, true);
  end.setUint32(16, offset, true);
  const all = [...parts, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of all) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** The .mcpb for Claude Desktop: a zip holding manifest.json and the executable server/magic.sh. */
export function buildMcpb(bun: string, magicJs: string, version?: string): Uint8Array {
  const enc = new TextEncoder();
  const manifest = `${JSON.stringify(mcpbManifest(version), null, 2)}\n`;
  return zip([
    { name: "manifest.json", data: enc.encode(manifest) },
    { name: LAUNCHER_PATH, data: enc.encode(launcherScript(bun, magicJs)), mode: 0o755 },
  ]);
}
