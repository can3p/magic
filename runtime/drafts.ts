import { describe } from "./snapshot.ts";

/** What a field held when a swap began. */
export type Draft = {
  key: string;
  kind: "text" | "check" | "select" | "multi";
  value: string;
  checked: boolean;
  values: string[];
  start?: number;
  end?: number;
};

type Field = HTMLInputElement & HTMLSelectElement & HTMLTextAreaElement;

const NEVER = new Set(["password", "file", "hidden", "button", "submit", "reset", "image"]);
const CHECKS = new Set(["checkbox", "radio"]);

function fields(doc: Document): Field[] {
  return Array.from(doc.querySelectorAll("input, textarea, select")).filter((el) => {
    const tag = el.tagName.toLowerCase();
    return !(tag === "input" && NEVER.has((el as HTMLInputElement).type));
  }) as unknown as Field[];
}

/** Identity that survives a re-render of new code: role, accessible name and the index among the same; else id or name attribute. */
function keyed(doc: Document): [string, Field][] {
  const seen = new Map<string, number>();
  const out: [string, Field][] = [];
  for (const el of fields(doc)) {
    const d = describe(el);
    let base: string;
    if (d?.name) base = `${d.role}|${d.name}`;
    else if (el.id) base = `id|${el.id}`;
    else if (el.getAttribute("name")) base = `name|${el.getAttribute("name")}`;
    else continue;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    out.push([`${base}|${n}`, el]);
  }
  return out;
}

const kindOf = (el: Field): Draft["kind"] =>
  el.tagName.toLowerCase() === "select"
    ? el.multiple
      ? "multi"
      : "select"
    : CHECKS.has(el.type)
      ? "check"
      : "text";

const selected = (el: Field) =>
  Array.from(el.options ?? [])
    .filter((o) => o.selected)
    .map((o) => o.value);

export function recordDrafts(doc: Document): Draft[] {
  return keyed(doc).map(([key, el]) => {
    const kind = kindOf(el);
    return {
      key,
      kind,
      value: kind === "multi" ? "" : el.value,
      checked: kind === "check" ? el.checked : false,
      values: kind === "multi" ? selected(el) : [],
      start: kind === "text" && typeof el.selectionStart === "number" ? el.selectionStart : undefined,
      end: kind === "text" && typeof el.selectionEnd === "number" ? el.selectionEnd : undefined,
    };
  });
}

function setNative(el: Field, prop: "value" | "checked", v: string | boolean) {
  for (let p = Object.getPrototypeOf(el); p; p = Object.getPrototypeOf(p)) {
    const set = Object.getOwnPropertyDescriptor(p, prop)?.set;
    if (set) {
      set.call(el, v);
      return;
    }
  }
}

/**
 * Puts recorded values back into the fields of the new generation, the way a user would, so the app's
 * onInput/onChange handlers update its state. A field is restored only when its value is still what the new
 * render gave it (a field in `touched` was changed by the user since, and wins) and differs from the draft.
 */
export function restoreDrafts(win: Window, drafts: Draft[], touched: ReadonlySet<Element>): void {
  const byKey = new Map(keyed(win.document));
  const fire = (el: Field, types: string[]) => {
    for (const t of types)
      el.dispatchEvent(new (win as unknown as { Event: typeof Event }).Event(t, { bubbles: true }));
  };
  for (const d of drafts) {
    const el = byKey.get(d.key);
    if (!el || touched.has(el) || kindOf(el) !== d.kind) continue;
    if (d.kind === "check") {
      if (el.checked === d.checked) continue;
      setNative(el, "checked", d.checked);
      fire(el, ["input", "change"]);
    } else if (d.kind === "multi") {
      const now = selected(el);
      if (now.join("\0") === d.values.join("\0")) continue;
      for (const o of Array.from(el.options)) o.selected = d.values.includes(o.value);
      fire(el, ["input", "change"]);
    } else {
      if (el.value === d.value) continue;
      if (d.kind === "select" && !Array.from(el.options).some((o) => o.value === d.value)) continue;
      setNative(el, "value", d.value);
      fire(el, ["input", "change"]);
      if (d.kind === "text" && d.start !== undefined && d.end !== undefined) {
        try {
          el.setSelectionRange(d.start, d.end);
        } catch {
          // not a text field
        }
      }
    }
  }
}
