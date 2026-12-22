# AI Studio: how the rebuild fits together

The model never writes HTML. It returns a small JSON draft (wording and design choices), we merge it into a validated
`SiteSpec`, and our renderer turns spec + live business data into HTML. With no AI key, `composeSpec` builds the whole
site from the business's own data.

## Foundation (done, with tests)

| File | What it gives you |
| --- | --- |
| `spec.ts` | `SiteSpecSchema`, `parseStoredSpec`, `SECTION_CATALOG` (types, layouts, data lists) |
| `theme.ts` | `derivePalette` (always AA), `FONT_PAIRINGS`, `fontsHref`, `fontStacks`, shape and spacing scales |
| `art-direction.ts` | 13 directions, `detectArtDirection` |
| `compose.ts` | `composeSpec`, `applyAiDraft`, `briefForAi`, `AI_DRAFT_SHAPE` |
| `data-types.ts` / `business-data.ts` | `BusinessData`, `featureHref` / `collectBusinessData(scope.dataId)` (server only) |
| `safety.ts` | `escapeHtml`, `safeUrl`, `safeImageSrc`, preview sandbox values, `publicSiteHeaders`, `withStorageShim` |

Storage (`aws/phase15/studio.sql`): `sites.spec`, `site_revisions.spec`, `sites.published_slug|published_html|published_at`.
`sites.html` stays the rendered draft. `spec` NULL means an older free-form site: it must keep opening, editing,
reverting and publishing exactly from `html`.

## Generation and storage (done)

| File | What it gives you |
| --- | --- |
| `render/` | `renderSite` and `isVisible` |
| `generate.ts` | `generateSpec`, `refineSpec` (server only; both work with no AI key) |
| `edit.ts` | `applyInstruction`: the changes by chat that are done by rule |
| `advice.ts` | ideas and content checks for a built site, no model |
| `store.ts` | render for storage, keep the chat widget, save a revision |

The two sections below are the build notes the routes and renderer were written from.

## Renderer builder (`src/lib/studio/render/**`, the public routes, the lead route)

```ts
renderSite(spec: SiteSpec, data: BusinessData, o: { appOrigin: string; siteId: string; mode: "preview" | "hosted" | "export" }): string
```

- Pure and client-safe, so the editor can preview instantly without a request. No database, no `process.env`.
- Every printed string goes through `escapeHtml`; every address through `safeUrl` / `safeImageSrc`. CSS values come
  only from the palette, font, shape and spacing tables. No `<script>`, no `on*=` attributes.
- Every layout in `SECTION_CATALOG` must be visibly different in structure. Ornaments and image placeholders are CSS or
  inline SVG, drawn so a site with no photos still looks finished. `tone` sets the band colours.
- App paths (`/book/...`, image routes) get `appOrigin`. Feature links use `featureHref`; drop the button when null.
- `source: "business"` reads the list named by `data` (respect `limit`); render nothing if it is empty. Skip `hidden`.
- Money with `formatMoney`, dates with `formatDate` in the right time zone, using `meta.language`.
- `meta.timezone` for hours; label them as appointment times, not opening hours.
- Several pages live in one document, switched with CSS `:target`. In `preview` add `<base href="about:srcdoc">`,
  otherwise `#links` load the app inside the frame.
- Mobile first from 320px, visible focus, skip link, one `h1`, labelled fields, `prefers-reduced-motion`.
- Contact form: native `<form method="post" action="{appOrigin}/api/leads/{siteId}">` with the chosen fields and a
  hidden honeypot named `website`.
- `src/app/w/[slug]/route.ts`: serve `published_html` (not deleted), with `publicSiteHeaders(origin, { scripts })`,
  `scripts` true for legacy or widget pages; legacy pages through `withStorageShim`. Count the view server side
  (`putPageView`). Add `/w/` to `isPublicPath`, and exclude `w/` from the catch-all in `next.config.ts` so only the
  route's headers apply. Check the real response has `sandbox`.
- `/api/leads/[siteId]`: also accept urlencoded posts and answer with a small escaped thank-you page (no redirect
  parameter). Keep JSON working. Add a per IP and per site rate limit (it has none), honeypot, ignore deleted sites.
  A sandboxed page sends `Origin: null`: form posts are unaffected, but the chat widget is blocked there if the site
  has an allow-list.

## UI builder (`src/app/(app)/build/**`, `src/app/api/build/**`, `src/components/studio/**`)

- Generate: `collectBusinessData` then `composeSpec`. If AI is configured, ask for `AI_DRAFT_SHAPE` with `briefForAi`
  plus the owner's notes (`maxTokens` about 4000, a 60s timeout; `completeJson` caps at 1500), `parseModelJson`,
  `applyAiDraft`. No key or a failed call still saves the composed site and says so.
- Refine: same, sending the current spec without `contact`. If `changed` is false, say nothing changed.
  Legacy sites: offer "rebuild" (a new revision). The current refine sends only 8,000 characters and can destroy a site.
- Save: accept a spec only, validate, render on the server, store `spec` + `html` + a revision. Revert restores both.
  Re-add the chat widget tag if the previous `html` had it.
- Publish: choose a unique slug, copy `html` to `published_html`; unpublish clears it. GitHub becomes an optional
  export; remove its `process.env.GITHUB_TOKEN` fallback.
- Editor: add, reorder, hide, remove sections; layout picker from `SECTION_CATALOG`; art direction, colours (through
  `derivePalette`), fonts, shape, spacing, ornament; contact and form; warn that team names become public.
- Preview: `<iframe sandbox={PREVIEW_SANDBOX_STATIC} srcDoc={renderSite(...)}>`. Never add `allow-same-origin`.
  Keep the `e.source` check on the `message` listener.
