// Starts the fixture servers: the Fixture News site and the keyless weather API. `bun fixtures/serve.ts` runs them
// on the fixed ports and prints their URLs; tests and evals call startFixtures with port 0 instead.

import { apiHandler } from "./api/index.ts";
import { siteHandler } from "./site/index.ts";

export const DEFAULT_SITE_PORT = 8401;
export const DEFAULT_API_PORT = 8402;

export type Fixtures = { siteUrl: string; apiUrl: string; stop(): void };

/** Ports default to FIXTURE_SITE_PORT / FIXTURE_API_PORT, then to 8401 and 8402. Port 0 picks a free port. */
export function startFixtures({ sitePort, apiPort }: { sitePort?: number; apiPort?: number } = {}): Fixtures {
  const site = Bun.serve({
    hostname: "127.0.0.1",
    port: sitePort ?? Number(process.env.FIXTURE_SITE_PORT ?? DEFAULT_SITE_PORT),
    fetch: siteHandler,
  });
  const api = Bun.serve({
    hostname: "127.0.0.1",
    port: apiPort ?? Number(process.env.FIXTURE_API_PORT ?? DEFAULT_API_PORT),
    fetch: apiHandler,
  });
  return {
    siteUrl: `http://127.0.0.1:${site.port}`,
    apiUrl: `http://127.0.0.1:${api.port}`,
    stop() {
      site.stop(true);
      api.stop(true);
    },
  };
}

if (import.meta.main) {
  const fixtures = startFixtures();
  console.log(`site: ${fixtures.siteUrl}`);
  console.log(`api: ${fixtures.apiUrl}`);
}
