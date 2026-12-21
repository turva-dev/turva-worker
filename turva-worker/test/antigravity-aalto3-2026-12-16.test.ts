import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parse as cssWhatParse } from "css-what";
import worker from "../src/worker.ts";
import { stripTypes } from "../test-support/strip-types.ts";
import { validatorEnv } from "../test-support/validator-env.ts";

// Regression tests for the fixes of wave 3 of the plan for the Antigravity skill runs of 2026-12-16 (Tek-1016, site 3.305.0).
// K14: the ACP session fits the schema of the version it declares, and the two request headers it names are echoed. K15: a JSON
// parse error on the A2A route is -32700. K16: PAYMENT-SIGNATURE beside X-PAYMENT. K17: the OpenAPI request body of the ACP
// create. K18: the total selector budget of the hosted parity check. K19: a long link target is masked before it is cut. K21:
// mirror of llms-txt-validator 0.10.15 (the slash gap, the masked location, the typed path). K24: the Agent endpoints of
// llms.txt are links. Characters outside printable ASCII are built with String.fromCharCode, so this file stays ASCII.

const limiter = { async limit() { return { success: true }; } };
const env = { ...validatorEnv(), PARITY_LIMITER: limiter };
const call = (path: string, init: RequestInit = {}): Promise<Response> => worker.fetch(new Request("https://turva.dev" + path, init), env as never, {} as never);
const cp = (n: number): string => String.fromCharCode(n);
const BS = cp(92);
const NL = String.fromCharCode(10);

// ---------------------------------------------------------------- K14

const acpCreate = (id: string, headers: Record<string, string> = {}) => call("/api/acp/checkout_sessions", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ items: [{ id }] }) });

test("K14: the session builds the 2026-01-16 selected option and the message has no resolution field, on create, get and cancel", async () => {
  for (const id of ["audit", "advisory", "implementation"]) {
    const created = await acpCreate(id);
    assert.equal(created.status, 201);
    const session = await created.json() as { id: string; selected_fulfillment_options: unknown; messages: Array<Record<string, unknown>> };
    const want = [{ type: "digital", digital: { option_id: "fulfillment_digital", item_ids: [id] } }];
    assert.deepEqual(session.selected_fulfillment_options, want, id + " create");
    for (const m of session.messages) assert.ok(!("resolution" in m), id + " create message " + JSON.stringify(m));
    const got = await (await call("/api/acp/checkout_sessions/" + session.id)).json() as typeof session;
    assert.deepEqual(got.selected_fulfillment_options, want, id + " get");
    for (const m of got.messages) assert.ok(!("resolution" in m), id + " get");
    const canceled = await (await call("/api/acp/checkout_sessions/" + session.id + "/cancel", { method: "POST" })).json() as typeof session;
    assert.deepEqual(canceled.selected_fulfillment_options, want, id + " cancel");
    for (const m of canceled.messages) assert.ok(!("resolution" in m), id + " cancel");
  }
  const complete = await call("/api/acp/checkout_sessions/acp_sess_audit_00000000-0000-4000-8000-000000000000/complete", { method: "POST" });
  assert.equal(complete.status, 422, "complete still answers intervention_required");
});

test("K14: Idempotency-Key and Request-Id are echoed when they are visible ASCII of at most 255 characters, and left out otherwise", async () => {
  const echo = async (headers: Record<string, string>) => {
    const r = await acpCreate("audit", headers);
    return [r.headers.get("idempotency-key"), r.headers.get("request-id")];
  };
  assert.deepEqual(await echo({}), [null, null]);
  assert.deepEqual(await echo({ "Idempotency-Key": "idem-1", "Request-Id": "req-1" }), ["idem-1", "req-1"]);
  assert.deepEqual(await echo({ "Idempotency-Key": "a".repeat(255) }), ["a".repeat(255), null]);
  assert.deepEqual(await echo({ "Idempotency-Key": "a".repeat(256), "Request-Id": "r" }), [null, "r"]);
  assert.deepEqual(await echo({ "Idempotency-Key": "idem 1", "Request-Id": "req" + cp(0xe9) }), [null, null]);
  assert.deepEqual(await echo({ "Request-Id": "~!" + cp(0x7e) }), [null, "~!~"]);
  // The same echo on the other session routes and on an error answer of the family.
  const get = await call("/api/acp/checkout_sessions/acp_sess_audit_00000000-0000-4000-8000-000000000000", { headers: { "Idempotency-Key": "g-1", "Request-Id": "g-2" } });
  assert.equal(get.status, 200);
  assert.equal(get.headers.get("idempotency-key"), "g-1");
  assert.equal(get.headers.get("request-id"), "g-2");
  const cancel = await call("/api/acp/checkout_sessions/acp_sess_audit_00000000-0000-4000-8000-000000000000/cancel", { method: "POST", headers: { "Idempotency-Key": "c-1" } });
  assert.equal(cancel.headers.get("idempotency-key"), "c-1");
  const complete = await call("/api/acp/checkout_sessions/acp_sess_audit_00000000-0000-4000-8000-000000000000/complete", { method: "POST", headers: { "Request-Id": "x-1" } });
  assert.equal(complete.status, 422);
  assert.equal(complete.headers.get("request-id"), "x-1");
  const bad = await call("/api/acp/checkout_sessions", { method: "POST", headers: { "content-type": "application/json", "Request-Id": "bad-1" }, body: "{" });
  assert.equal(bad.status, 400);
  assert.equal(bad.headers.get("request-id"), "bad-1");
  // The ACP index echoes nothing.
  const index = await call("/api/acp", { headers: { "Idempotency-Key": "i-1", "Request-Id": "i-2" } });
  assert.equal(index.headers.get("idempotency-key"), null);
  assert.equal(index.headers.get("request-id"), null);
});

test("K14: a browser can read the echoed headers, and the preflight of the checkout routes allows them", async () => {
  const created = await acpCreate("audit", { "Idempotency-Key": "k" });
  const expose = (created.headers.get("access-control-expose-headers") || "").toLowerCase();
  for (const name of ["api-version", "idempotency-key", "request-id"]) assert.ok(expose.includes(name), name + " in " + expose);
  for (const path of ["/api/acp/checkout_sessions", "/api/acp/checkout_sessions/acp_sess_audit_00000000-0000-4000-8000-000000000000", "/api/acp/checkout_sessions/acp_sess_audit_00000000-0000-4000-8000-000000000000/cancel"]) {
    const pre = await call(path, { method: "OPTIONS" });
    assert.equal(pre.status, 204, path);
    assert.equal(pre.headers.get("access-control-allow-headers"), "Content-Type, Accept, X-PAYMENT, PAYMENT-SIGNATURE, Idempotency-Key, Request-Id, API-Version", path);
  }
  // Every other preflight keeps the common value, the ACP index included.
  for (const path of ["/api/acp", "/x402", "/api/agent/audit", "/openapi.json"]) {
    const pre = await call(path, { method: "OPTIONS" });
    assert.equal(pre.headers.get("access-control-allow-headers"), "Content-Type, Accept, X-PAYMENT, PAYMENT-SIGNATURE", path);
  }
});

// ---------------------------------------------------------------- K15

test("K15: a body that is not JSON answers -32700 with HTTP 400 on message:send, an empty body included", async () => {
  for (const body of ["{", "", "not json", "{\"message\":"]) {
    const res = await call("/v1/message:send", { method: "POST", headers: { "content-type": "application/json" }, body });
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal((await res.json() as { error: { code: number } }).error.code, -32700, JSON.stringify(body));
  }
  // Valid JSON of the wrong shape stays -32602, and a body that cannot be read or is too large keeps its own code.
  const wrong = await call("/v1/message:send", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  assert.equal((await wrong.json() as { error: { code: number } }).error.code, -32602);
  const big = await call("/v1/message:send", { method: "POST", headers: { "content-type": "application/json" }, body: "x".repeat(20000) });
  assert.equal(big.status, 413);
});

test("K15: the ACP create answers a body that is not JSON as before", async () => {
  const res = await call("/api/acp/checkout_sessions", { method: "POST", headers: { "content-type": "application/json" }, body: "{" });
  assert.equal(res.status, 400);
  assert.equal((await res.json() as { code: string }).code, "invalid_body");
});

// ---------------------------------------------------------------- K16

test("K16: the x402 settlement note names both payment headers and the preflight allows both", async () => {
  const note = "No facilitator is configured. The x402 v2 payment header PAYMENT-SIGNATURE and the v1 header X-PAYMENT are not verified, and this resource answers 402 whatever the payment: sending funds or a signed payment authorization does not change that answer. Ask for a quote and settle against the written scope.";
  assert.ok(/^[\x00-\x7f]*$/.test(note));
  for (const path of ["/x402", "/api/agent/audit", "/.well-known/x402"]) {
    const res = await call(path);
    const text = await res.text();
    assert.ok(text.includes(note), path + " carries the note");
    assert.ok(!text.includes("X-PAYMENT is not verified"), path + " no longer names X-PAYMENT alone");
    const pre = await call(path, { method: "OPTIONS" });
    assert.match(pre.headers.get("access-control-allow-headers") || "", /(^|, )PAYMENT-SIGNATURE(,|$)/, path);
    assert.match(pre.headers.get("access-control-allow-headers") || "", /(^|, )X-PAYMENT(,|$)/, path);
  }
});

// ---------------------------------------------------------------- K17

test("K17: the OpenAPI document describes the body of the ACP create from the handler, and the payment operations are untouched", async () => {
  const spec = await (await call("/openapi.json")).json() as { paths: Record<string, Record<string, Record<string, unknown>>> };
  const op = spec.paths["/api/acp/checkout_sessions"].post as { requestBody?: { required?: boolean; content: Record<string, { schema: Record<string, unknown> }> }; "x-payment-info"?: unknown };
  assert.ok(op.requestBody, "requestBody");
  assert.equal(op.requestBody!.required, true);
  const schema = op.requestBody!.content["application/json"].schema as { type: string; required?: string[]; properties: { items: { type: string; maxItems: number; items: { type: string; properties: { id: { type: string; enum: string[] }; quantity: { type: string; enum: number[] } }; required?: string[] } } } };
  assert.equal(schema.type, "object");
  assert.ok(!schema.required || schema.required.length === 0, "an empty object is a valid body, so nothing is required");
  const items = schema.properties.items;
  assert.equal(items.type, "array");
  assert.equal(items.maxItems, 1);
  assert.deepEqual(items.items.properties.id.enum, ["audit", "advisory", "implementation"]);
  assert.equal(items.items.properties.id.type, "string");
  assert.deepEqual(items.items.properties.quantity.enum, [1]);
  assert.equal(op["x-payment-info"], undefined, "no payment information on the ACP create");
  // The three payable operations keep their x-payment-info.
  const paid = Object.values(spec.paths).flatMap((ops) => Object.values(ops)).filter((o) => o && o["x-payment-info"]);
  assert.equal(paid.length, 3);
});

// ---------------------------------------------------------------- K18

interface Guard { parityRefuseSelector(selector: string | undefined): { kind: string; status: number; message: string } | null; parityParsedShape(selector: string): { budget: number } | null }
function loadGuard(): Guard {
  let src = stripTypes(readFileSync(new URL("../src/worker.ts", import.meta.url), "utf8"));
  const imp = /^import \{[^}]*\} from "markdown-parity-check";(\r?)$/m;
  const cssImp = /^import \{[^}]*\} from "css-what";(\r?)$/m;
  const exp = /\nexport \{[^}]*\};?\s*$/;
  assert.ok(imp.test(src) && cssImp.test(src) && exp.test(src), "worker.ts has its two imports and its export list");
  src = src.replace(imp, "$1").replace(cssImp, "$1").replace(exp, NL);
  return new Function("cssWhatParse", '"use strict";' + NL + src + NL + "return { parityRefuseSelector, parityParsedShape };")(cssWhatParse);
}
const g = loadGuard();
const rep = (s: string, n: number): string => s.repeat(n);
const BUDGET_SENTENCE = "This selector's total cost is more than 24, the limit of this hosted version. Each comma-separated part and each branch of an :is(), :where(), :not() or :matches() argument counts 1, and each descendant combinator and each ~ in it adds 1. Use a smaller selector.";
// The report's three worst shapes, with the totals of the model in varmentaja-B/b_budget.mjs (W2).
const WORST: Array<[string, string, number]> = [
  ["n20", ":is(" + rep("z,", 129) + "z) * * * ~ * * * *", 138],
  ["n22a", rep("z * * * * * *,", 20) + "z * * * * * *", 147],
  ["n22c", ":is(" + rep("z * * * * * *,", 19) + "z * * * * * *)", 141],
];
// The 35 selectors of the tests and documents that the guard admitted before this change.
const ADMITTED = [
  "main", "article .content", "main h1 ~ p", "* ~ *", '[data-x~="a"]', "[a~=b][c~=d][e~=f][g~=h][i~=j][k~=l]", '[title="a ~ b ~ c ~ d ~ e ~ f ~ g"]', "[title=a~b~c~d~e~f~g]", "div" + rep(BS + "~x", 8),
  ":hash(a)", "a:hover", ":not(.zz)", ":is(main, article)", ":first-child", "main", "[data-x=has]",
  "main article p", "body main section div p a", "#content .post", "article", "main", "z" + rep(" *", 6), "a[lang=fi]", "main > article p", "main li + li", "main article p, main section p, main div p, main li p", "a b c, d e f, g h i, j k l",
  "* ~ *", "~ *", ".zz ~ *", ":not(~ *)", ":is(+ .zz)", ":not(+ * + * + .zz)", "* + " + rep("* + ", 60) + ".zz", ":scope + " + rep("* + ", 60) + "*",
];

test("K18: the total budget is 1 per branch plus 1 per descendant combinator and per ~, nested arguments added in", () => {
  const budget = (s: string) => g.parityParsedShape(s)!.budget;
  assert.equal(budget("main"), 1);
  assert.equal(budget("main article p"), 3);
  assert.equal(budget("main h1 ~ p"), 3);
  assert.equal(budget("main > article + p"), 1, "> and + are not counted");
  assert.equal(budget("a, b"), 2);
  assert.equal(budget(":is(main, article)"), 3);
  assert.equal(budget(":not(~ *)"), 3);
  assert.equal(budget(":is(z,z,z,z,z) * * * ~ * * *"), 12);
  assert.equal(budget("main article p, main section p, main div p, main li p"), 12);
  for (const [name, sel, want] of WORST) assert.equal(budget(sel), want, name);
});

test("K18: the three worst shapes of the report are refused with the fixed sentence, and nothing is fetched", async () => {
  for (const [name, sel] of WORST) {
    const refusal = g.parityRefuseSelector(sel);
    assert.ok(refusal, name);
    assert.equal(refusal!.kind, "selector_too_complex", name);
    assert.equal(refusal!.status, 422, name);
    assert.equal(refusal!.message, BUDGET_SENTENCE, name);
    const res = await call("/markdown-parity-check", { method: "POST", headers: { accept: "application/json", "content-type": "application/json", "cf-connecting-ip": "203.0.113.9" }, body: JSON.stringify({ url: "https://turva.dev/guides/llms-txt", selector: sel }) });
    assert.equal(res.status, 422, name);
    const report = JSON.parse(await res.text());
    assert.equal(report.summary.error, BUDGET_SENTENCE, name);
    assert.deepEqual(report.sources, { html: { kind: "url", bytes: 0 }, markdown: { kind: "url", bytes: 0 } }, name);
  }
});

test("K18: the 35 selectors the guard admitted before still pass it, the list of four root selectors first", () => {
  assert.equal(ADMITTED.length, 35);
  const four = "main article p, main section p, main div p, main li p";
  assert.equal(g.parityRefuseSelector(four), null);
  assert.equal(ADMITTED.includes(four), true);
  for (const sel of ADMITTED) assert.equal(g.parityRefuseSelector(sel), null, sel);
});

test("K18: 24 passes and 25 is refused, whatever the mix of parts and combinators", () => {
  const part = (extra: number) => "z" + rep(" *", extra);
  // Four parts of six give 24, and one more descendant in one of them gives 25.
  const at24 = [part(5), part(5), part(5), part(5)].join(",");
  const at25 = [part(5), part(5), part(5), part(6)].join(",");
  assert.equal(g.parityParsedShape(at24)!.budget, 24);
  assert.equal(g.parityParsedShape(at25)!.budget, 25);
  assert.equal(g.parityRefuseSelector(at24), null);
  assert.equal(g.parityRefuseSelector(at25)!.message, BUDGET_SENTENCE);
  // A list of twenty-five single compounds is refused too, and twenty-four are not.
  assert.equal(g.parityRefuseSelector(rep("z,", 23) + "z"), null);
  assert.equal(g.parityRefuseSelector(rep("z,", 24) + "z")!.message, BUDGET_SENTENCE);
});

test("K18: every older rule still answers first with its own sentence", () => {
  assert.match(g.parityRefuseSelector("a ~ b ~ c")!.message, /general-sibling combinator/);
  assert.match(g.parityRefuseSelector("main:has(h1)")!.message, /:has\(\)/);
  assert.match(g.parityRefuseSelector("a b c d e f g h")!.message, /descendant combinators in one comma-separated part/);
  assert.match(g.parityRefuseSelector("*:lang(x)")!.message, /:lang\(\)/);
});

test("K18: the Limits of the parity page name the total budget", async () => {
  const md = await (await call("/markdown-parity-check.md")).text();
  const line = md.split(NL).find((l) => l.startsWith("- A CSS selector of up to 300 characters."));
  assert.ok(line);
  assert.ok(line!.includes("more than 24"), line);
  assert.ok(line!.includes("over 6 descendant combinators per comma-separated part"), "the older limit stays named");
});

// ---------------------------------------------------------------- K19

test("K19: a link target longer than the cap is masked before it is cut, so a long user name is not echoed", async () => {
  const long = "https://user:SECRET_CANARY_" + "a".repeat(2035) + "@turva.dev/tools";
  assert.ok(long.length > 2048);
  const form = (fields: Record<string, string>) => call("/markdown-parity-check", { method: "POST", headers: { accept: "text/html", "content-type": "application/x-www-form-urlencoded", "cf-connecting-ip": "203.0.113.9" }, body: new URLSearchParams(fields).toString() });
  for (const field of ["url", "markdown_url"]) {
    const res = await form(field === "url" ? { url: long } : { url: "https://turva.dev/tools", markdown_url: long });
    const html = await res.text();
    assert.ok(!html.includes("SECRET_CANARY"), field + " echoed the secret");
  }
  const json = await call("/markdown-parity-check", { method: "POST", headers: { accept: "application/json", "content-type": "application/json", "cf-connecting-ip": "203.0.113.9" }, body: JSON.stringify({ url: long }) });
  assert.ok(!(await json.text()).includes("SECRET_CANARY"));
  // A long address with no user information keeps its typed text, cut to the cap.
  const plain = "https://turva.dev/" + "p".repeat(2100);
  const html = await (await form({ url: plain })).text();
  assert.ok(html.includes("https://turva.dev/" + "p".repeat(100)), "the typed text stays in the field");
});

// ---------------------------------------------------------------- K21 (mirror of llms-txt-validator 0.10.15)

interface Internals {
  maskLocation(href: string, base?: string, written?: string): string;
  shownTarget(raw: string, base?: string, written?: string): string;
  enteredPath(raw: unknown): string;
  validatorEcho(typed: string, shown: string): string;
}
function loadInternals(): Internals {
  let src = stripTypes(readFileSync(new URL("../src/worker.ts", import.meta.url), "utf8"));
  const imp = /^import \{[^}]*\} from "markdown-parity-check";(\r?)$/m;
  const cssImp = /^import \{[^}]*\} from "css-what";(\r?)$/m;
  const exp = /\nexport \{[^}]*\};?\s*$/;
  src = src.replace(imp, "$1").replace(cssImp, "$1").replace(exp, NL);
  return new Function('"use strict";' + NL + src + NL + "return { maskLocation, shownTarget, enteredPath, validatorEcho };")();
}
const w = loadInternals();
const CANARY = "SECRET_CANARY";

test("K21: a combining mark, an enclosing mark or a lone surrogate between the slashes does not hide user information", () => {
  for (const [name, c] of [["U+0300", cp(0x300)], ["U+0301", cp(0x301)], ["U+20DD", cp(0x20dd)], ["lone high surrogate", cp(0xd800)], ["lone low surrogate", cp(0xdc00)]]) {
    for (const target of ["/" + c + "/user:" + CANARY + "@host.example/x", BS + c + BS + "user:" + CANARY + "@host.example/x", "//" + c + "/user:" + CANARY + "@host.example/x"]) {
      assert.ok(!w.shownTarget(target).includes(CANARY), name + " shownTarget " + JSON.stringify(target));
      assert.ok(!w.maskLocation(target).includes(CANARY), name + " maskLocation " + JSON.stringify(target));
    }
  }
});

test("K21: maskLocation applies the slash gap to its own input, and an address with a plain path is unchanged", () => {
  assert.ok(!w.maskLocation("/" + cp(0x200b) + "/user:" + CANARY + "@host.example/x").includes(CANARY));
  assert.ok(!w.maskLocation("/" + cp(0x2800) + "/user:" + CANARY + "@host.example/x").includes(CANARY));
  assert.equal(w.maskLocation("https://example.com/docs/llms.txt"), "https://example.com/docs/llms.txt");
  assert.equal(w.shownTarget("https://example.com/llms.txt"), "https://example.com/llms.txt");
  // A mark inside a name is not a gap between slashes.
  assert.equal(w.shownTarget("https://example.com/a" + cp(0x301) + "b/llms.txt"), "https://example.com/a%CC%81b/llms.txt");
});

test("K21: the typed address is cleaned like an address, slash gaps included", () => {
  assert.equal(w.validatorEcho("example.com", "x/" + cp(0x200a) + "/y"), "x//y");
  assert.equal(w.validatorEcho("example.com", "plain.example"), "plain.example");
});

test("K21: enteredPath also tests the address as typed, without the https:// it adds", () => {
  assert.equal(w.enteredPath("turva.dev:/user:" + CANARY + "@other.example/x"), "/***");
  assert.equal(w.enteredPath("turva.dev:" + BS + "user:" + CANARY + "@other.example/x"), "/***");
  // The settled reading of a relative path stays: a path after the host is shown (agent-memory/project-do-not-fix.md, Tek-898, Tek-956).
  assert.equal(w.enteredPath("turva.dev/user:" + CANARY + "@other.example/x"), "/user:" + CANARY + "@other.example/x");
  assert.equal(w.enteredPath("https://turva.dev/user:" + CANARY + "@other.example/x"), "/user:" + CANARY + "@other.example/x");
  assert.equal(w.enteredPath("example.com/docs/llms.txt"), "/docs/llms.txt");
  assert.equal(w.enteredPath("example.com/team@example.com"), "/team@example.com");
  assert.equal(w.enteredPath("https://corp.example" + BS + "erik:" + CANARY + "@host.example"), "/***");
  assert.equal(w.enteredPath("example.com"), "");
  assert.equal(w.enteredPath("example.com/llms.txt"), "");
});

// K21, second round (D3 of the check of 2026-12-16): the same pairs as the package test, each the value 0.10.14 returned.
test("K21: enteredPath shows every ordinary typed path exactly as 0.10.14 showed it", () => {
  const a = cp(0xe4);
  const o = cp(0xf6);
  const aa = cp(0xe5);
  const cases: Array<[string, string]> = [
    ["turva.dev/k" + a + "ytt" + o + "/@erik", "/k%C3%A4ytt%C3%B6/@erik"],
    ["turva.dev/a b/@erik", "/a%20b/@erik"],
    ["turva.dev/docs/@name", "/docs/@name"],
    ["turva.dev/" + a + "/photo@2x.png", "/%C3%A4/photo@2x.png"],
    ["turva.dev/" + o + "/mail:me@x.fi", "/%C3%B6/mail:me@x.fi"],
    ["turva.dev/" + aa + "/@x", "/%C3%A5/@x"],
    ["turva.dev/%C3%A4/@x", "/%C3%A4/@x"],
    ["turva.dev/a%20b/@erik", "/a%20b/@erik"],
    ["turva.dev:443/" + a + "/@x", "/%C3%A4/@x"],
    ["turva.dev:80/docs/@x", "/docs/@x"],
    ["example.com:8080/x@y", "/x@y"],
    ["https://turva.dev:443/k" + a + "ytt" + o + "/@erik", "/k%C3%A4ytt%C3%B6/@erik"],
    ["turva.dev/img/photo:1@2x.png", "/img/photo:1@2x.png"],
    ["turva.dev/user:" + CANARY + "@other.example/x", "/user:" + CANARY + "@other.example/x"],
    ["turva.dev:/docs/@name", "/docs/@name"],
    ["turva.dev:/k" + a + "ytt" + o + "/@erik", "/k%C3%A4ytt%C3%B6/@erik"],
    ["user:pw@turva.dev/x", "/x"],
    ["Contact:jane@example.com/x", "/x"],
  ];
  for (const [typed, old] of cases) assert.equal(w.enteredPath(typed), old, JSON.stringify(typed));
});

test("K21: enteredPath hides a typed word, a colon and a slash that a reader takes for a scheme and an authority", () => {
  assert.equal(w.enteredPath("https:/user:" + CANARY + "@host.example/x"), "/***");
  assert.equal(w.enteredPath("my_app://user:pw?x@host.example/p"), "/***");
  assert.equal(w.enteredPath("turva.dev:/k" + cp(0xe4) + "/user:" + CANARY + "@other.example/x"), "/***");
  assert.equal(w.enteredPath("turva.dev:/" + cp(0x301) + "/user:" + CANARY + "@other.example/x"), "/***");
});

// ---------------------------------------------------------------- K24

const AGENT_ENDPOINTS: Array<[string, string]> = [
  ["Agent registration", "https://turva.dev/auth.md"],
  ["API catalog", "https://turva.dev/.well-known/api-catalog"],
  // 2026-12-21 (site 3.311.4, Codex round 7 G05): the label no longer carries a version, because the manifest is v1.0 and a number in the label goes stale again.
  ["ARD manifest", "https://turva.dev/.well-known/ard.json"],
  // 2026-12-16 (guide source check K1): the label no longer calls the AI Catalog path the ARD predecessor.
  ["AI catalog (AI Catalog path, also read by ARD)", "https://turva.dev/.well-known/ai-catalog.json"],
  ["OpenAPI", "https://turva.dev/openapi.json"],
  ["MCP Server Card", "https://turva.dev/.well-known/mcp/server-card.json"],
  ["MCP Endpoint", "https://mcp.turva.dev/mcp"],
  ["A2A Agent Card", "https://turva.dev/.well-known/agent-card.json"],
  ["Agent Skills index", "https://turva.dev/.well-known/agent-skills/index.json"],
  ["OAuth Authorization Server", "https://turva.dev/.well-known/oauth-authorization-server"],
  ["OAuth Protected Resource", "https://turva.dev/.well-known/oauth-protected-resource"],
  ["AP2", "https://turva.dev/.well-known/ap2"],
  ["ACP", "https://turva.dev/.well-known/acp"],
  ["x402 endpoint", "https://turva.dev/x402"],
  ["x402 manifest", "https://turva.dev/.well-known/x402"],
  ["MPP", "https://turva.dev/.well-known/mpp"],
  ["UCP", "https://turva.dev/.well-known/ucp"],
  ["Full content", "https://turva.dev/llms-full.txt"],
  ["Security contact", "https://turva.dev/.well-known/security.txt"],
  ["AI policy", "https://turva.dev/.well-known/ai.txt"],
];

test("K24: the 20 Agent endpoints of llms.txt are list items with a link, in the same order and with the same addresses", async () => {
  const text = (await (await call("/llms.txt")).text()).replace(/\r\n/g, NL);
  const start = text.indexOf(NL + "## Agent endpoints" + NL);
  assert.ok(start >= 0);
  const section = text.slice(start + 1).split(NL + "## ")[0].split(NL).slice(1).filter((l) => l !== "");
  assert.deepEqual(section, AGENT_ENDPOINTS.map(([name, url]) => "- [" + name + "](" + url + ")"));
  assert.ok(!/^- [^\[][^:]*: https?:\/\//m.test(section.join(NL)), "no bare Label: address line is left");
});
