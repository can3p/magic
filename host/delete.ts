// Deleting an app and the native confirm dialog: what the dialogs say, how the answer reaches the core,
// and what the host cleans up once the core reports `app.deleted`. Electrobun calls are passed in.
import type { AppSummary, CoreEvent, HostMethods } from "../core/contracts.ts";

type Request = <M extends "app.delete" | "confirm.answer">(
  method: M,
  params: HostMethods[M]["params"],
) => Promise<unknown>;

/** Electrobun's Utils.showMessageBox, as used here. `response` is the index of the clicked button. */
export type ShowDialog = (o: {
  type: "question" | "warning" | "info";
  title: string;
  message: string;
  detail?: string;
  buttons: string[];
  defaultId: number;
  cancelId: number;
}) => Promise<{ response: number }>;

/** A core `confirm` event: ask in a native modal (action button, then Cancel) and send `confirm.answer`. */
export async function answerConfirm(
  ev: Extract<CoreEvent, { event: "confirm" }>,
  show: ShowDialog,
  request: Request,
  log: (msg: string) => void = () => {},
): Promise<boolean> {
  let ok = false;
  try {
    const { response } = await show({
      type: "warning",
      title: ev.title,
      message: ev.title,
      detail: ev.message,
      buttons: [ev.action, "Cancel"],
      defaultId: 1,
      cancelId: 1,
    });
    ok = response === 0;
  } catch (e) {
    log(`confirm dialog: ${e}`);
  }
  await request("confirm.answer", { id: ev.id, ok }).catch((e) => log(`confirm.answer: ${e}`));
  return ok;
}

/** The dialog the user sees before deleting from the launcher or menu bar. */
export const deleteDialog = (app: Pick<AppSummary, "title">) => ({
  title: `Delete "${app.title}"?`,
  message: `"${app.title}" and its data will be moved to the Trash. You can put them back from there.`,
  action: "Delete",
});

/** Delete from the host's own UI: confirm naming the app, then `app.delete`. Returns whether it was deleted. */
export async function deleteWithConfirm(
  app: Pick<AppSummary, "name" | "title">,
  show: ShowDialog,
  request: Request,
): Promise<boolean> {
  const d = deleteDialog(app);
  const { response } = await show({
    type: "warning",
    title: d.title,
    message: d.title,
    detail: d.message,
    buttons: [d.action, "Cancel"],
    defaultId: 1,
    cancelId: 1,
  });
  if (response !== 0) return false;
  await request("app.delete", { name: app.name });
  return true;
}

export type DeletedDeps = {
  removeStub: (id: string) => void;
  removeHotkey: (name: string) => void;
  closeWindow: (name: string) => void;
  /** Clears the app's partition storage if Electrobun can; returns false if it can't. */
  clearPartition: (id: string) => Promise<boolean> | boolean;
  log?: (msg: string) => void;
};

/** A core `app.deleted` event: remove the stub and the hotkey, close the window, clear the partition. */
export async function onAppDeleted(
  ev: Extract<CoreEvent, { event: "app.deleted" }>,
  d: DeletedDeps,
): Promise<void> {
  const step = async (what: string, fn: () => unknown) => {
    try {
      await fn();
    } catch (e) {
      d.log?.(`app.deleted ${ev.name}: ${what}: ${e}`);
    }
  };
  await step("stub", () => d.removeStub(ev.id));
  await step("hotkey", () => d.removeHotkey(ev.name));
  await step("window", () => d.closeWindow(ev.name));
  await step("partition", async () => {
    if (!(await d.clearPartition(ev.id))) d.log?.(`app.deleted ${ev.name}: partition storage not cleared`);
  });
}

/**
 * Every Delete in the host's UI (launcher button, menu bar item) goes through here: look the app up, confirm
 * in the native dialog, and only then send `app.delete`. An unknown app does nothing.
 */
export async function requestDelete(
  name: string,
  apps: () => Pick<AppSummary, "name" | "title">[],
  show: ShowDialog,
  request: Request,
  onError: (msg: string, title: string) => void,
): Promise<boolean> {
  const app = apps().find((a) => a.name === name);
  if (!app) return false;
  try {
    return await deleteWithConfirm(app, show, request);
  } catch (e) {
    onError(`delete ${name}: ${e}`, app.title);
    return false;
  }
}
