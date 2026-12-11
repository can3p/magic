// A pure model of the updater as the user sees it. Every surface (menu bar, application menu, launcher,
// notifications) renders from this, so they always agree.

export type Phase = "idle" | "checking" | "up-to-date" | "downloading" | "ready" | "failed";

export type UpdateState = {
  /** The running version. */
  version: string;
  phase: Phase;
  /** The version being downloaded or ready, once known. */
  available?: string;
  /** When the last check finished (ms since epoch). */
  checkedAt?: number;
  error?: string;
  /** Whether the check in progress (or the one that just ended) was asked for by the user. */
  manual: boolean;
};

export const initialUpdate = (version: string): UpdateState => ({ version, phase: "idle", manual: false });

export const checkStarted = (s: UpdateState, manual: boolean): UpdateState =>
  s.phase === "checking" || s.phase === "downloading" || s.phase === "ready"
    ? s
    : { ...s, phase: "checking", manual, error: undefined };
export const noUpdate = (s: UpdateState, at: number): UpdateState => ({
  ...s,
  phase: "up-to-date",
  available: undefined,
  checkedAt: at,
  error: undefined,
});
export const updateFound = (s: UpdateState, available: string): UpdateState => ({
  ...s,
  phase: "downloading",
  available,
  error: undefined,
});
export const downloadDone = (s: UpdateState, at: number): UpdateState => ({
  ...s,
  phase: "ready",
  checkedAt: at,
  error: undefined,
});
export const downloadFailed = (s: UpdateState, error: string, at: number): UpdateState => ({
  ...s,
  phase: "failed",
  checkedAt: at,
  error,
});
export const checkFailed = downloadFailed;

const pad = (n: number) => String(n).padStart(2, "0");
export const clock = (ms: number): string => {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

export type UpdateAction = "check" | "restart";
export type UpdateView = {
  /** "Magic 0.2.1" */
  versionLine: string;
  /** What the updater is doing, if anything worth saying. */
  status?: string;
  /** The one thing the user can click, if any. */
  action?: { id: UpdateAction; menuLabel: string; buttonLabel: string };
  /** Said under the action when it is Restart to Update. */
  explanation?: string;
};

/** What restarting does, as the code behaves: Updater.applyUpdate quits Magic, swaps the app and launches it. */
export const restartText = (available: string): string =>
  `Magic will quit and reopen as ${available}. Your apps and their data stay; open app windows close.`;

export function updateView(s: UpdateState): UpdateView {
  const view: UpdateView = { versionLine: `Magic ${s.version}` };
  const check = { id: "check", menuLabel: "Check for Updates…", buttonLabel: "Check for updates" } as const;
  switch (s.phase) {
    case "idle":
      view.action = check;
      break;
    case "checking":
      view.status = "Checking for updates…";
      break;
    case "up-to-date":
      view.status = s.checkedAt === undefined ? "Up to date" : `Up to date · checked ${clock(s.checkedAt)}`;
      view.action = check;
      break;
    case "downloading":
      view.status = `Downloading Magic ${s.available}…`;
      break;
    case "ready":
      view.status = `Magic ${s.available} is ready`;
      view.action = {
        id: "restart",
        menuLabel: `Restart to Update to ${s.available}…`,
        buttonLabel: `Restart to Update to ${s.available}`,
      };
      view.explanation = restartText(s.available ?? "the new version");
      break;
    case "failed":
      view.status = "Update check failed · Try again";
      view.action = check;
      break;
  }
  return view;
}

/** The macOS notification for a state change, or undefined. Automatic checks speak only when ready. */
export function notificationFor(next: UpdateState): { title: string; body: string } | undefined {
  const title = "Magic";
  if (next.phase === "ready")
    return { title, body: `Magic ${next.available} is ready: choose Restart to Update in the Magic menu` };
  if (!next.manual) return undefined;
  switch (next.phase) {
    case "up-to-date":
      return { title, body: `Magic ${next.version} is up to date` };
    case "downloading":
      return { title, body: `Downloading Magic ${next.available}…` };
    case "failed":
      return { title, body: "Update check failed. Try again from the Magic menu." };
    default:
      return undefined;
  }
}
