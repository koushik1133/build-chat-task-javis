/**
 * A device signed out from somewhere else moves between pages without asking the server for a new one, so the first
 * sign of it is a request being refused. Ask the bell's feed there and then, instead of at its next turn: the shell
 * already knows what to do with that answer (load the page again, which lands on sign in), and does nothing when the
 * sign-in is still good. Browser only.
 */
import { refreshFeed } from "@/lib/nav/shell-store";

let checking: Promise<void> | null = null;

/** One check at a time, however many requests were refused together. */
export function checkStillSignedIn(): Promise<void> {
  checking ??= refreshFeed(true).finally(() => {
    checking = null;
  });
  return checking;
}

/** Asked by the shell itself, which acts on its own answers. */
const SHELL_ASKS = ["/api/notifications/feed", "/api/nav/bootstrap"];

function isAppRequest(input: RequestInfo | URL): boolean {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, window.location.href);
  return url.origin === window.location.origin && url.pathname.startsWith("/api/") && !SHELL_ASKS.includes(url.pathname);
}

/** Notice refused requests from any screen while the signed-in shell is up. Returns the way to stop. */
export function watchForSignOut(): () => void {
  const plain = window.fetch;
  const watched: typeof fetch = async (input, init) => {
    const res = await plain.call(window, input, init);
    if (res.status === 401 && isAppRequest(input)) void checkStillSignedIn();
    return res;
  };
  window.fetch = watched;
  return () => {
    if (window.fetch === watched) window.fetch = plain;
  };
}
