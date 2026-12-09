// <dataDir>/registry.json: each app's port and window frame (machine-local), written only by the core.
import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { Registry } from "./contracts.ts";

export async function loadRegistry(file: string): Promise<Registry> {
  const f = Bun.file(file);
  if (!(await f.exists())) return { version: 1, apps: {} };
  try {
    const r = (await f.json()) as Registry;
    if (r?.version === 1 && r.apps && typeof r.apps === "object") return r;
    throw new Error("not a version 1 registry");
  } catch (e) {
    console.error(`registry unreadable (${(e as Error).message}); moving it aside and starting empty`);
    await rename(file, `${file}.corrupt`);
    return { version: 1, apps: {} };
  }
}

export async function saveRegistry(file: string, registry: Registry): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  await writeFile(tmp, `${JSON.stringify(registry, null, 2)}\n`);
  await rename(tmp, file);
}
