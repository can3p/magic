/** @jsxImportSource preact */
// The SDK components. Plain native elements with labels, so the accessibility snapshot reads them well.

import { type ComponentChildren, createElement } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";

const px = (n: number | undefined, fallback: number): string => `${n ?? fallback}px`;

export function Page({ title, children }: { title: string; children?: ComponentChildren }) {
  return (
    <main class="magic-page">
      <h1>{title}</h1>
      {children}
    </main>
  );
}

export function Stack({ gap, children }: { gap?: number; children?: ComponentChildren }) {
  return (
    <div class="magic-stack" style={{ gap: px(gap, 8) }}>
      {children}
    </div>
  );
}

export function Row({ gap, children }: { gap?: number; children?: ComponentChildren }) {
  return (
    <div class="magic-row" style={{ gap: px(gap, 8) }}>
      {children}
    </div>
  );
}

/** Takes the free space in a Row or Stack; with `size`, a fixed space of that many points. */
export function Spacer({ size }: { size?: number }) {
  const style = size === undefined ? undefined : { flex: `0 0 ${size}px` };
  return <div class="magic-spacer" style={style} aria-hidden="true" />;
}

export function Heading({ level = 2, children }: { level?: 1 | 2 | 3 | 4; children?: ComponentChildren }) {
  return createElement(`h${level}`, {}, children);
}

export function Text({ muted, children }: { muted?: boolean; children?: ComponentChildren }) {
  return <p class={muted ? "magic-text magic-muted" : "magic-text"}>{children}</p>;
}

export type ButtonVariant = "primary" | "secondary" | "danger";

export function Button({
  variant = "secondary",
  onClick,
  disabled,
  children,
}: {
  variant?: ButtonVariant;
  onClick?: () => void;
  disabled?: boolean;
  children?: ComponentChildren;
}) {
  return (
    <button type="button" class={`magic-button magic-${variant}`} onClick={onClick} disabled={disabled}>
      {children}
    </button>
  );
}

export function TextInput({
  label,
  value,
  onChange,
  placeholder,
  disabled,
}: {
  label: string;
  value: string;
  onChange?: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
}) {
  return (
    <label class="magic-field">
      <span>{label}</span>
      <input
        class="magic-input"
        type="text"
        value={value}
        placeholder={placeholder}
        disabled={disabled}
        onInput={(e) => onChange?.(e.currentTarget.value)}
      />
    </label>
  );
}

/** An empty or non-numeric field gives NaN. */
export function NumberInput({
  label,
  value,
  onChange,
  min,
  max,
  step,
  disabled,
}: {
  label: string;
  value: number;
  onChange?: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
}) {
  return (
    <label class="magic-field">
      <span>{label}</span>
      <input
        class="magic-input"
        type="number"
        value={Number.isNaN(value) ? "" : String(value)}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        onInput={(e) => onChange?.(Number(e.currentTarget.value))}
      />
    </label>
  );
}

export function Checkbox({
  label,
  checked,
  onChange,
  disabled,
}: {
  label: string;
  checked: boolean;
  onChange?: (checked: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <label class="magic-check">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange?.(e.currentTarget.checked)}
      />
      <span>{label}</span>
    </label>
  );
}

export type SelectOption = string | { value: string; label: string };

export function Select({
  label,
  value,
  options,
  onChange,
  disabled,
}: {
  label: string;
  value: string;
  options: readonly SelectOption[];
  onChange?: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <label class="magic-field">
      <span>{label}</span>
      <select value={value} disabled={disabled} onChange={(e) => onChange?.(e.currentTarget.value)}>
        {options.map((o) => {
          const v = typeof o === "string" ? o : o.value;
          const text = typeof o === "string" ? o : o.label;
          return (
            <option key={v} value={v}>
              {text}
            </option>
          );
        })}
      </select>
    </label>
  );
}

/** One `<li>` per item; `empty` is shown when there are no items. */
export function List<T>({
  items,
  render,
  empty = "Nothing here yet.",
  label,
}: {
  items: readonly T[];
  render: (item: T, index: number) => ComponentChildren;
  empty?: ComponentChildren;
  label?: string;
}) {
  if (items.length === 0) return <p class="magic-empty">{empty}</p>;
  return (
    <ul class="magic-list" aria-label={label}>
      {items.map((item, i) => (
        <li key={i}>{render(item, i)}</li>
      ))}
    </ul>
  );
}

export function Card({ title, children }: { title?: string; children?: ComponentChildren }) {
  return (
    <section class="magic-card">
      {title === undefined ? null : <h2>{title}</h2>}
      {children}
    </section>
  );
}

/** The text field of TextInput, for several lines. */
export function TextArea({
  label,
  value,
  onChange,
  placeholder,
  disabled,
}: {
  label: string;
  value: string;
  onChange?: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
}) {
  return (
    <label class="magic-field">
      <span>{label}</span>
      <textarea
        class="magic-input magic-textarea"
        value={value}
        placeholder={placeholder}
        disabled={disabled}
        onInput={(e) => onChange?.(e.currentTarget.value)}
      />
    </label>
  );
}

/** A date as "YYYY-MM-DD"; a cleared field gives "". */
export function DateInput({
  label,
  value,
  onChange,
  disabled,
}: {
  label: string;
  value: string;
  onChange?: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <label class="magic-field">
      <span>{label}</span>
      <input
        class="magic-input"
        type="date"
        value={value}
        disabled={disabled}
        onInput={(e) => onChange?.(e.currentTarget.value)}
      />
    </label>
  );
}

/** A real table: one header cell per column, one row per item. A cell is text or a number. `empty` fills one row when there are none. */
export function Table<R extends object>({
  columns,
  rows,
  empty = "Nothing here yet.",
}: {
  columns: readonly { key: keyof R & string; label: string }[];
  rows: readonly R[];
  empty?: ComponentChildren;
}) {
  return (
    <table class="magic-table">
      <thead>
        <tr>
          {columns.map((c) => (
            <th key={c.key} scope="col">
              {c.label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.length === 0 ? (
          <tr>
            <td class="magic-empty" colSpan={columns.length}>
              {empty}
            </td>
          </tr>
        ) : (
          rows.map((row, i) => (
            <tr key={i}>
              {columns.map((c) => (
                <td key={c.key}>{row[c.key] as ComponentChildren}</td>
              ))}
            </tr>
          ))
        )}
      </tbody>
    </table>
  );
}

let tabsSeq = 0;

/** A tablist of buttons; `children` is the active panel. Controlled: a click calls `onChange(id)`. */
export function Tabs({
  tabs,
  value,
  onChange,
  children,
}: {
  tabs: readonly { id: string; label: string }[];
  value: string;
  onChange?: (id: string) => void;
  children?: ComponentChildren;
}) {
  const [base] = useState(() => `magic-tabs-${++tabsSeq}`);
  const active = tabs.findIndex((t) => t.id === value);
  return (
    <div class="magic-tabs">
      <div role="tablist" class="magic-tablist">
        {tabs.map((t, i) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`${base}-tab-${i}`}
            aria-selected={i === active ? "true" : "false"}
            aria-controls={`${base}-panel`}
            class="magic-tab"
            onClick={() => onChange?.(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div
        role="tabpanel"
        id={`${base}-panel`}
        aria-labelledby={active < 0 ? undefined : `${base}-tab-${active}`}
        class="magic-tabpanel"
      >
        {children}
      </div>
    </div>
  );
}

let dialogSeq = 0;

/**
 * A modal dialog, rendered only while `open`. Focus moves into it when it opens; Escape calls `onClose`.
 * The page behind is not inert: the app decides what `onClose` does.
 */
export function Dialog({
  open,
  title,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  onClose?: () => void;
  children?: ComponentChildren;
}) {
  const [base] = useState(() => `magic-dialog-${++dialogSeq}`);
  const panel = useRef<HTMLElement>(null);
  // The latest onClose without re-subscribing: an inline arrow is a new function on every render.
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    panel.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeRef.current?.();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  if (!open) return null;
  return (
    <div class="magic-dialog-backdrop">
      <section
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${base}-title`}
        tabIndex={-1}
        class="magic-dialog"
      >
        <h2 id={`${base}-title`}>{title}</h2>
        {children}
      </section>
    </div>
  );
}
