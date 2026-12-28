/**
 * The safety rules every part of AI Studio shares. Pure and client-safe.
 *
 * Two facts drive all of it:
 *  - site text comes from people and from a model, so the renderer escapes every string it prints;
 *  - site HTML (especially older, free-form HTML) may contain script, so it must never run with the app's origin.
 */

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

/** Escape text for element content and for quoted attribute values. */
export function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ESCAPES[c]);
}

const CONTROL_OR_SPACE = /[\u0000-\u0020\u007f-\u009f\u2028\u2029\\"'<>`]/;
const LINK_PROTOCOLS = new Set(["https:", "http:", "mailto:", "tel:"]);

/** An absolute link a visitor may follow, or null. No script or data schemes, no credentials, no stray characters. */
export function safeUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const v = value.trim();
  if (!v || v.length > 2000 || CONTROL_OR_SPACE.test(v)) return null;
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    return null;
  }
  if (!LINK_PROTOCOLS.has(u.protocol) || u.username || u.password) return null;
  return v;
}

/** The app's own public image routes. Nothing else relative is ever used as an image. */
const APP_IMAGE_PATH = /^\/api\/(?:shop\/[a-z0-9-]{1,80}\/image|property\/photo)\/[A-Za-z0-9-]{8,100}$/;

/** An image source: an https address, or one of the app's public image routes (the renderer adds the app origin). */
export function safeImageSrc(value: unknown): string | null {
  if (typeof value !== "string") return null;
  if (APP_IMAGE_PATH.test(value)) return value;
  const url = safeUrl(value);
  return url && url.toLowerCase().startsWith("https://") ? url : null;
}

/**
 * `sandbox` attribute values for preview iframes. Neither includes `allow-same-origin`, and that token must never be
 * added: together with `allow-scripts` it lets the framed page use the signed-in user's cookies and call the app.
 */
export const PREVIEW_SANDBOX_STATIC = "";
export const PREVIEW_SANDBOX_SCRIPTS = "allow-scripts";

export const STORAGE_SHIM_ID = "jarvis-storage-shim";

// In a sandbox without an origin, merely reading `localStorage` throws. Older sites read it on load (dark mode), and
// that error would stop their page switching and scroll effects. Give them a throwaway in-memory one instead.
const STORAGE_SHIM = `<script id="${STORAGE_SHIM_ID}">["localStorage","sessionStorage"].forEach(function(n){try{window[n].length}catch(e){var m=Object.create(null);Object.defineProperty(window,n,{value:{getItem:function(k){return k in m?m[k]:null},setItem:function(k,v){m[k]=String(v)},removeItem:function(k){delete m[k]},clear:function(){m=Object.create(null)},key:function(i){return Object.keys(m)[i]||null},get length(){return Object.keys(m).length}}})}});</script>`;

/** Put the storage stand-in ahead of a legacy page's own scripts, for sandboxed preview and hosting. */
export function withStorageShim(html: string): string {
  const head = /<head[^>]*>/i.exec(html) ?? /<!doctype[^>]*>/i.exec(html);
  const at = head ? head.index + head[0].length : 0;
  return html.slice(0, at) + STORAGE_SHIM + html.slice(at);
}

/**
 * Response headers for a published site served from the app's own host. The CSP `sandbox` directive gives the page an
 * opaque origin, so it cannot read cookies or storage and its requests to the app carry no session. It only works as a
 * real response header (ignored in <meta> and in report-only mode).
 *
 * `scripts: false` is for pages we render ourselves, which need none. Use `true` for older free-form HTML (inline
 * script) and for any page with the chat widget installed; it stays inside the sandbox.
 */
export function publicSiteHeaders(appOrigin: string, opts: { scripts: boolean }): Record<string, string> {
  const app = new URL(appOrigin).origin;
  const sandbox = ["sandbox", "allow-forms", "allow-popups", "allow-popups-to-escape-sandbox", "allow-top-navigation-by-user-activation", ...(opts.scripts ? ["allow-scripts"] : [])];
  const csp = [
    sandbox.join(" "),
    "default-src 'none'",
    "style-src 'unsafe-inline' https://fonts.googleapis.com",
    "font-src https://fonts.gstatic.com",
    `img-src https: data: ${app}`,
    opts.scripts ? `script-src 'unsafe-inline' ${app}` : "script-src 'none'",
    opts.scripts ? `connect-src ${app}` : "connect-src 'none'",
    `form-action ${app}`,
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
  return {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Security-Policy": csp,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
  };
}
