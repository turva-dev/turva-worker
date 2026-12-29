import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.ts";
import { OPEN, visit, type El } from "../test-support/browser.ts";
import { visibleText } from "../test-support/html-text.ts";
import { PARITY, PLAIN } from "../test-support/parity-form.ts";

// Codex round 17 (AF1 and AF9 with a page script that comes late) and the second Antigravity run of 2026-12-25 (AG3, AG4, AG5 and AG7), both
// on 3.317.1, with the cases that further trials found beside them. AG1 is tested in site-search-ai.test.ts and AG6 in
// tek1079-one-punctuation-one-edge.test.ts. What a browser does with the focus was measured in Chromium, Firefox and WebKit against the
// Worker in workerd. Every test here fails on 3.318.1.

const char = (code: number) => String.fromCharCode(code);
const BACK = char(92);
const HIDDEN = char(0x200b);
const get = (path: string, accept = "text/html", init: RequestInit = {}): Promise<Response> =>
  (worker as any).fetch(new Request("https://turva.dev" + path, { ...init, headers: { accept, ...(init.headers as Record<string, string>) } }), OPEN, { waitUntil() {}, passThroughOnException() {} });
const plain = (html: string) => html.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

test("AG3, AF1: a place in a fold is the row of the fold, which the browser itself gives the focus to", async () => {
  // Firefox fires no event for a second press of the same link, and before the page's script has come nobody listens to one. The browser
  // moves the focus to the place all the same when the place can have it, and the row of a fold can.
  for (const [path, links, least] of [["/legal", "nav.toc a", 11], ["/services", 'main a[href^="/services#"]', 1]] as [string, string, number][]) {
    const first = await visit(path);
    const rows = first.$$("details.fold > summary");
    assert.ok(rows.length >= 11 && rows.every((row) => row.id && row.querySelector("h3") && !row.querySelector("[id]")), `${path}: every fold has its id on its row`);
    const all = [...new Set(first.$$(links).map((a) => a.getAttribute("href")!))].filter((href) => rows.some((row) => row.id === href.split("#")[1]));
    assert.ok(all.length >= least, `${path}: ${all.length} links to a fold`);
    // The window keeps a free space above the place, and that is a rule of the element that has the id.
    assert.match(await (await get(path)).text(), /\.sec details\.fold>summary\{[^}]*scroll-margin-top:1rem;/, path);
    for (const href of all) {
      const link = `a[href="${href}"]`, row = "#" + href.split("#")[1];
      const without = await visit(path, { noScripts: true });
      for (const press of ["the first press", "the second press"]) {
        without.click(link);
        without.tick(100);
        assert.ok(without.focused === without.$(row), `${path}${href}, no scripts, ${press}: the focus is on ${without.focused.tagName}`);
      }
      let early = null as El | null;
      const late = await visit(path, { parsed: (p) => { p.click(link); early = p.focused; } });
      late.tick(100);
      assert.ok(early === late.$(row) && late.focused === early, `${path}${href}: the script comes after the press`);
      assert.equal(late.$$("main h3[tabindex]").length, 0, `${path}${href}: a heading is no stop of its own`);
    }
  }
});

test("AF9: a step back finds the link that was pressed before the page's script came, when the page has one link to that place", async () => {
  const LINK = 'main a[href$="#browse-all-articles"]';
  const p = await visit("/blog", { parsed: (q) => q.click(LINK) });
  assert.equal(p.$$(LINK).length, 1);
  p.tick(100);
  p.back();
  p.tick(100);
  assert.ok(p.focused === p.$(LINK), `the focus is on ${p.focused.tagName}`);
  p.forward();
  p.tick(100);
  assert.equal(p.active, "browse-all-articles", "the step forward goes to the heading");
  p.back();
  p.tick(100);
  assert.ok(p.focused === p.$(LINK), "the next step back too");
  // Several links lead to this place, and nobody can tell which one was pressed. No link gets the focus.
  const many = 'main a[href$="#active-security-testing"]';
  const s = await visit("/services", { parsed: (q) => q.click(many) });
  assert.ok(s.$$(many).length > 1);
  s.tick(100);
  s.back();
  s.tick(100);
  assert.ok(!s.focused.matches("a"), `the focus is on ${s.focused.tagName}`);
  // Two links pressed before the script. The place between them has its own heading, and no link to the later place gets the focus there.
  // The next step back goes to the first link.
  const guide = "/guides/llms-txt", first = "nav.toc li:nth-child(1) a", third = "nav.toc li:nth-child(3) a";
  const two = await visit(guide, { parsed: (q) => { q.click(first); q.click(third); } });
  two.tick(100);
  two.back();
  two.tick(100);
  const place = two.$(two.$(first)!.getAttribute("href")!)!;
  assert.ok(two.focused === place || place.contains(two.focused), `the focus is on ${two.focused.tagName}`);
  two.back();
  two.tick(100);
  assert.ok(two.focused === two.$(first), `the focus is on ${two.focused.tagName}`);
  // A place that the visitor wrote into the address bar was not reached through a link, so a step back moves neither the focus nor the window.
  for (const hash of [third, first].map((link) => two.$(link)!.getAttribute("href")!)) {
    const u = await visit(guide);
    u.address(hash);
    u.tick(100);
    const at = u.at;
    u.back();
    u.tick(100);
    assert.ok(at && u.at === at && !u.focused.matches("a"), `${hash}: the focus is on ${u.focused.tagName} and the window at ${u.at}`);
  }
  // On a page that was loaded again the same place may come from a typed address of the earlier load, so no link gets the focus.
  for (const arrival of ["reload", "back_forward"] as const) {
    const v = await visit(guide, { arrival, parsed: (q) => q.address(two.$(third)!.getAttribute("href")!) });
    v.tick(100);
    const at = v.at;
    v.back();
    v.tick(100);
    assert.ok(at && v.at === at && !v.focused.matches("a"), `${arrival}: the focus is on ${v.focused.tagName} and the window at ${v.at}`);
  }
  // An entry that kept its link goes to that link, however many there are.
  const t = await visit("/services");
  t.click(t.$$(many)[1]);
  t.tick(100);
  t.back();
  t.tick(100);
  assert.ok(t.focused === t.$$(many)[1], "the second of the links");
});

test("AG4: a refused address names a port when the URL parser reads one in it that is not read here", async () => {
  const PORT = "That address names a port. Enter the domain alone, like example.com.", OTHER = "That does not look like a public domain name. Enter a domain like example.com.";
  const said = async (typed: string) => {
    const path = "/llms-txt-validator?url=" + encodeURIComponent(typed);
    const json = await get(path, "application/json"), page = plain(await (await get(path)).text());
    const error = JSON.parse(await json.text()).error as string;
    assert.equal(json.status, 400, JSON.stringify(typed));
    assert.ok(page.includes(error), `${JSON.stringify(typed)}: the page says the same as the JSON answer`);
    return error;
  };
  // The URL parser takes any number of slashes after each of these schemes.
  for (const scheme of ["https:", "http:", "ftp:", "ws:", "wss:"]) for (const slashes of ["", "/", BACK, "//", BACK + BACK, "/" + BACK, BACK + "/", "///"]) for (const host of ["example.com", "localhost", "[::1]"]) {
    assert.equal(await said(scheme + slashes + host + ":8443/docs"), PORT, scheme + slashes + host);
    assert.equal(await said(scheme + slashes + host + ":abc"), PORT, scheme + slashes + host + " with a word");
  }
  // Characters that do not show, in front of the scheme: the JSON answer has no second press that would say it.
  for (const code of [0x200b, 0x200c, 0x200d, 0xad, 0x2060, 0x2800, 0xfeff]) assert.equal(await said(char(code) + "https://example.com:8443"), PORT, code.toString(16));
  // Ports 80 and 443 are read, so the fault of these is in the host.
  for (const typed of ["https://localhost:80", "[::1]:443", "[foo]:80", `https:${BACK}${BACK}[::1]:80`, "http://localhost:0443", char(0x200d) + "https://localhost:443"]) assert.equal(await said(typed), OTHER, typed);
  // And these name no port.
  for (const typed of ["https:localhost", "https:/localhost", "about:blank", "https:/localhost/a:8443", `https:${BACK}localhost?x:8443`, "https:user:word@localhost", "ftp:localhost", "ftp:/localhost/a:8443", "ws:localhost", "ftps:example"]) assert.equal(await said(typed), OTHER, typed);
});

test("AG5: the parity form names the characters that do not show once, and does not ask for another press of an address it has hidden", async () => {
  const once = "characters that do not show", again = "so check the field and press Check parity again.", whole = "so enter the whole address again.";
  const at = `user:pass@other.example`;
  const answer = async (entry: { url: string; markdownUrl?: string }) => {
    const field = entry.markdownUrl === undefined ? "url" : "markdownUrl";
    const body = new URLSearchParams(field === "url" ? { url: entry.url } : { url: entry.url, markdown_url: entry.markdownUrl! }).toString();
    const html = await (await get(PARITY, "text/html", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body })).text();
    const json = JSON.parse(await (await get(PARITY, "application/json", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(entry) })).text());
    return { error: plain(new RegExp(`id="mpc-${field}-err">([^<]*)<`).exec(html)![1]), shown: plain(new RegExp(`id="mpc-${field}"[^>]* value="([^"]*)"`).exec(html)![1]), json: json.summary.error as string };
  };
  for (const [typed, shown, end] of [
    [`https://turva.dev/blog${HIDDEN}?ref=a@b.fi`, "https://turva.dev/blog?ref=***", whole],
    [`https://turva.dev/nope?ref=a@b.fi${HIDDEN}`, "https://turva.dev/nope?ref=***", whole],
    [`https://turva.dev${BACK}${at}${HIDDEN}`, "https://***/", whole],
    [`https:/u:p@o${HIDDEN}`, "https://***/", whole],
    [`https://turva.dev/@a${HIDDEN}`, "https://turva.dev/@a", again],
    [`https://turva.dev/***${HIDDEN}`, "https://turva.dev/***", again],
    [`https://turva.dev/nope${HIDDEN}`, "https://turva.dev/nope", again]
  ]) for (const entry of [{ url: typed }, { url: PLAIN.url, markdownUrl: typed }]) {
    const a = await answer(entry), name = JSON.stringify(entry);
    assert.equal(a.shown, shown, name);
    assert.equal(a.error.split(once).length - 1, 1, `${name}: ${a.error}`);
    assert.ok(a.error.endsWith(end), `${name}: ${a.error}`);
    assert.ok(!a.json.includes("The form has left"), name + ": the JSON answer has no form");
  }
  // The error names the address as the field shows it, the last slash included.
  for (const typed of [`https://turva.dev${BACK}${at}`, `https://turva.dev/nope?ref=a@b.fi`]) {
    const a = await answer({ url: typed });
    assert.ok(a.error.startsWith(a.shown + " is not one of turva.dev's published pages") && a.json.startsWith(a.shown + " "), `${a.shown} | ${a.error} | ${a.json}`);
  }
});

test("AG7: the finding of 11 September 2026 is told as the past that it is", async () => {
  for (const accept of ["text/html", "text/markdown"]) {
    const text = visibleText(await (await get(PARITY, accept)).text());
    // The number of the errors stands in the post that the next sentence names (round 39, 2026-12-29).
    assert.match(text, /on 11 September 2026 found a Related heading and four links in its Markdown that the HTML left out\./, accept);
  }
});
