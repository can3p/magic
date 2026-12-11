// The navigation lock of an app's BrowserView: the page may only go to its own origin, so it can't leave
// for another site or another app's port. Links out go through `net.open` (core event `open.url`), which
// the core sends only for a granted host and the host opens in the default browser.

const originOf = (url: string): string | undefined => {
  try {
    const u = new URL(url);
    // blob:http://127.0.0.1:41001/<uuid> belongs to the page that made it.
    if (u.protocol === "blob:") return new URL(u.pathname).origin;
    return u.origin === "null" ? undefined : u.origin;
  } catch {
    return undefined;
  }
};

/** May the app at `appUrl` navigate (top frame or a frame) to `target`? Same origin, or a blank frame. */
export function navigationAllowed(appUrl: string, target: string | undefined): boolean {
  if (!target) return false;
  if (target === "about:blank" || target === "about:srcdoc") return true;
  const own = originOf(appUrl);
  return !!own && originOf(target) === own;
}

/**
 * The same rule as Electrobun navigation rules, in the form we expect `setNavigationRules` to take
 * (globs, the last match wins, `^` blocks; unverified, host-mac.yml checks the result): block everything,
 * then allow the app's origin and blank frames.
 */
export function navigationRules(appUrl: string): string[] {
  const own = originOf(appUrl);
  return ["^*", ...(own ? [`${own}/*`, `blob:${own}/*`] : []), "about:blank", "about:srcdoc"];
}

/** Can a `open.url` event be handed to the default browser? Only http(s) URLs. */
export function openableUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return (u.protocol === "https:" || u.protocol === "http:") && !!u.hostname;
  } catch {
    return false;
  }
}
