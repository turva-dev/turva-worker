import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.ts";
import { OPEN, visit } from "../test-support/browser.ts";
import { visibleText } from "../test-support/html-text.ts";
import { PARITY, PLAIN } from "../test-support/parity-form.ts";

// Codex round 18 (Q01) and the Antigravity run of 2026-12-26 (AH3 to AH6), both on 3.318.3, with the cases that further trials found
// beside them. AH1 had been fixed in 3.318.4 (markdown-parity-pin-0239.test.ts). What a browser does with the focus and the window was
// measured in Chromium, Firefox and WebKit against the Worker in workerd. Every test here fails on 3.318.4.

const char = (code: number) => String.fromCharCode(code);
const BACK = char(92);
const HIDDEN = char(0x200b);
const get = (path: string, accept = "text/html", init: RequestInit = {}): Promise<Response> =>
  (worker as any).fetch(new Request("https://turva.dev" + path, { ...init, headers: { accept, ...(init.headers as Record<string, string>) } }), OPEN, { waitUntil() {}, passThroughOnException() {} });
const plain = (html: string) => html.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

test("Q01: a step back that leaves the button of a fold out of the window takes the focus from it", async () => {
  // Several links lead to this place. One of them was pressed before the page's script came, so nobody can tell which one, and the browser
  // had given the focus to the button of the fold.
  const link = 'main a[href$="#active-security-testing"]', row = "#active-security-testing";
  for (const how of ["a link before the script", "a typed address"]) {
    const start = async () => {
      const p = await visit("/services", { parsed: (q) => { if (how !== "a typed address") q.click(link); } });
      if (how === "a typed address") p.address(row);
      p.tick(100);
      assert.ok(p.focused === p.$(row), `${how}: the focus is on ${p.focused.tagName}`);
      return p;
    };
    // The browser takes the window back to where the visitor was, and the button is below it.
    const p = await start();
    p.back();
    p.scroll("h1");
    p.tick(100);
    assert.ok(p.$(row)!.getBoundingClientRect().top > 800, "the button is out of the window");
    assert.equal(p.active, "BODY", `${how}: Enter would open or close a fold that is out of the window`);
    // The same when it is above the window.
    const q = await start();
    q.back();
    q.scroll("footer");
    q.tick(100);
    assert.ok(q.$(row)!.getBoundingClientRect().bottom <= 0 && q.active === "BODY", `${how}, above: ${q.active}`);
    // A button that is in the window keeps the focus.
    const r = await start();
    r.back();
    r.scroll(row, -100);
    r.tick(100);
    assert.ok(r.focused === r.$(row), `${how}, in the window: ${r.active}`);
    // And so does anything that the visitor has gone to since.
    const s = await start();
    s.$("footer a")!.focus();
    s.back();
    s.scroll("h1");
    s.tick(100);
    assert.ok(s.focused === s.$("footer a"), `${how}, gone on: ${s.active}`);
  }
  // One link leads to this place, so the step back goes to the link as before.
  const only = 'nav.toc a[href="#roles"]';
  const t = await visit("/legal", { parsed: (p) => p.click(only) });
  t.tick(100);
  t.back();
  t.scroll("h1");
  t.tick(100);
  assert.ok(t.focused === t.$(only), t.active);
});

test("AH6: a fold that the visitor shut before the page's script came stays shut, and a page opened at a fold has it open before the script", async () => {
  for (const [path, link, row] of [["/legal", 'nav.toc a[href="#roles"]', "#roles"], ["/services", 'main a[href$="#active-security-testing"]', "#active-security-testing"]]) {
    const isOpen = (p: Awaited<ReturnType<typeof visit>>) => p.$(row)!.closest("details")!.open;
    const seen: boolean[] = [];
    // While the script is on its way, and while the page itself is.
    for (const when of ["parsed", "reading"]) {
      const p = await visit(path, { [when]: (q: Awaited<ReturnType<typeof visit>>) => { q.click(link); seen.push(isOpen(q)); q.click(row); seen.push(isOpen(q)); } });
      assert.deepEqual([...seen.splice(0), isOpen(p)], [true, false, false], `${path}, ${when}: open after the link, shut by the visitor, shut when the script has come`);
      // The next press of the link opens it.
      p.click(link);
      assert.ok(isOpen(p), `${path}, ${when}: the link opens it again`);
    }
    const direct = await visit(path + row, { parsed: (q) => { seen.push(isOpen(q)); } });
    assert.deepEqual([...seen.splice(0), isOpen(direct)], [true, true], `${path}${row}: open when the page has been read`);
    // Another fold that the visitor opened does not keep the one in the address shut.
    const other = await visit(path + row, { reading: (q) => q.click(q.$$("details.fold > summary").filter((s) => "#" + s.id !== row)[0]) });
    assert.ok(isOpen(other) && other.$$("details.fold").filter((f) => f.open).length === 2, `${path}${row}: both are open`);
    assert.equal((await visit(path)).$$("details.fold").filter((f) => f.open).length, 0, `${path}: no fold is open without a place in the address`);
  }
});

test("AH3: the parity form does not ask for another press of an address it has hidden a part of, also when the visitor typed ***", async () => {
  const again = "so check the field and press Check parity again.", whole = "so enter the whole address again.";
  const answer = async (entry: { url: string; markdownUrl?: string }) => {
    const field = entry.markdownUrl === undefined ? "url" : "markdownUrl";
    const body = new URLSearchParams(field === "url" ? { url: entry.url } : { url: entry.url, markdown_url: entry.markdownUrl! }).toString();
    const html = await (await get(PARITY, "text/html", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body })).text();
    return { error: plain(new RegExp(`id="mpc-${field}-err">([^<]*)<`).exec(html)![1]), shown: plain(new RegExp(`id="mpc-${field}"[^>]* value="([^"]*)"`).exec(html)![1]) };
  };
  // The character that does not show is once at the start, once in the middle and once at the end of the address.
  const placed = (typed: string) => [HIDDEN + typed, typed.replace("/***", "/***" + HIDDEN), typed + HIDDEN];
  for (const [typed, shown, end] of [
    ["https://turva.dev/nope/***?a=1 user:x@other.example", null, whole],
    ["https://turva.dev/nope/***?ref=a@b.fi", "https://turva.dev/nope/***?ref=***", whole],
    ["https://turva.dev/nope/***?token=secret", "https://turva.dev/nope/***?token=***", whole],
    ["https://turva.dev/nope/***", "https://turva.dev/nope/***", again],
    ["https://turva.dev/nope/***/more", "https://turva.dev/nope/***/more", again]
  ] as [string, string | null, string][]) for (const text of placed(typed)) for (const entry of [{ url: text }, { url: PLAIN.url, markdownUrl: text }]) {
    const a = await answer(entry), name = JSON.stringify(entry);
    // Behind such a character at the start, the package reads no address in a text with an at sign, and hides all of it.
    if (shown !== null) assert.equal(a.shown, text.startsWith(HIDDEN) && text.includes("@") ? "***" : shown, name);
    assert.ok(a.shown.includes("***") && !a.shown.includes("user:x"), `${name}: ${a.shown}`);
    assert.ok(a.error.endsWith(end), `${name}: ${a.error}`);
  }
});

test("AH4: an address without a host names no port, whatever its path says", async () => {
  const PORT = "That address names a port. Enter the domain alone, like example.com.", OTHER = "That does not look like a public domain name. Enter a domain like example.com.";
  const said = async (typed: string) => {
    const path = "/llms-txt-validator?url=" + encodeURIComponent(typed);
    const json = await get(path, "application/json"), page = plain(await (await get(path)).text());
    const error = JSON.parse(await json.text()).error as string;
    assert.equal(json.status, 400, JSON.stringify(typed));
    assert.ok(page.includes(error), `${JSON.stringify(typed)}: the page says the same as the JSON answer`);
    return error;
  };
  for (const scheme of ["file:", "gopher:", "custom:"]) {
    for (const rest of ["///foo:bar", "///turva.dev:8443", "////turva.dev:8443", BACK + BACK + "foo:bar", BACK + BACK + "turva.dev:8443", "/" + BACK + "turva.dev:8443"]) {
      assert.equal(new URL(scheme === "file:" ? "gopher:" + rest : scheme + rest).port, "", scheme + rest);
      assert.equal(await said(scheme + rest), OTHER, scheme + rest);
    }
    // Two slashes and a host: the port is named.
    assert.equal(await said(scheme + "//turva.dev:8443/docs"), PORT, scheme);
  }
  // Without a scheme any number of slashes leads to a host, as before.
  for (const typed of ["//turva.dev:8443", "///turva.dev:8443", BACK + BACK + "turva.dev:8443", "turva.dev:8443"]) assert.equal(await said(typed), PORT, typed);
});

test("AH5: the post on the two auth.md conventions tells of the score as it was when the file was written", async () => {
  for (const [path, accept] of [["/blog/two-auth-md-dialects", "text/html"], ["/blog/two-auth-md-dialects.md", "text/markdown"], ["/llms-full.txt", "text/plain"]]) {
    const text = visibleText(await (await get(path, accept)).text());
    assert.ok(text.includes("a rename would have dropped a check that counted toward this site's own score"), path);
  }
});
