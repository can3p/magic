// The a11y-text-v1 snapshot of a DOM subtree (format: SNAPSHOT_FORMAT in core/contracts.ts).

import { SNAPSHOT_MAX_CHARS } from "../core/contracts.ts";

const SKIP_TAGS = new Set([
  "script",
  "style",
  "template",
  "noscript",
  "head",
  "title",
  "meta",
  "link",
  "caption",
]);
const ELEMENT = 1;
const TEXT = 3;
const CUT_LINE = "… (cut)";

type El = Element & {
  value?: string;
  checked?: boolean;
  type?: string;
  selectedOptions?: ArrayLike<Element>;
};

const collapse = (s: string | null | undefined): string => (s ?? "").replace(/\s+/g, " ").trim();
const quote = (s: string): string => JSON.stringify(s);
const tagOf = (el: Element): string => el.tagName.toLowerCase();

function isHidden(el: Element): boolean {
  if (el.hasAttribute("hidden") || el.getAttribute("aria-hidden") === "true") return true;
  const view = el.ownerDocument.defaultView;
  const style = view?.getComputedStyle(el);
  const inline = (el as HTMLElement).style;
  const display = style?.display || inline?.display;
  const visibility = style?.visibility || inline?.visibility;
  return display === "none" || visibility === "hidden";
}

/** Text of a subtree as a person would read it, hidden nodes and scripts left out. */
function textOf(node: Node, skip?: Node): string {
  if (node === skip) return "";
  if (node.nodeType === TEXT) return node.textContent ?? "";
  if (node.nodeType !== ELEMENT) return "";
  const el = node as Element;
  if (SKIP_TAGS.has(tagOf(el)) || isHidden(el)) return "";
  const t = tagOf(el);
  if (t === "img") return el.getAttribute("alt") ?? "";
  if (t === "input" || t === "select" || t === "textarea") return "";
  let out = "";
  for (const c of Array.from(el.childNodes)) out += ` ${textOf(c, skip)} `;
  return out;
}

function labelsFor(el: Element): Element[] {
  const doc = el.ownerDocument;
  const out: Element[] = [];
  const id = el.getAttribute("id");
  if (id) {
    for (const l of Array.from(doc.getElementsByTagName("label"))) {
      if (l.getAttribute("for") === id) out.push(l);
    }
  }
  const wrap = el.closest("label");
  if (wrap && !out.includes(wrap)) out.push(wrap);
  return out;
}

function accessibleName(el: El, fromContent: boolean): string {
  const by = el.getAttribute("aria-labelledby");
  if (by) {
    const doc = el.ownerDocument;
    const names = by
      .split(/\s+/)
      .map((id) => doc.getElementById(id))
      .filter((n): n is HTMLElement => n !== null)
      .map((n) => collapse(textOf(n)));
    const joined = collapse(names.join(" "));
    if (joined) return joined;
  }
  const aria = collapse(el.getAttribute("aria-label"));
  if (aria) return aria;
  const labels = collapse(
    labelsFor(el)
      .map((l) => textOf(l, el))
      .join(" "),
  );
  if (labels) return labels;
  const alt = collapse(el.getAttribute("alt"));
  if (alt) return alt;
  const title = collapse(el.getAttribute("title"));
  if (title) return title;
  if (fromContent) return collapse(textOf(el));
  return collapse(el.getAttribute("placeholder"));
}

const KNOWN_ROLES = new Set([
  "heading",
  "button",
  "link",
  "textbox",
  "checkbox",
  "radio",
  "switch",
  "combobox",
  "list",
  "listitem",
  "img",
  "tablist",
  "tab",
  "tabpanel",
  "dialog",
  "table",
  "row",
  "columnheader",
  "cell",
]);

function roleOf(el: El): string | null {
  const explicit = collapse(el.getAttribute("role")).split(" ")[0];
  if (explicit && KNOWN_ROLES.has(explicit)) return explicit;
  const t = tagOf(el);
  if (/^h[1-6]$/.test(t)) return "heading";
  if (t === "button") return "button";
  if (t === "a") return el.hasAttribute("href") ? "link" : null;
  if (t === "ul" || t === "ol") return "list";
  if (t === "li") return "listitem";
  if (t === "img") return "img";
  if (t === "table") return "table";
  if (t === "tr") return "row";
  if (t === "th") return el.getAttribute("scope") === "row" ? "cell" : "columnheader";
  if (t === "td") return "cell";
  if (t === "select") return "combobox";
  if (t === "textarea") return "textbox";
  if (t === "input") {
    const type = (el.getAttribute("type") ?? "text").toLowerCase();
    if (type === "hidden") return null;
    if (type === "button" || type === "submit" || type === "reset" || type === "image") return "button";
    if (type === "checkbox" || type === "radio") return type;
    return "textbox";
  }
  return null;
}

const INTERACTIVE = "button,a[href],input,select,textarea,ul,ol,img,h1,h2,h3,h4,h5,h6,[role]";

/** The cells (`td`, `th`, role cell or columnheader) that belong to this row, not to a nested one. */
function rowCells(row: Element): Element[] {
  return Array.from(row.querySelectorAll("*")).filter((c) => {
    const r = roleOf(c as El);
    return (
      (r === "cell" || r === "columnheader") &&
      c.parentElement?.closest("tr,[role=row]") === row &&
      !isHidden(c)
    );
  });
}

function line(depth: number, role: string, name: string, extra: string[] = []): string {
  return `${"  ".repeat(depth)}${[role, ...(name ? [quote(name)] : []), ...extra].join(" ")}`;
}

function walk(node: Node, depth: number, out: string[], inLabel: boolean): void {
  if (node.nodeType === TEXT) {
    const text = collapse(node.textContent);
    if (text && !inLabel) out.push(line(depth, "text", text));
    return;
  }
  if (node.nodeType !== ELEMENT) return;
  const el = node as El;
  if (SKIP_TAGS.has(tagOf(el)) || isHidden(el)) return;
  const t = tagOf(el);
  if (t === "label") {
    // The label's text is the name of its control; only controls inside it are listed.
    for (const c of Array.from(el.childNodes)) walk(c, depth, out, true);
    return;
  }
  const role = roleOf(el);
  if (!role) {
    for (const c of Array.from(el.childNodes)) walk(c, depth, out, inLabel);
    return;
  }
  switch (role) {
    case "heading": {
      const level = /^h([1-6])$/.test(t) ? t.slice(1) : (el.getAttribute("aria-level") ?? "2");
      out.push(line(depth, role, accessibleName(el, true), [`level=${level}`]));
      return;
    }
    case "button": {
      const name =
        t === "input" ? collapse(el.getAttribute("aria-label") ?? el.value ?? "") : accessibleName(el, true);
      out.push(line(depth, role, name));
      return;
    }
    case "link":
    case "img":
      out.push(line(depth, role, accessibleName(el, role === "link")));
      return;
    case "textbox": {
      const type = (el.getAttribute("type") ?? "").toLowerCase();
      const value = type === "password" ? "" : (el.value ?? "");
      out.push(line(depth, role, accessibleName(el, false), value ? [`value=${quote(value)}`] : []));
      return;
    }
    case "checkbox":
    case "radio":
    case "switch": {
      const checked = el.checked === true || el.getAttribute("aria-checked") === "true";
      out.push(line(depth, role, accessibleName(el, t !== "input"), checked ? ["checked"] : []));
      return;
    }
    case "combobox": {
      let value = "";
      if (t === "select") {
        const sel = Array.from(el.selectedOptions ?? []);
        value = collapse(sel.map((o) => o.textContent).join(", "));
      } else {
        value = el.value ?? "";
      }
      out.push(line(depth, role, accessibleName(el, false), value ? [`value=${quote(value)}`] : []));
      return;
    }
    case "tablist":
    case "tabpanel":
    case "dialog": {
      const extra = role === "dialog" && el.getAttribute("aria-modal") === "true" ? ["modal"] : [];
      out.push(line(depth, role, accessibleName(el, false), extra));
      for (const c of Array.from(el.childNodes)) walk(c, depth + 1, out, inLabel);
      return;
    }
    case "tab": {
      const selected = el.getAttribute("aria-selected") === "true";
      out.push(line(depth, role, accessibleName(el, true), selected ? ["selected"] : []));
      return;
    }
    case "table": {
      const caption = Array.from(el.children).find((c) => tagOf(c) === "caption");
      const name = accessibleName(el, false) || (caption ? collapse(caption.textContent) : "");
      out.push(line(depth, role, name));
      for (const c of Array.from(el.childNodes)) walk(c, depth + 1, out, inLabel);
      return;
    }
    case "row": {
      // One line per row: its cells' text joined with " | ". A row with controls in it lists its cells.
      const cells = rowCells(el);
      const joined = cells.map((c) => collapse(textOf(c))).join(" | ");
      if (cells.some((c) => c.querySelector(INTERACTIVE))) {
        out.push(line(depth, role, accessibleName(el, false)));
        for (const c of cells) walk(c, depth + 1, out, inLabel);
      } else if (cells.length > 0 && cells.every((c) => roleOf(c as El) === "columnheader")) {
        out.push(line(depth, "columnheader", joined));
      } else {
        out.push(line(depth, role, joined));
      }
      return;
    }
    case "columnheader":
    case "cell": {
      if (el.querySelector(INTERACTIVE)) {
        out.push(line(depth, role, ""));
        for (const c of Array.from(el.childNodes)) walk(c, depth + 1, out, inLabel);
      } else out.push(line(depth, role, accessibleName(el, true)));
      return;
    }
    case "list": {
      const items = Array.from(el.children).filter((c) => !SKIP_TAGS.has(tagOf(c)) && !isHidden(c));
      const n = items.filter((c) => roleOf(c as El) === "listitem").length;
      const name = accessibleName(el, false);
      out.push(line(depth, role, name).replace(/^(\s*list)/, `$1 (${n})`));
      for (const c of Array.from(el.childNodes)) walk(c, depth + 1, out, inLabel);
      return;
    }
    case "listitem": {
      if (el.querySelector(INTERACTIVE)) {
        out.push(line(depth, role, accessibleName(el, false)));
        for (const c of Array.from(el.childNodes)) walk(c, depth + 1, out, inLabel);
      } else {
        out.push(line(depth, role, accessibleName(el, true)));
      }
      return;
    }
  }
}

/** The a11y-text-v1 text of `root`'s subtree, cut to SNAPSHOT_MAX_CHARS with a final `… (cut)` line. */
export function snapshot(root: Node): string {
  const lines: string[] = [];
  walk(root, 0, lines, false);
  const text = lines.join("\n");
  if (text.length <= SNAPSHOT_MAX_CHARS) return text;
  const room = SNAPSHOT_MAX_CHARS - CUT_LINE.length - 1;
  const head = text.slice(0, room);
  const kept = head.slice(0, Math.max(head.lastIndexOf("\n"), 0));
  return `${kept}\n${CUT_LINE}`;
}

/** The role and accessible name the snapshot prints for `el`, or null when it prints neither. */
export function describe(el: Element): { role: string; name: string } | null {
  const e = el as El;
  const role = roleOf(e);
  if (!role) return null;
  const t = tagOf(e);
  let name: string;
  if (role === "button" && t === "input") name = collapse(e.getAttribute("aria-label") ?? e.value ?? "");
  else if (role === "button" || role === "heading" || role === "tab") name = accessibleName(e, true);
  else if (role === "link") name = accessibleName(e, true);
  else if (role === "checkbox" || role === "radio" || role === "switch")
    name = accessibleName(e, t !== "input");
  else name = accessibleName(e, false);
  return { role, name };
}

/** The first visible element under `root` with one of `roles` and exactly this accessible name. */
export function findByName(root: Node, name: string, roles: string[]): Element | null {
  const all = (root as Element).querySelectorAll?.("*") ?? [];
  for (const el of Array.from(all)) {
    if (SKIP_TAGS.has(tagOf(el))) continue;
    const d = describe(el);
    if (!d || !roles.includes(d.role) || d.name !== name) continue;
    let hidden = false;
    for (let p: Element | null = el; p && p !== root; p = p.parentElement) {
      if (isHidden(p)) {
        hidden = true;
        break;
      }
    }
    if (!hidden) return el;
  }
  return null;
}
