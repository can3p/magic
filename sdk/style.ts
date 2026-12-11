// The built-in stylesheet every app gets once, from render(). Plain CSS, system font, light and dark via
// prefers-color-scheme. Apps can override any of it; the classes are the magic-* names used in ui.tsx.

export const STYLE_ID = "magic-sdk-style";

export const CSS = `
:root {
  color-scheme: light dark;
  --magic-bg: #ffffff;
  --magic-surface: #f5f5f7;
  --magic-fg: #1d1d1f;
  --magic-muted: #6e6e73;
  --magic-border: #d2d2d7;
  --magic-accent: #0a64d6;
  --magic-danger: #c4262e;
}
@media (prefers-color-scheme: dark) {
  :root {
    --magic-bg: #1c1c1e;
    --magic-surface: #2c2c2e;
    --magic-fg: #f5f5f7;
    --magic-muted: #98989d;
    --magic-border: #3a3a3c;
    --magic-accent: #4d9cff;
    --magic-danger: #ff6961;
  }
}
body {
  margin: 0;
  padding: 16px;
  font: 15px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif;
  background: var(--magic-bg);
  color: var(--magic-fg);
}
h1, h2, h3, h4 { margin: 0; font-weight: 600; }
h1 { font-size: 20px; }
h2 { font-size: 17px; }
h3, h4 { font-size: 15px; }
.magic-page { display: flex; flex-direction: column; gap: 12px; min-height: 100%; }
.magic-stack { display: flex; flex-direction: column; }
.magic-row { display: flex; flex-direction: row; align-items: center; flex-wrap: wrap; }
.magic-spacer { flex: 1 1 0; }
.magic-text { margin: 0; }
.magic-muted { color: var(--magic-muted); }
.magic-card {
  background: var(--magic-surface);
  border-radius: 10px;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.magic-field { display: flex; flex-direction: column; gap: 4px; }
.magic-field > span, .magic-check > span { color: var(--magic-muted); font-size: 13px; }
.magic-input, .magic-field select {
  font: inherit;
  color: inherit;
  background: var(--magic-bg);
  border: 1px solid var(--magic-border);
  border-radius: 6px;
  padding: 6px 8px;
  min-width: 0;
}
.magic-check { display: inline-flex; align-items: center; gap: 8px; }
.magic-button {
  font: inherit;
  border-radius: 8px;
  padding: 6px 12px;
  border: 1px solid var(--magic-border);
  background: var(--magic-surface);
  color: var(--magic-fg);
  cursor: pointer;
}
.magic-button:disabled { opacity: 0.5; cursor: default; }
.magic-primary { background: var(--magic-accent); border-color: var(--magic-accent); color: #ffffff; }
.magic-danger { color: var(--magic-danger); }
.magic-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.magic-empty { color: var(--magic-muted); margin: 0; }
.magic-error { color: var(--magic-danger); margin: 0; }
.magic-textarea { min-height: 72px; resize: vertical; font-family: inherit; }
.magic-tabs { display: flex; flex-direction: column; gap: 8px; }
.magic-tablist { display: flex; gap: 4px; border-bottom: 1px solid var(--magic-border); }
.magic-tab {
  font: inherit;
  color: var(--magic-muted);
  background: none;
  border: 0;
  border-bottom: 2px solid transparent;
  padding: 6px 10px;
  cursor: pointer;
}
.magic-tab[aria-selected="true"] { color: var(--magic-fg); border-bottom-color: var(--magic-accent); }
.magic-table { border-collapse: collapse; width: 100%; }
.magic-table th, .magic-table td { text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--magic-border); }
.magic-table th { color: var(--magic-muted); font-size: 13px; font-weight: 500; }
.magic-dialog-backdrop {
  position: fixed;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  background: rgba(0, 0, 0, 0.4);
}
.magic-dialog {
  box-sizing: border-box;
  width: min(100%, 420px);
  max-height: 100%;
  overflow: auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px;
  background: var(--magic-bg);
  border: 1px solid var(--magic-border);
  border-radius: 12px;
}
.magic-dialog:focus { outline: none; }
`;
