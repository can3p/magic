// <dataDir>/registry.json: each app's port and window frame (machine-local), written only by the core.
import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { DEFAULT_PINS, type Registry } from "./contracts.ts";

type RegistryV1 = { version: 1; apps: Record<string, Omit<Registry["apps"][string], "id" | "pins">> };

/** A version 1 registry predates app ids and pins: each app keeps its name as id, with default pins. */
export function upgrade(r: RegistryV1): Registry {
  const apps: Registry["apps"] = {};
  for (const [name, a] of Object.entries(r.apps)) apps[name] = { ...a, id: name, pins: { ...DEFAULT_PINS } };
  return { version: 2, apps };
}

export async function loadRegistry(file: string): Promise<Registry> {
  const f = Bun.file(file);
  if (!(await f.exists())) return { version: 2, apps: {} };
  try {
    const r = (await f.json()) as Registry | RegistryV1;
    if (!r?.apps || typeof r.apps !== "object") throw new Error("not a registry");
    if (r.version === 2) return r;
    if (r.version === 1) return upgrade(r);
    throw new Error(`unknown registry version ${String((r as { version: unknown }).version)}`);
  } catch (e) {
    console.error(`registry unreadable (${(e as Error).message}); moving it aside and starting empty`);
    await rename(file, `${file}.corrupt`);
    return { version: 2, apps: {} };
  }
}

export async function saveRegistry(file: string, registry: Registry): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  await writeFile(tmp, `${JSON.stringify(registry, null, 2)}\n`);
  await rename(tmp, file);
}
