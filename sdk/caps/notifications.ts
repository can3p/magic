// `notifications` for apps (task G).
const todo = (): never => {
  throw new Error("notifications is not implemented yet");
};

/** Show a native notification (granted `notifications`); clicking it opens the app. */
export const notify = (_n: { title: string; body?: string }): Promise<void> => todo();
