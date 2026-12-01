import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.ts";
import { validatorEnv } from "../test-support/validator-env.ts";

// Tests for the hosted validator, wave 2 of the Antigravity review fixes (Tek-941, 2026-12-01): K12 (echo boundary),
// K13 (Location bytes read as UTF-8), K14 to K18 (parser and check repairs), K45 (a failing reader.cancel) and the
// P3 check of the host guard. K13 to K18 change the passing set by decision (Tek-941 P8). The package
// turva-llms-txt-validator carries the same cases in test/aalto2-2026-12-01.test.ts.

const env = validatorEnv();
const head = "# T\n\n> s\n\n## Docs\n\n";

interface Check { id: string; status: string; detail: string }
interface Run { checks: Check[]; requested: string[]; status: number; body: string }

async function run(opts: { llms: string | ((u: URL) => Response | undefined); home?: string; url?: string; accept?: string }): Promise<Run> {
  const requested: string[] = [];
  const orig = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const u = new URL(typeof input === "string" ? input : (input as Request).url);
    requested.push(u.href);
    if (typeof opts.llms === "function") {
      const r = opts.llms(u);
      if (r) return r;
    }
    if (u.pathname === "/llms.txt" && typeof opts.llms === "string") return new Response(opts.llms, { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } });
    if (u.pathname === "/") return new Response(opts.home ?? "<!doctype html><html><head></head><body></body></html>", { status: 200, headers: { "content-type": "text/html" } });
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  try {
    const res = await worker.fetch(
      new Request("https://turva.dev/llms-txt-validator?url=" + encodeURIComponent(opts.url ?? "example.com"), { headers: { accept: opts.accept ?? "application/json" } }),
      env,
      {} as ExecutionContext
    );
    const text = await res.text();
    let checks: Check[] = [];
    if ((opts.accept ?? "application/json") === "application/json") {
      const parsed = JSON.parse(text) as { checks?: Check[] };
      checks = parsed.checks ?? [];
    }
    return { checks, requested, status: res.status, body: text };
  } finally {
    globalThis.fetch = orig;
  }
}
const check = (r: Run, id: string): Check => r.checks.find((c) => c.id === id)!;
const body = (b: string) => head + b;

// K12: the echo in the form names the parsed host only when it is the whole host after the last @.
test("K12: a prefix match after the last @ is not echoed", async () => {
  for (const [typed, leak] of [["//admin?@admin.example.com", "admin"], ["https://myuser:?@myuser.example.com", "myuser"], ["https://secret:?@secret.example.com", "secret"]] as const) {
    const r = await run({ llms: "x", url: typed, accept: "text/html" });
    const m = /id="vurl"[^>]*value="([^"]*)"/.exec(r.body);
    assert.ok(m, "the form field is there for " + typed);
    assert.ok(!m[1].includes(leak), typed + " echoed " + JSON.stringify(m[1]));
  }
});
test("K12: the host after the last @ is still echoed when it is the whole host", async () => {
  const r = await run({ llms: "x", url: "https://example.com/?@example.com", accept: "text/html" });
  assert.match(r.body, /id="vurl"[^>]*value="example\.com"/);
});

// K13: a Location whose bytes are UTF-8 text is read as UTF-8, as parity 0.2.43 does.
const rawUtf8 = (s: string) => Buffer.from(s, "utf8").toString("latin1");
test("K13: a raw UTF-8 Location is requested percent-encoded once and the final address is shown", async () => {
  const r = await run({
    llms: (u) => u.pathname === "/llms.txt"
      ? new Response(null, { status: 302, headers: { location: rawUtf8("/café/llms.txt") } })
      : u.pathname === "/caf%C3%A9/llms.txt" ? new Response(head + "- [A](https://example.com/a.md)\n", { status: 200, headers: { "content-type": "text/plain" } }) : undefined
  });
  assert.ok(r.requested.includes("https://example.com/caf%C3%A9/llms.txt"), JSON.stringify(r.requested));
  assert.ok(!r.requested.some((u) => u.includes("%C3%83")), "no double encoding: " + JSON.stringify(r.requested));
  assert.match(check(r, "http-status").detail, /caf%C3%A9/, check(r, "http-status").detail);
});
test("K13: an ASCII percent-encoded Location is unchanged", async () => {
  const r = await run({
    llms: (u) => u.pathname === "/llms.txt"
      ? new Response(null, { status: 302, headers: { location: "/caf%C3%A9/llms.txt" } })
      : u.pathname === "/caf%C3%A9/llms.txt" ? new Response(head + "- [A](https://example.com/a.md)\n", { status: 200, headers: { "content-type": "text/plain" } }) : undefined
  });
  assert.ok(r.requested.includes("https://example.com/caf%C3%A9/llms.txt"), JSON.stringify(r.requested));
  assert.match(check(r, "http-status").detail, /caf%C3%A9/);
});
test("K13: a Location with an invalid UTF-8 byte is resolved as it arrived", async () => {
  const r = await run({
    llms: (u) => u.pathname === "/llms.txt" ? new Response(null, { status: 302, headers: { location: "/a" + String.fromCharCode(0xff) + "b/llms.txt" } }) : undefined
  });
  assert.ok(r.requested.some((u) => u.startsWith("https://example.com/a%C3%BFb/")), JSON.stringify(r.requested));
});

// K14: a bracket in an image title or an image URL does not break the outer link.
test("K14: a closing bracket in an image title keeps the outer link", async () => {
  const r = await run({ llms: body('- [Guide ![icon](https://example.com/i.png "fig ]1")](https://example.com/guide)\n') });
  assert.equal(check(r, "links").status, "pass", check(r, "links").detail);
  assert.equal(check(r, "links").detail, "1 link, all absolute URLs");
});
test("K14: an opening bracket in an image URL query keeps the outer link", async () => {
  const r = await run({ llms: body("- [Guide ![icon](https://example.com/i.png?x=[1)](https://example.com/guide)\n") });
  assert.equal(check(r, "links").status, "pass", check(r, "links").detail);
});
test("K14: control without a bracket still passes", async () => {
  const r = await run({ llms: body('- [Guide ![icon](https://example.com/i.png "fig 1")](https://example.com/guide)\n') });
  assert.equal(check(r, "links").status, "pass", check(r, "links").detail);
});

// K15: an angle-bracket link destination is not an HTML tag.
test("K15: <guide (1).md> and <api> destinations are links and draw no HTML warning", async () => {
  for (const dest of ["<guide (1).md>", "<api>"]) {
    const r = await run({ llms: body("- [Guide](" + dest + ")\n") });
    assert.equal(check(r, "no-html").status, "pass", dest + ": " + check(r, "no-html").detail);
    assert.equal(check(r, "links").status, "pass", dest + ": " + check(r, "links").detail);
  }
});
test("K15: an absolute angle-bracket destination with a space stays clean", async () => {
  const r = await run({ llms: body("- [Guide](<https://example.com/a b>)\n") });
  assert.equal(check(r, "no-html").status, "pass", check(r, "no-html").detail);
});
test("K15: a real tag in prose still warns", async () => {
  const r = await run({ llms: body("- [Guide](https://example.com/g) <b>bold</b>\n") });
  assert.equal(check(r, "no-html").status, "warn");
});

// K16: v2-describedby is no pass for an empty or fragment-only target.
test("K16: an empty or fragment-only describedby target is no pass", async () => {
  for (const href of ["#top", "&nbsp;"]) {
    const r = await run({ llms: body("- [A](https://example.com/a.md)\n"), home: '<!doctype html><html><head><link rel="describedby" href="' + href + '"></head><body></body></html>' });
    assert.notEqual(check(r, "v2-describedby").status, "pass", href + ": " + check(r, "v2-describedby").detail);
  }
});
test("K16: a real describedby target still passes", async () => {
  const r = await run({ llms: body("- [A](https://example.com/a.md)\n"), home: '<!doctype html><html><head><link rel="describedby" href="/llms.txt"></head><body></body></html>' });
  assert.equal(check(r, "v2-describedby").status, "pass", check(r, "v2-describedby").detail);
});

// K16 follow-up: the markdown alternate relation ignores a target that points nowhere in the same way.
const altHome = (href: string) => '<!doctype html><html><head><link rel="alternate" type="text/markdown" href="' + href + '"></head><body></body></html>';
const altHeaderRun = (target: string) => run({
  llms: (u) => {
    if (u.pathname === "/llms.txt") return new Response(body("- [A](https://example.com/a.md)\n"), { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } });
    if (u.pathname === "/") return new Response("<!doctype html><html><head></head><body></body></html>", { status: 200, headers: { "content-type": "text/html", link: "<" + target + '>; rel="alternate"; type="text/markdown"' } });
    return undefined;
  },
});
test("K16: an empty or fragment-only markdown alternate link element is no relation", async () => {
  for (const href of ["#top", "#", "", "&nbsp;"]) {
    const r = await run({ llms: body("- [A](https://example.com/a.md)\n"), home: altHome(href) });
    assert.equal(check(r, "v2-markdown-alternate").status, "info", JSON.stringify(href) + ": " + check(r, "v2-markdown-alternate").detail);
  }
});
test("K16: an empty or fragment-only markdown alternate Link header is no relation", async () => {
  for (const target of ["#top", "#", "", "\u00a0"]) {
    const r = await altHeaderRun(target);
    assert.equal(check(r, "v2-markdown-alternate").status, "info", JSON.stringify(target) + ": " + check(r, "v2-markdown-alternate").detail);
  }
});
test("K16: a real markdown alternate target still passes in the link element and in the Link header", async () => {
  const a = await run({ llms: body("- [A](https://example.com/a.md)\n"), home: altHome("/index.md") });
  assert.equal(check(a, "v2-markdown-alternate").status, "pass", check(a, "v2-markdown-alternate").detail);
  const b = await altHeaderRun("/index.md");
  assert.equal(check(b, "v2-markdown-alternate").status, "pass", check(b, "v2-markdown-alternate").detail);
});

// K17: a fenced block at the start is not read as the summary.
test("K17: a quote inside a leading code fence is no summary", async () => {
  const r = await run({ llms: "```\n> fenced quote\n```\n\n## Docs\n\n- [A](https://example.com/a.md)\n" });
  assert.notEqual(check(r, "summary").status, "pass", check(r, "summary").detail);
});
test("K17: a quote inside a leading HTML comment is no summary", async () => {
  const r = await run({ llms: "<!--\n> hidden quote\n-->\n\n## Docs\n\n- [A](https://example.com/a.md)\n" });
  assert.notEqual(check(r, "summary").status, "pass", check(r, "summary").detail);
});
test("K17: a real summary after a title still passes", async () => {
  const r = await run({ llms: body("- [A](https://example.com/a.md)\n") });
  assert.equal(check(r, "summary").status, "pass");
});

// K18: (a) a definition title on the next line, (c) a list under H2 after two setext H1s.
test("K18a: a reference definition with its title on the next line does not warn", async () => {
  const r = await run({ llms: body('- [a]\n- [b]\n\n[a]: https://example.com/a\n  "Title"\n[b]: https://example.com/b\n') });
  assert.equal(check(r, "links").status, "pass", check(r, "links").detail);
  assert.equal(check(r, "links").detail, "2 links, all absolute URLs");
});
test("K18c: an H2 list after two setext H1s counts as a section with a file list", async () => {
  const r = await run({ llms: "Title\n=====\n\n> s\n\nOther\n=====\n\n## D\n\n- [A](https://example.com/a.md)\n" });
  assert.match(check(r, "sections").detail, /1 section, 1 carrying a file list/, check(r, "sections").detail);
});

// K45: a reader.cancel that throws after the cap is not a network error.
test("K45: a failing reader.cancel on an oversize body returns the truncated result", async () => {
  const chunk = new Uint8Array(1024 * 1024).fill(65);
  let sent = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) { controller.enqueue(chunk); sent++; if (sent > 5) controller.close(); },
    cancel() { throw new Error("cancel failed"); }
  });
  const r = await run({ llms: (u) => u.pathname === "/llms.txt" ? new Response(stream, { status: 200, headers: { "content-type": "text/plain" } }) : undefined });
  assert.equal(r.status, 200, r.body.slice(0, 200));
  assert.equal(check(r, "size").detail, "over 256 KiB, read truncated");
});

// P3 (R5.3, R5.4): the host guard blocks internal-use names; the TLD list is the eleven of the package.
test("P3: internal-use names are refused with 400 before any fetch", async () => {
  for (const u of ["home.arpa", "foo.home.arpa", "localhost..", "foo.localhost..", "intranet.corp", "x.localdomain", "x.lan", "x.local", "x.internal", "localhost", "x.test", "x.invalid", "x.onion", "x.home", "in-addr.arpa"]) {
    const r = await run({ llms: "x", url: u });
    assert.equal(r.status, 400, u);
    assert.equal(r.requested.length, 0, u + " reached fetch");
  }
});
test("P3: a public name passes the guard", async () => {
  const r = await run({ llms: body("- [A](https://example.com/a.md)\n"), url: "docs.example.org" });
  assert.equal(r.status, 200);
});
