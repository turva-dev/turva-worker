// What a visitor does with the form of /markdown-parity-check, for the tests that follow one (test-support/browser.ts).
import assert from "node:assert/strict";
import { LIMITED, visit, type Page, type Visit } from "./browser.ts";

export const PARITY = "/markdown-parity-check";
export const CHECK = "#mpc-submit";
export type Entry = { url?: string; md?: string; sel?: string; strict?: boolean; strip?: boolean };
/** An entry in every field, all of it such that the page may keep it in the tab. */
export const PLAIN = { url: "https://turva.dev/tools", md: "https://turva.dev/tools.md", sel: "main", strict: true, strip: true };

export async function filled(entry: Entry): Promise<Page> {
  const p = await visit(PARITY);
  if (entry.url) p.fill("#mpc-url", entry.url);
  if (entry.md || entry.sel || entry.strict || entry.strip) p.click("#mpc-form details.popts > summary");
  if (entry.md) p.fill("#mpc-markdownUrl", entry.md);
  if (entry.sel) p.fill("#mpc-selector", entry.sel);
  if (entry.strict) p.click("#mpc-strict");
  if (entry.strip) p.click("#mpc-fm-strip");
  return p;
}

/** The page that answers when the entry is sent over the rate limit. Its form comes back empty from the server. */
export async function refused(entry: Entry, next: Visit = {}): Promise<Page> {
  const p = await (await filled(entry)).press(CHECK, { env: LIMITED, ...next });
  assert.ok(p, "the first press of a filled form is sent");
  return p;
}

export const values = (p: Page) => ({
  url: p.$("#mpc-url")!.value, md: p.$("#mpc-markdownUrl")!.value, sel: p.$("#mpc-selector")!.value,
  strict: p.$("#mpc-strict")!.checked, strip: p.$("#mpc-fm-strip")!.checked
});
