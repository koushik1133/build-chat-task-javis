/** Hand the visitor's browser an HTML file. */
export function downloadHtml(name: string, html: string): void {
  const url = URL.createObjectURL(new Blob([html], { type: "text/html" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `${name.replace(/[^a-z0-9]+/gi, "-").replace(/^-+|-+$/g, "").toLowerCase() || "site"}.html`;
  a.click();
  URL.revokeObjectURL(url);
}
