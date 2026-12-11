/** @jsxImportSource preact */
// The SDK, imported by apps as "magic". render(App) mounts the app; the components are in ui.tsx,
// store() in store.ts. Built by sdk/build.ts into the lib dir (see sdk/REFERENCE.md for the app side).

import { Component, type ComponentChildren, type ComponentType, render as mount } from "preact";
import type { Checks, RuntimeGlobal } from "../core/contracts.ts";
import { CSS, STYLE_ID } from "./style.ts";

export { computed, effect, type ReadonlySignal, type Signal, signal } from "@preact/signals";
export type { ComponentChildren, ComponentType } from "preact";
export { useEffect, useRef, useState } from "preact/hooks";
export type { CheckContext, Checks, GrantState, GrantStatus } from "../core/contracts.ts";
export { capabilities, files, granted, net, notify } from "./caps/index.ts";
export * from "./data/index.ts";
export { Map as MapView, type MapMarker, type MapProps } from "./map/index.ts";
export { store } from "./store.ts";
export type { ButtonVariant, SelectOption } from "./ui.tsx";
export {
  Button,
  Card,
  Checkbox,
  DateInput,
  Dialog,
  Heading,
  List,
  NumberInput,
  Page,
  Row,
  Select,
  Spacer,
  Stack,
  Table,
  Tabs,
  Text,
  TextArea,
  TextInput,
} from "./ui.tsx";

/** Types the default export of `checks.ts`; returns `defs` unchanged. */
export function checks(defs: Checks): Checks {
  return defs;
}

class ErrorBoundary extends Component<{ children?: ComponentChildren }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    (globalThis as { __magic?: RuntimeGlobal }).__magic?.reportError(error, "render");
  }

  render() {
    if (this.state.failed) {
      return (
        <p role="alert" class="magic-error">
          This app hit an error. The app's logs have the details.
        </p>
      );
    }
    return this.props.children;
  }
}

function injectStyle(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = CSS;
  document.head.append(style);
}

/**
 * Mounts the app into document.body. Call it once, from the entry module; after a swap the new entry calls it
 * again, the runtime having run the unmount registered here.
 */
export function render(App: ComponentType): void {
  injectStyle();
  mount(
    <ErrorBoundary>
      <App />
    </ErrorBoundary>,
    document.body,
  );
  (globalThis as { __magic?: RuntimeGlobal }).__magic?.onDispose?.(() => mount(null, document.body));
}
