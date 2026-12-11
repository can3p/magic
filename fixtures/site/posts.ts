// The "Fixture News" posts: 60 of them from a fixed seed, 20 to a page. Points run 1 to 500, so some are
// below 100 and some above, and dates fall between 2026-11-01 and 2026-12-10.

import { mulberry32, pick } from "../rng.ts";

export type Post = {
  id: number;
  title: string;
  points: number;
  /** ISO 8601, UTC. */
  date: string;
  body: string;
};

export const POSTS_PER_PAGE = 20;
export const PAGE_COUNT = 3;
export const FIRST_ID = 1001;

const SUBJECTS = [
  "A small team",
  "Researchers",
  "An open-source maintainer",
  "The city council",
  "A startup",
  "Engineers",
  "A museum",
  "Volunteers",
  "A school",
  "The local library",
];
const VERBS = [
  "ships",
  "rebuilds",
  "publishes",
  "rewrites",
  "measures",
  "opens",
  "explains",
  "tests",
  "archives",
  "maps",
];
const OBJECTS = [
  "a faster compiler",
  "the bridge survey",
  "a tool for reading old maps",
  "notes on sea level data",
  "a bicycle route planner",
  "an offline dictionary",
  "a benchmark for small models",
  "the harbour timetable",
  "a guide to dune restoration",
  "a font for road signs",
];

function makePosts(): Post[] {
  const rnd = mulberry32(7);
  return Array.from({ length: POSTS_PER_PAGE * PAGE_COUNT }, (_, i) => {
    const minute = Math.floor(rnd() * 40 * 24 * 60);
    const date = new Date(Date.UTC(2026, 10, 1) + minute * 60_000).toISOString().replace(".000Z", "Z");
    const subject = pick(rnd, SUBJECTS);
    const verb = pick(rnd, VERBS);
    const object = pick(rnd, OBJECTS);
    return {
      id: FIRST_ID + i,
      title: `${subject} ${verb} ${object}`,
      points: 1 + Math.floor(rnd() * 500),
      date,
      body: `${subject} ${verb} ${object}. This is fixture text, not a real story.`,
    };
  });
}

export const POSTS: readonly Post[] = makePosts();

/** The posts on page `n` (1-based). Empty outside 1 to PAGE_COUNT. */
export function pageOf(n: number): readonly Post[] {
  if (!Number.isInteger(n) || n < 1 || n > PAGE_COUNT) return [];
  return POSTS.slice((n - 1) * POSTS_PER_PAGE, n * POSTS_PER_PAGE);
}
