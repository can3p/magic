/** @jsxImportSource preact */
// The SDK components. Plain native elements with labels, so the accessibility snapshot reads them well.

import { type ComponentChildren, createElement } from "preact";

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
