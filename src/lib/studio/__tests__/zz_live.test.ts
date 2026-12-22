import { writeFileSync } from "node:fs";
import { it } from "vitest";
import { composeSpec } from "../compose";
import { emptyBusinessData } from "../data-types";
import { renderSite } from "../render";

const OUT = "/private/tmp/claude-501/s/939266862097/scratchpad/studio-review/live.sql";
const ID = "3f8b7c1e-0000-4000-8000-000000000001";

it("writes a published site and an older scripted one", () => {
  const data = emptyBusinessData({ name: "Northside Studio", description: "Haircuts and colour in the old town.", contact: { email: "hello@northside.example", addresses: [] } });
  const spec = composeSpec(data);
  const html = renderSite(spec, data, { appOrigin: "http://localhost:3187", siteId: ID, mode: "hosted" });
  const old = `<!DOCTYPE html><html><head><title>Old</title></head><body><h1 id="t">Old</h1><script>(async()=>{const r={origin:self.origin};try{r.cookie=document.cookie}catch(e){r.cookie="blocked"}try{localStorage.setItem("a","1");r.storage="shim:"+localStorage.getItem("a")}catch(e){r.storage="blocked"}try{const x=await fetch("http://localhost:3187/api/build/sites",{credentials:"include"});r.api=await x.text()}catch(e){r.api="blocked"}document.body.dataset.r=JSON.stringify(r)})()</script></body></html>`;
  const q = (v: string) => `$body$${v}$body$`;
  writeFileSync(OUT, [
    `INSERT INTO sites (id, user_id, title, html, spec, published_slug, published_html, published_at) VALUES ('${ID}', 'itest-live', 'Northside', ${q(html)}, ${q(JSON.stringify(spec))}, 'northside', ${q(html)}, NOW());`,
    `INSERT INTO sites (id, user_id, title, html, published_slug, published_html, published_at) VALUES ('3f8b7c1e-0000-4000-8000-000000000002', 'itest-live', 'Old', ${q(old)}, 'old-one', ${q(old)}, NOW());`,
  ].join("\n"));
});
