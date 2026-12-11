// A keyless weather API for the fixtures. GET /cities lists the twelve cities; GET /forecast?city=<name> gives
// the current conditions and five days for one of them (case-insensitive). Answers are deterministic JSON.

import { mulberry32, pick } from "../rng.ts";

export const CITIES: readonly { city: string; country: string; baseC: number }[] = [
  { city: "Amsterdam", country: "NL", baseC: 6 },
  { city: "Berlin", country: "DE", baseC: 4 },
  { city: "Paris", country: "FR", baseC: 7 },
  { city: "Madrid", country: "ES", baseC: 9 },
  { city: "Rome", country: "IT", baseC: 11 },
  { city: "Lisbon", country: "PT", baseC: 13 },
  { city: "Vienna", country: "AT", baseC: 3 },
  { city: "Warsaw", country: "PL", baseC: 1 },
  { city: "Stockholm", country: "SE", baseC: -1 },
  { city: "Oslo", country: "NO", baseC: -2 },
  { city: "Dublin", country: "IE", baseC: 8 },
  { city: "Athens", country: "GR", baseC: 12 },
];

const CONDITIONS = ["sunny", "partly cloudy", "cloudy", "rain", "snow", "fog", "windy"] as const;
const FIRST_DAY = Date.UTC(2026, 11, 14);
const DAYS = 5;

const round1 = (x: number): number => Math.round(x * 10) / 10;

function forecastFor(index: number) {
  const { city, country, baseC } = CITIES[index] as (typeof CITIES)[number];
  const rnd = mulberry32(100 + index);
  const current = {
    tempC: round1(baseC + (rnd() * 6 - 3)),
    condition: pick(rnd, CONDITIONS),
  };
  const days = Array.from({ length: DAYS }, (_, i) => {
    const minC = round1(baseC - 3 + rnd() * 4);
    const maxC = round1(minC + 2 + rnd() * 6);
    return {
      date: new Date(FIRST_DAY + i * 86_400_000).toISOString().slice(0, 10),
      minC,
      maxC,
      condition: pick(rnd, CONDITIONS),
    };
  });
  return { city, country, current, days };
}

function json(body: unknown, status = 200): Response {
  return new Response(`${JSON.stringify(body, null, 2)}\n`, {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

export function apiHandler(req: Request): Response {
  if (req.method !== "GET" && req.method !== "HEAD") {
    return json({ error: "method not allowed" }, 405);
  }
  const url = new URL(req.url);

  if (url.pathname === "/cities") {
    return json({ cities: CITIES.map(({ city, country }) => ({ city, country })) });
  }

  if (url.pathname === "/forecast") {
    const asked = url.searchParams.get("city")?.trim() ?? "";
    const wanted = asked.toLowerCase();
    if (!asked) return json({ error: "missing query parameter: city" }, 400);
    const index = CITIES.findIndex((c) => c.city.toLowerCase() === wanted);
    if (index < 0) return json({ error: `unknown city: ${asked}` }, 404);
    return json(forecastFor(index));
  }

  return json({ error: `no such route: ${url.pathname}` }, 404);
}
