import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, rmSync } from "node:fs";
import { run as mpcRun, errorReport as mpcErrorReport, renderJson, RunError as MpcRunError, maskUrl as mpcMaskUrl, maskEnteredValue as mpcMaskEnteredValue, TOOL_VERSION } from "markdown-parity-check";
import { parse as cssWhatParse } from "css-what";
import { stripTypes } from "../test-support/strip-types.ts";

// The hosted Markdown parity check reads the package's error text by regex to decide which field an error belongs to
// (the branch `^(Invalid selector|Selector )` in parityRunCheck), and a changed message once slipped through a pin raise
// (mds/gotchas.md 2026-09-29 (jatko 3)). markdown-parity-check 0.2.39 added a third RunError form: a link target over
// 8192 characters ends the comparison. Each branch of that handler is exercised here on the real parityRunCheck, evaluated
// from the Worker source, with the real package and two pages served from a stub, because no published page has such a link.

const src = stripTypes(readFileSync(new URL("../src/worker.ts", import.meta.url), "utf8"));
function slice(from: string, to: string) {
  const a = src.indexOf(from);
  assert.notEqual(a, -1, "anchor missing in worker.ts: " + from);
  const b = src.indexOf(to, a + from.length);
  assert.notEqual(b, -1, "end anchor missing in worker.ts: " + to);
  return src.slice(a, b);
}

type Check = { status: number; report: any; field: string | null };
function checker(htmlBody: string, markdownBody: string): (input: Record<string, unknown>) => Promise<Check> {
  const code = [
    slice("const PARITY_LIMITS = ", "\nconst PARITY_MAX_REQUEST_BYTES"),
    slice("const PARITY_MAX_SELECTOR_CHARS = ", "\nconst PARITY_FINDINGS_SHOWN"),
    slice("class ParityError ", "\nfunction parityIsSelf("),
    slice("function parityIsSelf(", "\n// A published page: the home page"),
    slice("function cut(", "\n// Unicode bidi controls"),
    slice("function parityOptions(", "\nfunction parityResponse("),
    "return parityRunCheck;"
  ].join("\n");
  const page = (accept: string, body: string, url: string) => ({
    meta: { kind: "url", url, requestedUrl: url, status: 200, contentType: accept === "text/html" ? "text/html; charset=utf-8" : "text/markdown; charset=utf-8", accept, redirects: 0, bytes: body.length, baseUrl: url },
    body,
    base: url
  });
  const parityFetchSelf = async (start: URL, accept: string) => page(accept, accept === "text/html" ? htmlBody : markdownBody, start.href);
  // Since v3.284.0 the selector guard parses the selector with css-what (parityParsedShape), so the real parser is passed in too.
  // Since v3.305.0 (Tek-1016 K20) the selector shown apart is the package's own maskEnteredValue, so that export is passed in too.
  const make = new Function("mpcRun", "mpcErrorReport", "MpcRunError", "mpcMaskUrl", "mpcMaskEnteredValue", "isValidPublicHost", "paritySelfPathAllowed", "parityFetchSelf", "parityRemote", "cssWhatParse", code);
  const parityRunCheck = make(mpcRun, mpcErrorReport, MpcRunError, mpcMaskUrl, mpcMaskEnteredValue, () => true, () => true, parityFetchSelf, async () => { throw new Error("remote path is off"); }, cssWhatParse) as (i: Record<string, unknown>, e: unknown) => Promise<Check>;
  return (input) => parityRunCheck({ markdownUrl: undefined, selector: undefined, frontMatter: "keep", strict: false, ...input }, {});
}

const PAGE = "https://turva.dev/tools";
const html = (href: string) => `<main><h1>Tools</h1><p>Read <a href="${href}">the guide</a>.</p></main>`;
const md = (dest: string) => `# Tools\n\nRead [the guide](${dest}).\n`;
const longTarget = (n: number) => "https://turva.dev/" + "a".repeat(n - "https://turva.dev/".length);
const LONG = /^A link target is (\d+) characters long, more than the limit of 8192\. The comparison was not run\.$/;


test("pin 0.2.39: a link target over 8192 characters in the HTML answers 422 on no field, names its length and does not repeat the target", async () => {
  const target = longTarget(9000);
  const r = await checker(html(target), md("https://turva.dev/x"))({ url: PAGE });
  assert.equal(r.status, 422);
  assert.equal(r.field, null, "the regex branch for selectors must not claim it");
  const m = LONG.exec(r.report.summary.error);
  assert.ok(m, r.report.summary.error);
  assert.equal(m![1], "9000");
  assert.equal(r.report.summary.result, "error");
  assert.equal(r.report.summary.errorValue, undefined);
  assert.ok(!renderJson(r.report).includes(target.slice(18, 60)), "the long target is not in the answer");
});

test("pin 0.2.39: a link target over 8192 characters in the Markdown answers the same 422 on no field", async () => {
  const r = await checker(html("https://turva.dev/x"), md(longTarget(8193)))({ url: PAGE });
  assert.equal(r.status, 422);
  assert.equal(r.field, null);
  assert.match(r.report.summary.error, LONG);
  assert.equal(LONG.exec(r.report.summary.error)![1], "8193");
});

test("pin 0.2.39: a link target of exactly 8192 characters is compared, not refused", async () => {
  const target = longTarget(8192);
  const r = await checker(html(target), md(target))({ url: PAGE });
  assert.equal(r.status, 200);
  assert.equal(r.field, null);
  assert.ok(r.report.summary.result === "pass" || r.report.summary.result === "fail", r.report.summary.result);
});

// `div[` is refused earlier, by the site's own selector shape parser (css-what throws on it), so this case does not
// reach the package branch `^Invalid selector`. It pins the answer a visitor gets, which is the same either way
// (R4/n24 of the 2026-12-07 outside read).
test("pin 0.2.39: an unparsable selector answers 422 on the selector field with the fixed sentence and the value apart", async () => {
  const r = await checker(html("https://turva.dev/x"), md("https://turva.dev/x"))({ url: PAGE, selector: "div[" });
  assert.equal(r.status, 422);
  assert.equal(r.field, "selector");
  assert.equal(r.report.summary.error, "The CSS selector is not valid.");
  assert.equal(r.report.summary.errorValue, "div[");
});

test("pin 0.2.39: a selector that matches nothing is the branch `^Selector `: field selector, the fixed sentence, the value apart", async () => {
  const r = await checker(html("https://turva.dev/x"), md("https://turva.dev/x"))({ url: PAGE, selector: "#nothing-here" });
  assert.equal(r.status, 422);
  assert.equal(r.field, "selector");
  assert.equal(r.report.summary.error, "The CSS selector matched nothing on the page. Clear it to compare the default content.");
  assert.equal(r.report.summary.errorValue, "#nothing-here");
});

test("pin 0.2.39: any other package error answers 422 on no field with the package's own sentence", async () => {
  const r = await checker("<main></main>", md("https://turva.dev/x"))({ url: PAGE });
  assert.equal(r.status, 422);
  assert.equal(r.field, null);
  assert.match(r.report.summary.error, /^HTML main content is empty/);
});

// markdown-parity-check 0.2.40 (hosted since v3.257.2) shows text of the shape name:secret@host.tld/path, with no scheme
// separator, as name:***@host.tld/path, and the email link the Markdown parser reads out of it as ***. These tests run the
// whole hosted route (worker.fetch, the real handler, limiter, JSON and HTML renderers) over a copy of the Worker source whose
// page source is replaced by two stubbed pages, because no published page holds the shape. The copy sits in test-support/
// under a name of its own and is removed when the file's tests are done.
const STUB_URL = new URL("../test-support/.hosted-stub-" + process.pid + "-" + Math.random().toString(36).slice(2, 8) + ".ts", import.meta.url);
after(() => { rmSync(STUB_URL, { force: true }); });
type Route = { fetch(r: Request, e: unknown): Promise<Response> };
let routeOnce: Promise<Route> | null = null;
function hostedRoute(): Promise<Route> {
  routeOnce ??= (async () => {
    // 2026-12-14 (Tek-1009 K12): the function takes the name of the field the address came from.
    // 2026-12-25 (Tek-1082, AF2): and the address as it was typed.
    const marker = "async function parityFetchSelf(start: URL, accept: string, env: Env, field = \"url\", raw = start.href): Promise<ParityPage> {";
    assert.equal(src0.split(marker).length, 2, "the page source function is in worker.ts exactly once");
    writeFileSync(STUB_URL, src0.replace(marker, marker + " const stubbed = (globalThis as any).__parityStubPages; if (stubbed) return stubbed(start, accept);"));
    return (await import(STUB_URL.href)).default as Route;
  })();
  return routeOnce;
}
const src0 = readFileSync(new URL("../src/worker.ts", import.meta.url), "utf8");
const SECRET = "QzXv7Kp9Wm";
// 2026-12-26 (Tek-1084): the JSON request names the Markdown address markdownUrl. Before, a test that gave markdown_url read only the
// error about an unknown field there. With ownPages the Worker reads its own pages, so an error of its own fetch can be read as well.
async function viaRoute(htmlBody: string, markdownBody: string, input: Record<string, string>, accept: "json" | "html", ownPages = false) {
  const route = await hostedRoute();
  const stubPage = (a: string, body: string, url: string) => ({
    meta: { kind: "url", url, requestedUrl: url, status: 200, contentType: a === "text/html" ? "text/html; charset=utf-8" : "text/markdown; charset=utf-8", accept: a, redirects: 0, bytes: body.length, baseUrl: url },
    body,
    base: url
  });
  if (!ownPages) (globalThis as any).__parityStubPages = (start: URL, a: string) => stubPage(a, a === "text/html" ? htmlBody : markdownBody, start.href);
  const { markdown_url: markdownUrl, ...rest } = input;
  try {
    const env = { PARITY_LIMITER: { async limit() { return { success: true }; } } };
    const init: RequestInit = accept === "json"
      ? { method: "POST", headers: { accept: "application/json", "content-type": "application/json", "cf-connecting-ip": "203.0.113.9" }, body: JSON.stringify({ ...rest, markdownUrl }) }
      : { method: "POST", headers: { accept: "text/html", "content-type": "application/x-www-form-urlencoded", "cf-connecting-ip": "203.0.113.9" }, body: new URLSearchParams(input).toString() };
    const res = await route.fetch(new Request("https://turva.dev/markdown-parity-check", init), env);
    return { status: res.status, text: await res.text() };
  } finally {
    delete (globalThis as any).__parityStubPages;
  }
}
const shapeHtml = `<main><h1>Tools</h1><p>Read the guide.</p></main>`;
const shapeMd = `# Tools\n\nWrite to user:${SECRET}@host.tld/path for access.\n\nRead the guide.\n\n[user:${SECRET}@host.tld/p?k=v](https://turva.dev/x)\n`;

// 2026-12-01: the pin moved from 0.2.43 to 0.2.45 (a sign in front of a currency symbol is part of the
// number, and internal-use names are refused by their last label). The tests below that name 0.2.43
// describe behaviour that 0.2.45 keeps.
// 2026-12-01: the pin moved from 0.2.45 to 0.2.46 (the trailing-dot strip of the address policy runs in linear
// time, CodeQL alert 8 of that repository); every verdict is the same as in 0.2.45.
// 2026-12-02: the pin moved from 0.2.46 to 0.2.47, the package's share of the Antigravity security audit fixes
// (Tek-944). Every page of the site still passes its own check with no finding (test/markdown-parity.test.ts).
// 2026-12-06: the pin moved from 0.2.47 to 0.2.52, the package's share of the Antigravity Cloudflare security round
// fixes (Tek-954): 0.2.50 masking and limits, 0.2.51 browser-faithful HTML reading, 0.2.52 follow-ups. Every page of the
// site still passes its own check with no finding (test/markdown-parity.test.ts).
// 2026-12-06: the pin moved from 0.2.52 to 0.2.54 (Tek-961): 0.2.53 and 0.2.54 read more HTML shapes by the browser's
// tree-building rules, and 0.2.54 stops parsing a deeply nested page once no later tag can bring it back under the depth
// limit. Every page of the site still passes its own check
// with no finding (test/markdown-parity.test.ts).
// 2026-12-07: the pin moved from 0.2.54 to 0.2.56: 0.2.55 reads more HTML shapes by the browser's tree-building rules
// (svg, math, noscript, template and the end tags of formatting elements across Markdown list items), and 0.2.56 changes
// only the package's README and comments. Every page of the site still passes its own check with no finding
// (test/markdown-parity.test.ts).
// 2026-12-08: the pin moved from 0.2.56 to 0.2.57 (Tek-969): inline HTML in a Markdown paragraph or heading shares the
// stack of open elements with the raw HTML blocks, more foreign content, select and table shapes follow the browser's
// tree-building rules, and deep svg and math pages read faster. Every page of the site still passes its own check with no
// finding (test/markdown-parity.test.ts).
// 2026-12-10: the pin moved from 0.2.57 to 0.2.59 (Tek-981 to Tek-983): 0.2.58 is a documentation release, and 0.2.59
// masks more shapes of user information in report text and corrects the documentation after an outside documentation
// read; the comparison is unchanged. Every page of the site still passes its own check with no finding
// (test/markdown-parity.test.ts).
// 2026-12-11: the pin moved from 0.2.59 to 0.2.61 (Tek-990 K10): 0.2.60 takes css-what 8.1.0 and 0.2.61 bounds the
// heap and the nesting depth of the comparison after the outside security audit of 2026-12-10. Every page of the site
// still passes its own check with no finding (test/markdown-parity.test.ts).
// 2026-12-11: the pin moved from 0.2.61 to 0.2.62: 0.2.62 closes the stray end tag cases in comments, attributes and
// foreign content, reports a deep nesting under a hidden element as a depth error, and shows a relative link against an
// absolute target on another host as LINK_TARGET_CHANGED without --strict. Every page of the site still passes its own
// check with no finding (test/markdown-parity.test.ts).
// 2026-12-15: the pin moved from 0.2.62 to 0.2.65. 0.2.63 and 0.2.64 are documentation and package metadata only. 0.2.65
// is the package's share of the outside audit of 2026-12-15 (findings M8 and M9, both decided by the maintainer): the
// inline HTML fallback always gives a MARKDOWN_INLINE_HTML_UNSUPPORTED warning once a paragraph leaves the depth limit plus
// 16 elements open (528 with the hosted maxNestingDepth of 512), and without a base URL a network-path or empty link
// reference against another host, another port or a non-http(s) scheme is LINK_TARGET_CHANGED. Only M8 reaches the route:
// the route always gives both sides a base (the fetched address), so M9's no-base rule never applies here and its test
// below is a regression guard that was green on 0.2.62 too. Every page of the site still passes its own check with no
// finding (test/markdown-parity.test.ts).
// 2026-12-16: the pin moved from 0.2.65 to 0.2.66, the package's share of finding U3 of the outside re-audit of
// 2026-12-15. 0.2.66 changes only the text a report shows, never a finding code, a comparison key or a result. Through
// this route one shape changes: a link target made of a slash, an invisible character and a slash before
// user:password@host (a path to the URL parser that reads as an authority) is shown as //***, where 0.2.65 showed it in
// full in both answers (measured 2026-12-16 with 0.2.65 swapped in: the JSON link finding showed the target with the
// password). A target with user information behind a leading U+2800, U+FFFC or noncharacter was already shown as ***
// through the route on 0.2.65, so that test below is a regression guard. Every page of the site still passes its own
// check with no finding (test/markdown-parity.test.ts).
// 2026-12-16 (Tek-1016 K23): the pin moved from 0.2.66 to 0.2.67, the package's share of the Antigravity skill runs of
// 2026-12-16. 0.2.67 changes only the text a report, an error or a log line shows, never a finding code, a comparison key or
// a result. It decides the shape of a link target after every character outside printable ASCII is removed, also right
// after two slashes, and it exports maskEnteredValue, which the route now uses for the selector, the typed addresses of
// the form and the errors of its own fetch (K20). Every page of the site still passes its own check with no finding.
// 2026-12-20 (Tek-1044): the pin moved from 0.2.67 to 0.2.69. 0.2.69 changes only text that is shown, never a finding code,
// a comparison key, a result or an exit code: the query value and the fragment of a scheme-less address with user
// information whose host holds a listed invisible character (M2) are masked or removed, and control characters in echoed
// file names are no longer shown raw. Through this route the shape reaches the HTML form echo of the typed url and
// markdown_url fields (measured with 0.2.67 swapped in: the query value and the fragment came back in the 400 page).
// 2026-12-20 (Tek-1047): the pin moved from 0.2.69 to 0.2.70. 0.2.70 changes only text that is shown: the unexpected-error
// branch reports a redacted message without stack frames, and no finding code, comparison key, result or exit code moved.
// 2026-12-22 (Tek-1054): the pin moved from 0.2.70 to 0.2.71. Through this route the change that can show is the masking of
// a scheme-less link target whose password holds an angle bracket; the file and network changes of 0.2.71 are not reachable here.
// 2026-12-25 (Tek-1079): the pin moved from 0.2.71 to 0.2.73. 0.2.72 changed only its version number and its own lockfile. 0.2.73 ends the
// first sentence of a message with a full stop, and the value of a finding about the Markdown response is in after and no longer in before.
// 2026-12-26 (Tek-1084): the pin moved from 0.2.73 to 0.2.75. In the published code, 0.2.74 changed only the version number. 0.2.75 has
// two masked forms of a typed address, one of the text as typed and one of the address that the URL parser reads. It shows the one that
// shows less, and *** when each shows something that the other hides. Through this route the change shows in the HTML form, which repeats
// the typed value, and in the errors of its own fetch, which name the address. No status, finding or result changed.
// 2026-12-26 (Tek-1087): the pin moved from 0.2.75 to 0.2.77. In the published code, 0.2.76 changed only the version number. 0.2.77
// finds the user name in a query name whatever character outside ASCII it ends in. Until then a password behind an upper-case umlaut was
// shown and one behind a lower-case umlaut was not (AH2 of the Antigravity run of that day). No status, finding or result changed.
// 2026-12-28 (Tek-1101, Tek-1105): the pin moved from 0.2.77 to 0.3.1. Since 0.3.0 one parser, parse5, reads the page and the HTML that
// the Markdown is written as, and no report has MARKDOWN_RAW_HTML_SKIPPED. A paragraph that leaves many elements open is no longer read
// without its tags: up to the hosted limit of 512 levels it is compared, and above it the run ends with an error. The test of 528 open
// elements below had pinned the old rule and now pins this one.
test("pin 0.3.1: the package is the pinned one", () => {
  assert.equal(TOOL_VERSION, "0.3.1");
  assert.equal(JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).dependencies["markdown-parity-check"], "0.3.1");
});

// 0.3.1: two links that change places in one sentence are told also when a comma moves with them. 0.2.77 passed this pair.
test("pin 0.3.1: two links that changed places are errors in both answers of the route", async () => {
  const htmlBody = `<main><h1>Tools</h1><p>Official <a href="/a">here</a>, mirror <a href="/b">here,</a> now.</p></main>`;
  const markdown = `# Tools\n\nOfficial [here,](/b) mirror [here](/a), now.\n`;
  const json = await viaRoute(htmlBody, markdown, { url: PAGE }, "json");
  assert.equal(json.status, 200, json.text.slice(0, 300));
  const report = JSON.parse(json.text);
  const codes = report.findings.map((f: { code: string }) => f.code);
  assert.equal(codes.filter((c: string) => c === "LINK_TARGET_CHANGED").length, 2, JSON.stringify(codes));
  assert.equal(report.summary.result, "fail");
  const html = await viaRoute(htmlBody, markdown, { url: PAGE }, "html");
  assert.equal(html.status, 200);
  assert.ok(html.text.includes("LINK_TARGET_CHANGED"));
});

test("pin 0.2.77: a typed address shows no password behind a character outside ASCII, and no host from a query value or a fragment, in both answers of the route", async () => {
  const CANARY = "pwcanaryE5x3k";
  // The last byte of the first one begins with a hex letter in percent-encoding, and the last bytes of the others do not.
  const names = [0xe4, 0xc4, 0xd6, 0xc5, 0x3c9, 0x6587, 0x1f600].map((code) => `?k${String.fromCodePoint(code)}:${CANARY}@other.example/q`);
  const ends = [...names, `?a=1 user:x@${CANARY}.example/q`, `#x user:x@${CANARY}.example/q`];
  const shown: string[] = [];
  for (const end of ends) {
    // A stubbed page gives a report. An address that is no page of the site gives the error of the route's own fetch.
    for (const [page, status] of [[PAGE, 200], ["https://turva.dev/no-such-page", 403]] as const) {
      for (const input of [{ url: page + end }, { url: PAGE, markdown_url: page + end }] as Record<string, string>[]) {
        for (const accept of ["html", "json"] as const) {
          const r = await viaRoute(shapeHtml, shapeMd, input, accept, status === 403);
          assert.equal(r.status, status, accept + " " + JSON.stringify(input));
          if (r.text.includes(CANARY)) shown.push(accept + " " + JSON.stringify(input));
        }
      }
    }
  }
  assert.deepEqual(shown, []);
});

// 2026-12-26: The route removes the characters that do not show from what it repeats. Because the package masks these addresses as they
// were typed, the answer must not show the password that the package hides, at any of the places tried here. The next address has a ..
// segment once the character is gone, and the answer must not show the segment that the URL parser then drops. The last two addresses are
// controls: the mask already hid everything before the at sign, and it still names the host.
test("a character that does not show does not bring out a password, in both answers and both address fields", async () => {
  const CANARY = "pwcanaryR6x3k", page = "https://turva.dev/no-such-page", shown: string[] = [];
  const send = (address: string, own: "html" | "json", second: boolean) => viaRoute(shapeHtml, shapeMd, second ? { url: PAGE, markdown_url: address } : { url: address }, own, true);
  for (const code of [0x09, 0x0a, 0x7f, 0xad, 0x200b, 0x2028, 0x2060, 0xfeff, 0xe0041]) {
    const c = String.fromCodePoint(code);
    const addresses = [`${page}${c}user:${CANARY}@other.example/q`, `${page}?a${c}user:${CANARY}@other.example/q`];
    // The package counts a tab, a line feed, U+2028 and U+FEFF as white space after the at sign too.
    if (/\s/.test(c)) addresses.push(`${page}/user:${CANARY}@other.example/q${c}x`);
    for (const address of addresses) {
      assert.ok(!mpcMaskEnteredValue(address).includes(CANARY), "the package masks " + JSON.stringify(address));
      for (const accept of ["html", "json"] as const) for (const second of [false, true]) {
        const r = await send(address, accept, second);
        assert.equal(r.status, 403);
        if (r.text.includes(CANARY)) shown.push(accept + (second ? " markdown " : " ") + JSON.stringify(address));
      }
    }
    const dots = `https://turva.dev/user:${CANARY}@other.example/.${c}.`;
    for (const accept of ["html", "json"] as const) for (const second of [false, true]) {
      const r = await send(dots, accept, second);
      assert.ok(r.status === 403 || r.status === 200, `${r.status} ${JSON.stringify(dots)}`);
      if (r.text.includes(CANARY)) shown.push(accept + (second ? " markdown " : " ") + JSON.stringify(dots));
    }
    for (const address of [`user:${CANARY}${c}x@host.example/q`, `//user:${CANARY}${c}x@host.example/q`]) {
      const r = await send(address, "html", false);
      assert.equal(r.status, 400);
      assert.ok(r.text.includes('value="***@host.example/q"'), JSON.stringify(address));
    }
  }
  assert.deepEqual(shown, []);
});

test("pin 0.2.75: a space at the end of a typed address hides nothing and changes nothing in the form (control for the address itself)", async () => {
  const typed = `${PAGE}/user@name`;
  const [bare, spaced] = [await viaRoute(shapeHtml, shapeMd, { url: typed }, "html"), await viaRoute(shapeHtml, shapeMd, { url: typed + " " }, "html")];
  assert.equal(spaced.status, bare.status);
  for (const r of [bare, spaced]) assert.ok(r.text.includes("/user@name"));
});

test("pin 0.2.73: a finding about the Markdown response has its value on the Markdown side, and no text of the answer goes on after a semicolon", () => {
  const at = (accept: string, body: string, contentType: string) => ({ meta: { kind: "url" as const, url: PAGE, requestedUrl: PAGE, status: 200, contentType, accept, redirects: 0, bytes: body.length, baseUrl: PAGE }, body, base: PAGE });
  const report = mpcRun(at("text/html", shapeHtml, "text/html; charset=utf-8"), at("text/markdown", "# Tools\n\nRead the guide.\n", "text/plain"), { strict: false, mode: "url" });
  const finding = report.findings.find((f) => f.code === "DELIVERY_CONTENT_TYPE_PLAIN");
  assert.ok(finding, JSON.stringify(report.findings));
  assert.equal(finding.before, undefined);
  assert.equal(finding.after, "text/plain");
  for (const text of [...report.limitations, ...report.findings.map((f) => f.message)]) assert.doesNotMatch(text, /[a-z)]; [a-z]/);
});

test("pin 0.2.71: a scheme-less link target whose password holds an angle bracket is masked in both answers of the route", async () => {
  const PW = "pwcanaryA7x3k";
  const markdown = `# Tools\n\nRead the [guide](user:>${PW}@host.example/p).\n`;
  for (const accept of ["json", "html"] as const) {
    const r = await viaRoute(shapeHtml, markdown, { url: PAGE }, accept);
    assert.equal(r.status, 200, accept);
    assert.ok(r.text.includes("host.example"), accept + ": the target is shown");
    assert.ok(!r.text.includes(PW), accept + ": the password is not in the answer");
  }
});

test("pin 0.2.70: a typed address with user information and an invisible character in the host shows neither the query value nor the fragment in the HTML or JSON answer, in url and in markdown_url", async () => {
  const PW = "pwcanaryP7x3k", Q = "qcanaryQ7x3k", F = "fcanaryF7x3k";
  const typed = `user:${PW}@host${String.fromCharCode(0x200b)}.example/p?tok=${Q}#tok=${F}`;
  for (const field of ["url", "markdown_url"] as const) {
    const input: Record<string, string> = field === "url" ? { url: typed } : { url: PAGE, markdown_url: typed };
    for (const accept of ["html", "json"] as const) {
      const r = await viaRoute(shapeHtml, shapeMd, input, accept);
      assert.ok(r.text.length > 0, field + " " + accept + ": the route answered");
      for (const [name, canary] of [["password", PW], ["query value", Q], ["fragment", F]]) {
        assert.ok(!r.text.includes(canary), field + " " + accept + " (status " + r.status + "): the " + name + " is not in the answer: " + r.text.slice(0, 400));
      }
    }
  }
});

test("pin 0.2.67: a gap right after two slashes before user information is masked in both answers of the route", async () => {
  for (const gap of [0x2800, 0x345, 0x3000]) {
    const markdown = `# Tools\n\nRead the [guide](<//${String.fromCharCode(gap)}/user:${SECRET}@host.tld/x>).\n`;
    for (const accept of ["json", "html"] as const) {
      const r = await viaRoute(shapeHtml, markdown, { url: PAGE }, accept);
      assert.equal(r.status, 200, accept);
      assert.ok(!r.text.includes(SECRET), accept + ": the secret is not in the answer for U+" + gap.toString(16));
    }
  }
});

test("pin 0.2.66, kept on 0.2.67: a target of a slash, an invisible character and a slash before user information is shown as //*** in both answers of the route", async () => {
  const markdown = `# Tools\n\nRead the [guide](</${String.fromCharCode(0x200b)}/user:${SECRET}@host.tld/x>).\n`;
  for (const accept of ["json", "html"] as const) {
    const r = await viaRoute(shapeHtml, markdown, { url: PAGE }, accept);
    assert.equal(r.status, 200, accept);
    assert.ok(!r.text.includes(SECRET), accept + ": the secret is not in the answer");
    if (accept === "json") {
      const link = JSON.parse(r.text).findings.find((f: { code: string }) => f.code === "LINK_ADDED");
      assert.equal(link && link.after, "//***", "the link finding shows //***: " + JSON.stringify(link ?? JSON.parse(r.text)).slice(0, 600));
    }
  }
});

test("pin 0.2.66, kept on 0.2.67: a target with user information behind a leading U+2800, U+FFFC or noncharacter is masked in both answers of the route", async () => {
  for (const lead of [0x2800, 0xfffc, 0xfdd0, 0xffff]) {
    const markdown = `# Tools\n\nRead the [guide](<${String.fromCharCode(lead)}user:${SECRET}@host.tld/x>).\n`;
    for (const accept of ["json", "html"] as const) {
      const r = await viaRoute(shapeHtml, markdown, { url: PAGE }, accept);
      assert.equal(r.status, 200, accept);
      assert.ok(!r.text.includes(SECRET), accept + ": the secret is not in the answer for U+" + lead.toString(16));
      if (accept === "json") {
        const link = JSON.parse(r.text).findings.find((f: { code: string }) => f.code === "LINK_ADDED");
        assert.equal(link && link.after, "***", "the link finding shows ***: " + JSON.stringify(link ?? JSON.parse(r.text)).slice(0, 600));
      }
    }
  }
});

// From 0.2.65 to 0.2.77 a paragraph that left 528 span elements open (the hosted limit of 512 plus 16) was read without its inline
// tags and got one MARKDOWN_INLINE_HTML_UNSUPPORTED warning. Since 0.3.0 the elements are nested as in the page, so 511 of them in a
// paragraph reach the hosted limit of 512 levels and pass, and one more ends the run with the limit's own error.
test("pin 0.3.1: 511 open inline elements in a paragraph are compared, 512 are over the nesting limit, through the route", async () => {
  const htmlBody = `<main><h1>Tools</h1><p>Read the guide.</p></main>`;
  const summaryFor = async (n: number, status: number) => {
    const markdown = `# Tools\n\nRead the guide.${"<span>".repeat(n)}\n`;
    const r = await viaRoute(htmlBody, markdown, { url: PAGE }, "json");
    assert.equal(r.status, status, r.text.slice(0, 300));
    const report = JSON.parse(r.text);
    assert.deepEqual(report.findings, [], "no finding for " + n);
    return report.summary;
  };
  assert.equal((await summaryFor(511, 200)).result, "pass");
  const over = await summaryFor(512, 422);
  assert.equal(over.result, "error");
  assert.match(over.error, /nesting depth 513 exceeds the limit of 512 levels/);
});

// Regression guard for the link rule, not a pin of M9: the route resolves both sides against the fetched address, so a
// network-path reference against an absolute address on another host is LINK_TARGET_CHANGED (an error, result fail) on
// 0.2.62 as on 0.2.65. M9 itself, the case without any base URL, is tested in the package. The same host and path in
// both forms is no LINK_TARGET_CHANGED.
test("pin 0.2.65: a //host link against another host is LINK_TARGET_CHANGED, the same host stays LINK_UNVERIFIED, through the route", async () => {
  const htmlWith = (href: string) => `<main><h1>Tools</h1><p>Read <a href="${href}">the guide</a>.</p></main>`;
  const mdWith = (dest: string) => `# Tools\n\nRead [the guide](${dest}).\n`;
  const changed = await viaRoute(htmlWith("//evil.example/p"), mdWith("https://good.example/p"), { url: PAGE }, "json");
  assert.equal(changed.status, 200);
  const changedReport = JSON.parse(changed.text);
  const changedCodes = changedReport.findings.map((f: { code: string }) => f.code);
  assert.ok(changedCodes.includes("LINK_TARGET_CHANGED"), JSON.stringify(changedCodes));
  assert.equal(changedReport.summary.result, "fail", JSON.stringify(changedCodes));
  const same = await viaRoute(htmlWith("//good.example/p"), mdWith("https://good.example/p"), { url: PAGE }, "json");
  assert.equal(same.status, 200);
  const sameCodes = JSON.parse(same.text).findings.map((f: { code: string }) => f.code);
  assert.ok(!sameCodes.includes("LINK_TARGET_CHANGED"), JSON.stringify(sameCodes));
});

// 0.2.62: a stray end tag inside a comment of a raw HTML block of the Markdown no longer cuts the comment short. Up to
// 0.2.61 the comment never ended, the paragraph after it was left out of the Markdown side and the route answered
// BLOCK_MISSING with a failing result; 0.2.62 compares the block as the page does and only notes the parsed raw HTML.
test("pin 0.2.62: a stray end tag inside a comment of a raw HTML block does not hide the content after it, through the route", async () => {
  const htmlBody = `<main><h1>Tools</h1><p>Read the guide.</p><p>Second paragraph with words that matter.</p></main>`;
  const markdown = `# Tools\n\nRead the guide.\n\n<div>\n<!-- </body x -->\n<p>Second paragraph with words that matter.</p>\n</div>\n`;
  const r = await viaRoute(htmlBody, markdown, { url: PAGE }, "json");
  assert.equal(r.status, 200);
  const report = JSON.parse(r.text);
  const codes = report.findings.map((f: { code: string }) => f.code);
  assert.ok(!codes.includes("BLOCK_MISSING"), JSON.stringify(codes));
  assert.ok(!codes.includes("MARKDOWN_RAW_HTML_SKIPPED"), JSON.stringify(codes));
  assert.equal(report.summary.result, "pass", JSON.stringify(codes));
});

// markdown-parity-check 0.2.43 reads the text of a report like a link target, so an address with a backslash domain in a
// paragraph that only the Markdown holds is masked in the excerpt of the finding, where 0.2.42 showed it in full.
test("pin 0.2.43: an address with a backslash domain in running text is masked in both answers of the route", async () => {
  const text = `https://CORP${String.fromCharCode(92)}erik:${SECRET}@host.tld/x`;
  const markdown = `# Tools\n\nRead the guide.\n\nWrite to ${text} for access.\n`;
  for (const accept of ["json", "html"] as const) {
    const r = await viaRoute(shapeHtml, markdown, { url: PAGE }, accept);
    assert.equal(r.status, 200, accept);
    assert.ok(!r.text.includes(SECRET), accept + ": the secret is not in the answer");
    if (accept === "json") assert.ok(r.text.includes("https://***/"), "the masked form is shown");
  }
});

// 0.2.43 reads the role attribute as a list of tokens, so an element with role="navigation foo" is left out of the
// comparison as a navigation element is, where 0.2.42 compared it as content.
test("pin 0.2.43: an element with role=\"navigation foo\" is left out of the comparison", async () => {
  const html = `<main><h1>Tools</h1><p>Read the guide.</p><div role="navigation foo"><p>Menu words only here</p></div></main>`;
  const markdown = `# Tools\n\nRead the guide.\n`;
  const r = await viaRoute(html, markdown, { url: PAGE }, "json");
  assert.equal(r.status, 200);
  const report = JSON.parse(r.text);
  assert.ok(!r.text.includes("Menu words only here"), "the navigation text is not compared: " + r.text.slice(0, 400));
  assert.equal(report.summary.result, "pass");
});

// markdown-parity-check 0.2.42 shows a scheme-less link target with a colon and no slash before its last @, as a
// Windows domain user CORP\erik:secret@host.tld/x or an empty user name :secret@host.tld/x, as *** (n3 to n5 of the
// independent rerun of 0.2.41, 2026-11-22). 0.2.41 showed both in full in the link finding.
test("pin 0.2.42: a scheme-less target with a colon before its last @ is masked in both answers of the route", async () => {
  for (const target of [`CORP${String.fromCharCode(92)}erik:${SECRET}@host.tld/x`, `:${SECRET}@host.tld/x`, `erik@:${SECRET}@host.tld/x`]) {
    const markdown = `# Tools\n\nRead the [guide](<${target}>).\n`;
    for (const accept of ["json", "html"] as const) {
      const r = await viaRoute(shapeHtml, markdown, { url: PAGE }, accept);
      assert.equal(r.status, 200, accept);
      assert.ok(!r.text.includes(SECRET), accept + ": the secret is not in the answer for " + JSON.stringify(target));
      if (accept === "json") {
        const link = JSON.parse(r.text).findings.find((f: { code: string }) => f.code === "LINK_ADDED");
        assert.equal(link && link.after, "***", "the link finding shows ***: " + JSON.stringify(link ?? JSON.parse(r.text)).slice(0, 600));
      }
    }
  }
});

test("pin 0.2.40: text of the shape name:secret@host.tld/path is masked in the JSON answer of the route", async () => {
  const r = await viaRoute(shapeHtml, shapeMd, { url: PAGE }, "json");
  assert.equal(r.status, 200);
  assert.ok(!r.text.includes(SECRET), "the secret is not in the JSON answer");
  assert.ok(r.text.includes("user:***@host.tld/path"), "the masked shape is shown");
  const report = JSON.parse(r.text);
  assert.equal(report.summary.result, "fail", "the stubbed pages differ, so the answer is a real comparison");
});

test("pin 0.2.40: text of the shape name:secret@host.tld/path is masked in the HTML answer of the route", async () => {
  const r = await viaRoute(shapeHtml, shapeMd, { url: PAGE }, "html");
  assert.equal(r.status, 200);
  assert.ok(!r.text.includes(SECRET), "the secret is not in the HTML answer");
  assert.ok(r.text.includes("user:***@host.tld/path"), "the masked shape is shown");
});

test("pin 0.2.40: the shape in the HTML side is masked the same way", async () => {
  const r = await viaRoute(`<main><h1>Tools</h1><p>Write to user:${SECRET}@host.tld/path for access.</p></main>`, "# Tools\n\nRead the guide.\n", { url: PAGE }, "json");
  assert.equal(r.status, 200);
  assert.ok(!r.text.includes(SECRET));
  assert.ok(r.text.includes("user:***@host.tld/path"));
});

test("pin 0.2.40: an invalid selector that holds the shape answers 422 with the fixed sentence and without the secret", async () => {
  const selector = `a[href="user:${SECRET}@host.tld/p`;
  for (const accept of ["json", "html"] as const) {
    const r = await viaRoute(shapeHtml, "# Tools\n\nRead the guide.\n", { url: PAGE, selector }, accept);
    assert.equal(r.status, 422, accept);
    // The HTML form puts what the person typed back into the selector field, as it always has; that one input is left out
    // of the reading, and the rest of the page, the error text and the value shown apart included, must not hold the secret.
    const reply = accept === "html" ? r.text.replace(/<input[^>]*id="mpc-selector"[^>]*>/, "") : r.text;
    if (accept === "html") assert.notEqual(reply, r.text, "the selector input is found");
    assert.ok(!reply.includes(SECRET), accept + ": the secret is not in the answer");
    assert.ok(r.text.includes("The CSS selector is not valid."), accept + ": the fixed sentence");
    // Since v3.305.0 (Tek-1016 K20) the value shown apart is the package's maskEnteredValue(value, "selector"), the same
    // value the command line names. On 0.2.67 it reads this selector as an address and shows *** in place of the
    // a[href="user:***@host.tld/p of the earlier copy of the rule: more is hidden, never less.
    if (accept === "json") assert.equal(JSON.parse(r.text).summary.errorValue, mpcMaskEnteredValue(selector, "selector"), "the value shown apart is the package's masked one");
    if (accept === "json") assert.equal(JSON.parse(r.text).summary.errorValue, "***", "on 0.2.67 the whole selector is hidden");
  }
});

// markdown-parity-check 0.2.41 (hosted since v3.260.8) shows a link target with a special scheme and fewer than two
// slashes after the colon that holds an @, as in https:/user:secret@host.tld/x, as https://***/. Against a base of the
// same scheme the URL parser resolved it as a path of the page's own host, so the package 0.2.40 showed the secret in
// that path (P3-1 in the package changelog). Through this route 0.2.40 already kept the secret out of both answers
// (measured 2026-11-22 with 0.2.40 installed: the secret check passed and the shown-form check failed), so the test
// pins the form 0.2.41 shows.
test("pin 0.2.41: a link target whose user information the parser reads as a path is masked in both answers of the route", async () => {
  const markdown = `# Tools\n\nRead the [guide](https:/user:${SECRET}@host.tld/x).\n`;
  for (const accept of ["json", "html"] as const) {
    const r = await viaRoute(shapeHtml, markdown, { url: PAGE }, accept);
    assert.equal(r.status, 200, accept);
    assert.ok(!r.text.includes(SECRET), accept + ": the secret is not in the answer");
    assert.ok(r.text.includes("https://***/"), accept + ": the masked target is shown");
    if (accept === "json") {
      const link = JSON.parse(r.text).findings.find((f: { code: string }) => f.code === "LINK_ADDED");
      assert.equal(link && link.after, "https://***/", "the link finding shows the target with no host: " + JSON.stringify(link ?? JSON.parse(r.text)).slice(0, 600));
    }
  }
});
