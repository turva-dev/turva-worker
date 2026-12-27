#!/usr/bin/env node
// tools/verify.mts - turva.dev consistency + integrity checker for this repo.
// This is the deploy gate the site runs on itself before every ship.
// Source of truth: tools/facts.json. MIT, same license as the repo.
//   node tools/verify.mts          static, offline-safe; since Tek-475 this also verifies
//                                  the four signed surfaces offline, against worker.ts's OWN
//                                  bytes and its own embedded JWKS/signatures, before any
//                                  deploy
//   node tools/verify.mts --live   also GET a fixed list of the declared surfaces (the
//                                  discovery files and manifests named in the live block
//                                  below, plus the Hardenize and Internet.nl website report
//                                  links and isitagentready.com), verify the Ed25519
//                                  signatures of the four signed manifests against the
//                                  PUBLISHED JWKS of the already-deployed site, and speak MCP
//                                  to mcp.turva.dev to prove the signed server card matches
//                                  the running server. Every canonical page is fetched only
//                                  with --twins, and the Internet.nl email report URL is
//                                  compared as text and never fetched.
// existsSync added 2026-08-16: the og-cards.json check used it without an import, and it
// had never run, because the manifest was empty. The first card in the manifest brought the
// whole verify run down with a ReferenceError. A check that has never run is not green, it is unrun.
// A note on references: the Tek-N, round-N and similar numbers in the comments of this file point to the
// maintainer's private decision log and audit records, which are not published. They are kept as provenance,
// so a reader can see that a check came from a recorded decision, and nothing in the checks depends on them.
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createPublicKey, verify as edVerify } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import * as nodeModule from 'node:module';
import { dirname, join } from 'node:path';
import {
  scopeListsAgree, readmeMeasurementDates, homeRequiresMatches, requiredServiceName, markdownTwinProblem,
  htmlTwinProblem, jwkToEd25519Key, isRealIsoDate, headersFileProblems, servicePrerequisiteProblems, advisoryExitProblems, machineSurfaceProblems,
  optionalRowProblems, dnsSourceLine, signedBytesProblem, pricedSurfaceProblems, rateAge, RATE_NOTE_DAYS, RATE_FAIL_DAYS,
} from './verify-helpers.mts';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

// THE WORKER SOURCE PATH AND TYPE STRIPPING (Tek-663, Tek-664; TypeScript migration phase W1).
// The path is the top-level `main` of turva-worker/wrangler.jsonc, the file wrangler bundles,
// so this gate reads exactly what a deploy ships and the move from src/worker.js to
// src/worker.ts is one line there. Text checks read the raw source; everything that EVALUATES
// it (the data: URL imports, the robots.txt new Function slice, the syntax check) reads the
// type-stripped copy. node:module stripTypeScriptTypes replaces types with spaces, so offsets,
// lines and CRLF stay put, and plain JavaScript comes back byte-identical (measured on
// worker.js 2026-10-20). `node --check x.ts` is no gate: on Node 24.20 it passed a broken .ts
// that has an import or export and failed a valid one that has neither (measured 2026-10-20).
// The author's private workspace repeats the same two steps in a script of its own; this public repo stands alone.
function jsoncToJson(t: string) {
  let out = '';
  for (let i = 0; i < t.length;) {
    const c = t[i];
    if (c === '"') {
      let j = i + 1;
      while (j < t.length && t[j] !== '"') j += t[j] === '\\' ? 2 : 1;
      if (j >= t.length) throw new Error('unterminated string');
      out += t.slice(i, j + 1); i = j + 1;
    } else if (c === '/' && t[i + 1] === '/') {
      while (i < t.length && t[i] !== '\n') i++;
    } else if (c === '/' && t[i + 1] === '*') {
      const e = t.indexOf('*/', i + 2);
      if (e < 0) throw new Error('unterminated comment');
      out += ' '; i = e + 2;
    } else { out += c; i++; }
  }
  // Trailing commas: comments are gone and strings are intact, so a comma followed only by
  // whitespace and a closing bracket is dropped outside strings by a second string-aware pass.
  let res = '';
  for (let i = 0; i < out.length;) {
    const c = out[i];
    if (c === '"') {
      let j = i + 1;
      while (j < out.length && out[j] !== '"') j += out[j] === '\\' ? 2 : 1;
      res += out.slice(i, j + 1); i = j + 1;
    } else if (c === ',' && /^\s*[}\]]/.test(out.slice(i + 1))) { i++; }
    else { res += c; i++; }
  }
  return res;
}
function workerMain() {
  const cfg = JSON.parse(jsoncToJson(readFileSync(join(ROOT, 'turva-worker/wrangler.jsonc'), 'utf8')));
  const main = cfg && cfg.main;
  if (typeof main !== 'string' || !/^[A-Za-z0-9_./-]+\.(js|mjs|ts|mts)$/.test(main) || main.split('/').includes('..') || main.startsWith('/')) {
    throw new Error('turva-worker/wrangler.jsonc: top-level main is missing or not a relative .js/.mjs/.ts/.mts path: ' + JSON.stringify(main));
  }
  return 'turva-worker/' + main.replace(/^\.\//, '');
}
function stripTypes(text: string) {
  const strip = nodeModule.stripTypeScriptTypes;
  if (typeof strip !== 'function') throw new Error('node:module stripTypeScriptTypes is missing (Node ' + process.versions.node + '); Node 22.13 or later is needed');
  // The API is experimental and warns once per process; the warning is filtered here only.
  const emit = process.emitWarning;
  process.emitWarning = function (w: string | Error, ...rest: unknown[]) {
    const type = typeof rest[0] === 'string' ? rest[0] : rest[0] && (rest[0] as NodeJS.EmitWarningOptions).type;
    if ((type === 'ExperimentalWarning' || (w && (w as Error).name === 'ExperimentalWarning')) && /stripTypeScriptTypes/.test(String(w && (w as Error).message || w))) return;
    return emit.call(process, w, ...(rest as [NodeJS.EmitWarningOptions?]));
  };
  try { return strip(text, { mode: 'strip' }); } finally { process.emitWarning = emit; }
}
type VerifyErrShape = { name?: string; code?: string | number; message?: string; cause?: { name?: string; code?: string | number; message?: string } | null };
// FETCH TIMEOUT, added 2026-08-16 (round 12, follow-up work item 1 from the round-12 wrap-up).
// Every one of the 19 network calls in this file ran without a timeout. Node's fetch has no
// default one, so a single unanswered request hung the whole gate with no error and no exit
// code, and a hung gate reads exactly like a slow one. Wrapping fetch once here fixes all
// call sites at the same time, and it cannot be forgotten at a new call site the way a
// per-call option can. An explicit init.signal still wins, so a caller that wants its own
// abort behaviour keeps it. Override with VERIFY_FETCH_TIMEOUT_MS when a slow network is the
// expected condition rather than the fault being measured.
const FETCH_TIMEOUT_MS = Number(process.env.VERIFY_FETCH_TIMEOUT_MS || 20000);
const nativeFetch = globalThis.fetch;
const timedFetch = (input: string | URL | Request, init: any = {}) => (
  init && init.signal
    ? nativeFetch(input, init)
    : nativeFetch(input, { ...init, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
);
type VerifyFactsCat = { id: string; label: string; score: string; prose?: string[]; checks?: unknown; countsInScore?: boolean; historicalProse?: string[] };
// THE SITE'S OWN RATE LIMIT, added 2026-09-23 (Tek-455). Both Workers allow about 100 requests
// per 60 s per client IP, counted approximately in each Cloudflare location, and answer above
// that with 429 and Retry-After: 60. A --live run makes
// about 100 requests to turva.dev within five seconds, so a second run in the same minute, or
// any other request from the same address, turned the run's last checks red against the
// site's own limiter: seven FAILs in the ship of 2026-09-23, none of them about the site.
// A 429 from one of these hosts with a Retry-After of at most RATE_WAIT_MAX_S is waited out
// and asked once more. A second 429 stays the answer, so a limiter that keeps refusing still
// fails its check. A call with its own abort signal is not retried, because the wait could
// outlast that signal. Every wait is printed: a run that changes its own timing silently
// hides the change.
const RATE_WAIT_MAX_S = 65;
// mta-sts.turva.dev joined the set in round 19 (2026-09-23): the
// live MTA-STS check fetches it too, and it answers from the same site-wide limiter.
const OWN_HOSTS = new Set(['turva.dev', 'mcp.turva.dev', 'mta-sts.turva.dev']);
// F06 (Tek-496 audit round): the exact set of paths that must carry a valid signature.
// A path missing from SIGNATURES_JSON, an extra path, or a query-string alias of a
// signed path must all fail here, not just a changed count (a gate has to measure what it claims to measure).
const REQUIRED_SIGNED_PATHS = new Set(['/llms.txt', '/.well-known/agent.json', '/.well-known/ai-plugin.json', '/.well-known/mcp/server-card.json']);
let rateWaits = 0;
// ONE RUN, ONE ANSWER PER REQUEST (2026-12-04, audit finding on the 60 s rate-limit pause).
// A live run asked turva.dev for the same URL several times (the home page, /nav.js and the
// A2A POST /v1/message:send each more than five times), made about 98 requests in five
// seconds against a limiter of 100 per 60 s and so waited out a 429 in nearly every ship.
// The wrapper below keeps the first answer for an identical request (same method, URL,
// redirect mode, headers and body) on turva.dev itself and hands every later caller a fresh
// Response built from the kept bytes, so each check still reads and asserts the same bytes
// and only the request count drops. The body is read into memory at once, because a body left
// unread keeps the 20 s abort signal of timedFetch attached and a check that read it after a
// 60 s rate-limit wait got a TimeoutError (the first live run of this wrapper, 2026-12-04).
// A 429 or a 5xx is never kept, a call with its own abort signal is never cached, and the
// MCP host and the DNS-over-HTTPS resolver are never cached, because a session or a
// resolver answer is not the same thing twice. The run prints sent and reused counts.
const CACHED_HOSTS = new Set(['turva.dev']);
const answerCache = new Map<string, () => Response>();
let ownRequestsSent = 0;
let ownRequestsReused = 0;
const sentByHost = new Map<string, number>();
const askedByRequest = new Map<string, number>();
const noteAsked = (input: string | URL | Request, init: any, sent: boolean) => {
  try {
    const u = new URL(typeof input === 'object' && input && (input as Request).url ? (input as Request).url : String(input));
    if (!OWN_HOSTS.has(u.host)) return;
    const what = `${String((init && init.method) || 'GET').toUpperCase()} ${u.host}${u.pathname}`;
    askedByRequest.set(what, (askedByRequest.get(what) || 0) + 1);
    if (sent) sentByHost.set(u.host, (sentByHost.get(u.host) || 0) + 1);
  } catch { /* not a URL, not counted */ }
};
const cacheKeyOf = (input: string | URL | Request, init: any): string | null => {
  if (init && init.signal) return null;
  // K20 (R23): a call that sets cache: 'no-store' asks for a fresh answer, so it neither reads nor fills the answer cache.
  // The MCP card version re-read uses it, because a re-read that is served the same cached bytes can never see a deploy land.
  if (init && init.cache === 'no-store') return null;
  let url: URL;
  try { url = new URL(typeof input === 'object' && input && (input as Request).url ? (input as Request).url : String(input)); } catch { return null; }
  if (!CACHED_HOSTS.has(url.host)) return null;
  const method = String((init && init.method) || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'POST') return null;
  const body = init && init.body;
  if (body != null && typeof body !== 'string') return null;
  // Headers can arrive as a plain object, a Headers instance or an array of pairs. Object.entries read a Headers
  // instance as empty, so two calls that differed only in a header shared one cached answer (workspace audit E4, 2026-12-04).
  const rawHdrs: any = (init && init.headers) || {};
  const hdrPairs: Array<[unknown, unknown]> = typeof rawHdrs.entries === 'function' && !Array.isArray(rawHdrs)
    ? [...rawHdrs.entries()]
    : Array.isArray(rawHdrs) ? rawHdrs.map((p: any) => [p[0], p[1]] as [unknown, unknown]) : Object.entries(rawHdrs);
  const hdrs = hdrPairs.map(([k, v]) => [String(k).toLowerCase(), String(v)]).sort();
  return JSON.stringify([method, url.href, (init && init.redirect) || 'follow', hdrs, body || '']);
};
const fetch = async (input: string | URL | Request, init: any = {}) => {
  const key = cacheKeyOf(input, init);
  const kept = key === null ? undefined : answerCache.get(key);
  if (kept) { ownRequestsReused++; noteAsked(input, init, false); return kept(); }
  noteAsked(input, init, true);
  const r = await rateAwareFetch(input, init);
  if (key !== null) {
    ownRequestsSent++;
    if (r.status === 429 || r.status >= 500) return r;
    const bytes = await r.arrayBuffer();
    const bodyless = [101, 204, 205, 304].includes(r.status);
    const build = () => new Response(bodyless ? null : bytes.slice(0), { status: r.status, statusText: r.statusText, headers: r.headers });
    answerCache.set(key, build);
    return build();
  } else {
    let own = false;
    try { own = OWN_HOSTS.has(new URL(typeof input === 'object' && input && (input as Request).url ? (input as Request).url : String(input)).host); } catch { /* not a URL */ }
    if (own) ownRequestsSent++;
  }
  return r;
};
// A SLIDING WINDOW UNDER THE LIMITER (2026-12-04). Caching identical requests saved only 16 of about 130 (measured
// on two live runs), because the rest are distinct requests that each assert something of their own: the run still sent
// 118 to turva.dev inside one minute and the 101st met the limiter. So the wrapper also keeps a window: it never lets more than
// REQUEST_WINDOW_MAX requests per host group leave in any REQUEST_WINDOW_MS, and sleeps only as long as the oldest
// request of the window still needs. The site and mta-sts.turva.dev are one Worker and share a window, the MCP host has
// its own. The 429 handling below stays as the fallback for a limiter that is already used up by someone else.
const REQUEST_WINDOW_MS = 60000;
const REQUEST_WINDOW_MAX = 85;
const sentWindows = new Map<string, number[]>();
let throttledMs = 0;
const throttleOwnHost = async (input: string | URL | Request) => {
  let u: URL;
  try { u = new URL(typeof input === 'object' && input && (input as Request).url ? (input as Request).url : String(input)); } catch { return; }
  if (!OWN_HOSTS.has(u.host)) return;
  const group = u.host === 'mcp.turva.dev' ? 'mcp' : 'site';
  const win = sentWindows.get(group) || [];
  sentWindows.set(group, win);
  for (;;) {
    const now = Date.now();
    while (win.length && now - win[0] >= REQUEST_WINDOW_MS) win.shift();
    if (win.length < REQUEST_WINDOW_MAX) { win.push(now); return; }
    const wait = REQUEST_WINDOW_MS - (now - win[0]) + 50;
    if (throttledMs === 0) console.log(`  note  ${REQUEST_WINDOW_MAX} requests to the ${group === 'mcp' ? 'MCP host' : 'site'} went out inside ${REQUEST_WINDOW_MS / 1000} s; pausing until the oldest is a minute old so the site's own limiter is not met`);
    throttledMs += wait;
    await new Promise((res) => setTimeout(res, wait));
  }
};
const rateAwareFetch = async (input: string | URL | Request, init: any = {}) => {
  await throttleOwnHost(input);
  const r = await timedFetch(input, init);
  if (r.status !== 429 || (init && init.signal)) return r;
  let url;
  try { url = new URL(typeof input === 'object' && input && (input as Request).url ? (input as Request).url : String(input)); } catch { return r; }
  const wait = Number(r.headers.get('retry-after'));
  const body = init && init.body;
  if (!OWN_HOSTS.has(url.host) || !(wait > 0 && wait <= RATE_WAIT_MAX_S)
    || (body != null && typeof body !== 'string')) return r;
  rateWaits++;
  console.log(`  note  ${url.host}${url.pathname} answered 429 from the site's own limit; waiting ${wait} s and asking once more`);
  await new Promise((res) => setTimeout(res, wait * 1000));
  return timedFetch(input, init);
};
const LIVE = process.argv.includes('--live');
const facts = JSON.parse(readFileSync(join(ROOT, 'tools/facts.json'), 'utf8'));

const FILES = {
  worker:   workerMain(),
  readme:   'README.md',
};
const src: Record<string, any> = {};
for (const [k, rel] of Object.entries(FILES)) {
  const p = join(ROOT, rel);
  src[k] = { rel, buf: readFileSync(p), text: readFileSync(p, 'utf8') };
}
// What evaluates the Worker reads this copy; text checks keep reading src.worker.text. If the
// strip throws (non-erasable syntax such as an enum, or a syntax error) the whole gate stops here
// with the reason, because no evaluating check below could run on it.
const workerJs = stripTypes(src.worker.text);

// B2-20 (round 12, batch E16). Two published files in this repo were read by no gate at
// all, so their numbers, dates and spellings could drift silently, and one of them had
// already started to. They are NOT added to FILES, because every check that loops over
// FILES asks for the scanner score and the level, and SECURITY.md states neither. They get
// their own object and their own checks below: what a file claims decides what is asked of
// it, not which list it happens to sit in.
const DOCS = {
  security:  'SECURITY.md',
  readiness: 'docs/agent-readiness.md',
};
const doc: Record<string, any> = {};
for (const [k, rel] of Object.entries(DOCS)) {
  const p = join(ROOT, rel);
  doc[k] = { rel, buf: readFileSync(p), text: readFileSync(p, 'utf8') };
}
type VerifyFactsService = { id: string; name: string; priceKey: string | null }; type VerifyBundled = { id: string; name: string; price: number; requires: string; scope: string };
type VerifyQuoted = { id: string; name: string; price: unknown; requires: string; url: string; scope: string };
let fails = 0, passes = 0, unmeasured = 0;
const ok  = (m: string) => { passes++; console.log('  pass  ' + m); };
const bad = (m: string) => { fails++;  console.log('  FAIL  ' + m); };
// A check that could not be TAKEN is not a check that FAILED, and reporting it as a failure is
// what teaches a reader to skip the report (Tek-118, Tek-261). Added 2026-08-29 after the live
// step was red in three shipped runs and in a dry run with no deploy: the cause was a DNS
// timeout on the operator's own machine, not the domain. The route into this is deliberately
// narrow, see TRANSIENT below: a missing record, a wrong policy or a non-200 stays a FAIL,
// because a gate that can call its own blindness a pass is worse than no gate (finding of
// 2026-08-10).
const unmet = (m: string) => { unmeasured++; console.log('  SKIP  ' + m); };
// Codes that mean "this machine could not ask", never "the answer was wrong". ENOTFOUND and
// ENODATA are absent on purpose: they are answers, and a missing MTA-STS record is a finding.
// A DoH resolver's HTTP 5xx or 429 is in the set (EDOHHTTP): the resolver failed or throttled us,
// which says nothing about the domain, so the read moves to the next resolver and ends as SKIP when
// every resolver fails, as EDOHRCODE does. A DoH HTTP 4xx other than 429 is absent on purpose
// (EDOHSTATUS): it means our own query was malformed or refused, and a gate that books a broken
// query as a pass would be blind.
const TRANSIENT = new Set<unknown>(['ETIMEOUT', 'ETIMEDOUT', 'ESERVFAIL', 'EAI_AGAIN', 'ECONNRESET',
  'ENETUNREACH', 'EHOSTUNREACH', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'EDOHRCODE', 'EDOHHTTP',
  // EACCES and EPERM: the operator's own machine refused to open the socket. Added 2026-09-19
  // after a local firewall began refusing DNS-over-HTTPS and the MTA-STS check read that as
  // "fetch failed" against the domain. ECONNREFUSED stays out: a server can refuse, and that is
  // an answer.
  'EACCES', 'EPERM']);
// This file's own timeouts (the fetch wrapper above and the 6 s DoH signal) reject with a
// DOMException whose name is TimeoutError and whose code is the NUMBER 23, not a string, so
// the set above never matched them and a timed-out read was booked as a FAIL against the domain.
// Found by an outside read-only review 2026-09-05;
// the name is the stable part of that exception, so it is what is matched.
const timeoutName = (e: unknown) => (e && ((e as VerifyErrShape).name === 'TimeoutError' || ((e as VerifyErrShape).cause || {}).name === 'TimeoutError'))
  ? 'ETIMEDOUT' : null;
// The reason to print for a failed call. fetch() hides its socket or TLS reason in e.cause, so
// the old code-or-message form printed a bare "fetch failed" (186 such lines in the live runs of 2026-10-01).
const errWhy = (e: unknown) => {
  if (!e) return 'unknown error';
  if ((e as VerifyErrShape).code) return String((e as VerifyErrShape).code);
  const c = (e as VerifyErrShape).cause;
  const inner = c && [c.code, c.message].filter(Boolean).join(': ');
  return inner ? (e as VerifyErrShape).message + ' (cause: ' + inner + ')' : String((e as VerifyErrShape).message);
};
// An error's own string code wins over its cause: ENODATA wrapped around a timed-out inner call
// is still an answer. Only an error without a code of its own is read through its cause.
const transientCode = (e: unknown) => {
  if (!e) return null;
  if (typeof (e as VerifyErrShape).code === 'string') return TRANSIENT.has((e as VerifyErrShape).code) ? (e as VerifyErrShape).code as string : null;
  const inner = ((e as VerifyErrShape).cause || {}).code;
  if (TRANSIENT.has(inner)) return inner as string;
  return timeoutName(e);
};
// The system resolver is not the only path to a public record, and on one machine here it is not
// a working one: every query that machine makes goes out over DNS-over-HTTPS, while node's
// dns.resolve* speaks plain UDP through c-ares to whatever server the adapter names, and those
// queries never reached the operator's resolver at all (NextDNS log, 2026-08-29: the MX and TXT
// reads from the failing runs are absent, the ones from Windows own resolver are there and were
// allowed). So when the system path times out, ask the same public record over DoH and say so in
// the output. The fallback reads the SAME name and type, and it is never silent: the check line
// names the resolver that answered, because a measurement that changes instrument without saying
// so is the defect this file exists to catch.
// 1.1.1.2 by IP, not by name: a resolver looked up through the resolver that is broken is not a
// fallback. Erik 2026-08-29 asked for this path directly, and it is now the FIRST reader for these
// two records, with the machine's own resolver as the second. On his machine the system path costs
// six seconds of timeouts before it gives up, and it answers nothing that this does not.
// In a Claude Code cloud session (CLAUDE_CODE_REMOTE=true) the sandbox proxy admits hosts by name only, and its
// allowlist refuses an IP literal (measured 2026-11-13, Tek-816). There the same Cloudflare resolver is read by its
// own name, security.cloudflare-dns.com, which the environment's allowlist carries. The host keeps the IP form.
const DOH = process.env.CLAUDE_CODE_REMOTE === 'true' ? 'https://security.cloudflare-dns.com/dns-query' : 'https://1.1.1.2/dns-query';
const dnsSources: Record<string, 'doh' | 'system'> = {}; // K20 (R25): which path answered each record, by label
const dohQuery = async (name: string, type: string) => {
  const r = await fetch(`${DOH}?name=${encodeURIComponent(name)}&type=${type}`,
    { headers: { accept: 'application/dns-json' }, signal: AbortSignal.timeout(6000) });
  if (!r.ok) {
    const e: Error & { code?: string } = new Error(`DoH ${type} ${name} -> ${r.status}`);
    e.code = r.status >= 500 || r.status === 429 ? 'EDOHHTTP' : 'EDOHSTATUS';
    throw e;
  }
  const j: any = await r.json();
  // NXDOMAIN and NODATA are ANSWERS. They keep their own error codes so the caller treats them
  // as findings, exactly as the system resolver's ENOTFOUND and ENODATA are treated.
  if (j.Status === 3) { const e: Error & { code?: string } = new Error(`DoH ${type} ${name} -> NXDOMAIN`); e.code = 'ENOTFOUND'; throw e; }
  // Every other non-zero rcode is the RESOLVER talking, not the zone: 2 SERVFAIL is the same
  // condition the system path reports as ESERVFAIL, and 5 REFUSED, 1 FORMERR or 4 NOTIMP say the
  // question was not answered at all. Before 2026-09-05 these fell through the empty Answer
  // below and were booked as ENODATA, a finding, with no fallback to the second resolver.
  if (j.Status === 2) { const e: Error & { code?: string } = new Error(`DoH ${type} ${name} -> SERVFAIL`); e.code = 'ESERVFAIL'; throw e; }
  if (j.Status !== 0) { const e: Error & { code?: string } = new Error(`DoH ${type} ${name} -> rcode ${j.Status}`); e.code = 'EDOHRCODE'; throw e; }
  const ans = (j.Answer || []).filter((a: { type: number }) => a.type === (type === 'MX' ? 15 : 16));
  if (!ans.length) { const e: Error & { code?: string } = new Error(`DoH ${type} ${name} -> no ${type} record`); e.code = 'ENODATA'; throw e; }
  return type === 'MX'
    ? ans.map((a: { data: unknown }) => { const [pref, ex] = String(a.data).trim().split(/\s+/); return { priority: Number(pref), exchange: ex }; })
    : ans.map((a: { data: unknown }) => [String(a.data).replace(/^"|"$/g, '').replace(/" "/g, '')]);
};

// One retry pair before a transient error is believed: a single timed-out UDP packet is not a
// measurement either. Three attempts total, 400 ms and 800 ms apart.
// Three attempts for a plain HTTPS read that timed out. No second instrument here: the policy has
// exactly one address, and reading it from somewhere else would not be reading it.
const retryTransient = async <T,>(fn: () => Promise<T>) => {
  let last;
  for (let i = 0; i < 3; i++) {
    try { return await fn(); } catch (e) {
      last = e;
      if (!transientCode(e)) throw e;
      if (i < 2) await new Promise((r) => setTimeout(r, 400 * (i + 1)));
    }
  }
  throw last;
};

// DoH first, the machine's own resolver second. The order is the whole point: on the machine that
// ships this, dns.resolve* speaks plain UDP to a server that never answers, so putting it first
// bought six seconds of nothing on every run. An ANSWER from either path is final, including
// NXDOMAIN and NODATA, which are findings and not reasons to ask someone else. Only a transient
// error moves the read to the second path, and the move is always printed.
const readRecord = async <T,>(label: string, doh: () => Promise<unknown>, system: () => Promise<T>) => {
  try { const viaDoh = await doh() as T; dnsSources[label] = 'doh'; return viaDoh; } catch (e) {
    if (!transientCode(e)) throw e;
    console.log(`  note  ${label}: DNS-over-HTTPS did not answer (${errWhy(e)}), falling back to this machine's own resolver`);
  }
  let last;
  for (let i = 0; i < 3; i++) {
    try { const viaSystem = await system(); dnsSources[label] = 'system'; return viaSystem; } catch (e) {
      last = e;
      if (!transientCode(e)) throw e;
      if (i < 2) await new Promise((r) => setTimeout(r, 400 * (i + 1)));
    }
  }
  throw last;
};
const check = (cond: unknown, m: string) => (cond ? ok(m) : bad(m));
const slashVariants = (s: string) => s.includes('/') ? [s, s.replace('/', ' / ')] : [s];
const containsAny = (t: string, arr: string[]) => arr.some((s) => t.includes(s));
type VerifyHomeEntry = { name?: string; price?: unknown; pricing?: unknown; soldSeparately?: unknown; requires?: unknown; scope?: unknown; url?: unknown };
console.log('turva.dev verify  (source of truth: tools/facts.json)\n');

console.log('Integrity');
for (const f of [...Object.values(src), ...Object.values(doc)]) {
  let nul = 0; for (let i=0;i<f.buf.length;i++) if (f.buf[i]===0) nul++;
  const crlf = (f.text.match(/\r\n/g)||[]).length;
  const lf = (f.text.match(/\n/g)||[]).length;
  const nlOk = crlf===0 ? !f.buf.includes(13) : crlf===lf;
  check(nul===0, `${f.rel}: 0 NUL`);
  // A CRLF source passed through an LF->CRLF conversion once produced \r\r\n,
  // which the plain newline check missed (found 2026-07-18). Guard it directly.
  check(!f.text.includes('\r\r'), `${f.rel}: no doubled CR`);
  check(nlOk, `${f.rel}: clean ${crlf===0?'LF':'CRLF'} newlines`);
}
try { execFileSync(process.execPath, ['--input-type=module', '--check'], { input: workerJs, stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 }); ok('worker.ts parses (types stripped, node --check)'); }
catch (e) { bad('worker.ts node --check: ' + String((e as Error & { stderr?: unknown }).stderr||(e as Error).message).slice(0,200)); }

console.log('\nSecret files stay out of the public repo');
// B2-12 (round 12, batch E16). Three lines in the repo root .gitignore are the only thing
// keeping the threat model and the vulnerability findings out of the public repository, and
// no gate read them. Deleting them produced no red anywhere, and the next `git add -A` would
// have published both files. This does not prove the files are untracked, which git owns; it
// proves the rule that keeps them untracked is still written down.
{
  const giText = readFileSync(join(ROOT, '.gitignore'), 'utf8');
  const giLines = giText.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  // Written out one by one rather than looped, so each excluded path is named in the check
  // itself. A loop over a list reads the same and hides which entry went missing.
  check(giLines.includes('THREAT_MODEL.md'), '.gitignore still excludes THREAT_MODEL.md');
  check(giLines.includes('VULN-FINDINGS*'), '.gitignore still excludes VULN-FINDINGS*');
  check(giLines.includes('tools/verify.proxy.mts'), '.gitignore still excludes tools/verify.proxy.mts');
}

console.log('\nShare card manifest (tools/og-cards.json)');
// B2-21 (round 12, batch E16, Erik's decision 2026-08-16). An og card's headline and subhead
// are JPEG pixels, so no text gate could read them: not this file, not the banned-claims scan,
// not the style pass. Three measured drifts (findings B2-22, B2-23 and B2-24) all happened the
// same way, the text surface was corrected and the card was not. The card generator now
// records what it laid into each card, so the words exist as text somewhere and can be gated.
//
// The manifest is itself a claim surface in a public repo, and an unwatched claim surface in
// this repo has drifted before (2026-07-25), so it is gated in the same change
// that creates it rather than later.
//
// TWO LIMITS, both decisions rather than oversights, and neither is pretended away.
// 1. The manifest states what was MEANT to be laid into the card, not what was laid. It is not
//    a substitute for reading the pixels; it is the source of truth the pixels are built from.
// 2. Coverage is complete and it is enforced: the reverse check below fails when an og.jpg or
//    og-*.jpg in public/ has no manifest entry, so a card cannot be added without its text.
//    The count is PRINTED below rather than asserted, because the entry-per-file check is the
//    floor and a number asserted here would be the hardcoded value this whole file exists to
//    remove.
{
  const cardsRaw = readFileSync(join(ROOT, 'tools/og-cards.json'), 'utf8');
  let cards = null;
  try { cards = JSON.parse(cardsRaw); } catch (e) { bad('tools/og-cards.json does not parse: ' + (e as Error).message); }
  const isObj = !!cards && typeof cards === 'object' && !Array.isArray(cards);
  check(isObj, 'og-cards.json is a JSON object keyed by file name');
  const names = isObj ? Object.keys(cards) : [];
  // Deterministic file: the manifest is kept with sorted keys, so a diff shows only real changes.
  check(names.slice().sort().join(',') === names.join(','), `og-cards.json keys are sorted (${names.length} cards recorded)`);
  const publicDir = join(ROOT, 'turva-worker/public');
  const missingFile = names.filter((n) => !existsSync(join(publicDir, n)));
  check(missingFile.length === 0,
    `every og-cards.json entry names a file in turva-worker/public${missingFile.length ? ' (missing: ' + missingFile.join(', ') + ')' : ''}`);
  const unreferenced = names.filter((n) => !src.worker.text.includes(`"/${n}"`));
  check(unreferenced.length === 0,
    `every og-cards.json entry is referenced by worker.ts${unreferenced.length ? ' (not referenced: ' + unreferenced.join(', ') + ')' : ''}`);
  const fields = ['kicker', 'white', 'green', 'subhead'];
  const incomplete = names.filter((n) => !fields.every((f) => typeof cards[n][f] === 'string' && cards[n][f].trim().length > 0));
  check(incomplete.length === 0,
    `every og-cards.json entry carries ${fields.join(', ')}${incomplete.length ? ' (incomplete: ' + incomplete.join(', ') + ')' : ''}`);
  // Prices written on a card are text in the manifest, so they can be compared. Every euro
  // amount (written as the symbol, as "N euros" or as a thousands figure like 4,300) must be a
  // price facts.json owns. The services card lists every one of them.
  {
    const priceVals = Object.entries<any>(facts.prices).filter(([k]) => k !== 'currency').map(([, v]) => Number(v));
    const bundledVals = (Array.isArray(facts.bundledImplementation) ? facts.bundledImplementation : []).map((x: { price: number }) => x.price);
    const allowedAmounts = new Set<number>([...priceVals, ...bundledVals]);
    const cardAmounts = (c: Record<string, string>) => {
      const text = Object.values(c).filter((v) => typeof v === 'string').join(' \n ');
      const toks = [...text.matchAll(/€\s?(\d{1,3}(?:,\d{3})*)|(\d{1,3}(?:,\d{3})*)\s?euros?\b|\b(\d,\d{3})\b/g)]
        .map((m) => Number((m[1] || m[2] || m[3]).replace(/,/g, '')));
      return [...new Set(toks)];
    };
    const priced = names.map((n) => [n, cardAmounts(cards[n])] as [string, number[]]).filter(([, a]) => a.length > 0);
    const wrongAmounts = priced.filter(([, a]) => a.some((n) => !allowedAmounts.has(n)));
    // 2026-11-22: two cards carry a price, the services card and the audit card; the floor was 3 while a blog post's card carried one, and that post is withdrawn.
    check(priced.length >= 2 && wrongAmounts.length === 0,
      `every price on an og card is a facts.json price (${priced.length} cards carry a price, at least 2 expected)`
      + (wrongAmounts.length ? ' :: wrong: ' + wrongAmounts.map(([n, a]) => n + ' ' + JSON.stringify(a)).join(', ') : ''));
    // The services card is the image META_BY_PATH gives /services, not a fixed file name: the file is
    // renamed when a social platform's cache of the old card must be broken (Tek-782 follow-up, 2026-11-08).
    const svcCard = (src.worker.text.match(/\n  "\/services": \{[^}]*?image: "\/(og-[a-z0-9-]+\.jpg)"/) || [])[1] || '';
    const svcAmounts = svcCard && names.includes(svcCard) ? cardAmounts(cards[svcCard]) : [];
    check(priceVals.length >= 3 && priceVals.every((v) => svcAmounts.includes(v)),
      `${svcCard || 'the /services card (not found in META_BY_PATH)'} lists all ${priceVals.length} facts.json prices (read ${JSON.stringify(svcAmounts)})`);
    // The reverse direction: a card file in public/ with no manifest entry is a card whose text
    // nothing can gate.
    const jpgInPublic = readdirSync(publicDir).filter((f) => /^og(-.*)?\.jpg$/.test(f));
    const noEntry = jpgInPublic.filter((f) => !names.includes(f));
    check(jpgInPublic.length >= 80 && noEntry.length === 0,
      `every og.jpg and og-*.jpg in turva-worker/public has a manifest entry (${jpgInPublic.length} files)`
      + (noEntry.length ? ' :: without an entry: ' + noEntry.join(', ') : ''));
  }
  console.log(`  note  og card text coverage: ${names.length} cards carry their text in the manifest (every og.jpg and og-*.jpg in public/ has an entry, checked above)`);
}

console.log('\nMeasured dates');
const ar = facts.agentReadiness.measuredAt, sec = facts.security.measuredAt;
const allowed = new Set([ar, sec]);
const wm = [...src.worker.text.matchAll(/Measured (\d{4}-\d{2}-\d{2})/g)].map(m=>m[1]);
check(wm.length>0 && wm.every(d=>allowed.has(d)), `worker.ts "Measured <date>" all current (saw ${[...new Set(wm)].join(', ')||'none'})`);
// Attribute each Measured date to its claim by exact adjacency: every
// agent-readiness claim ends "on isitagentready.com. Measured <date>" and the
// security claim is the sentence "asserted. I measured all three on <date>" with an
// optional ", Internet.nl again on <date>" tail. Added after two guide lines
// sat on the wrong date and a set check could not see it (both dates are
// individually allowed). A window-based version failed its own calibration by
// attributing a date to the nearest anchor on the wrong side, so the anchors
// are adjacent, with minimum counts so an empty match set cannot pass.
// Floors reflect prose living once in PAGE_MARKDOWN: the security phrase
// appears n=1 and agent-readiness n=3 (twin plus two guides). Since Tek-1018 the home twin writes
// its claim as a source line, "isitagentready.com · Measured <date>", so the separator is a period
// or a spaced middle dot and the floor stays at three. Since Tek-1038 that line stands under the
// My own site card and no longer in the hero.
const arNear = [...src.worker.text.matchAll(/isitagentready\.com(?:\.| \u00b7) Measured (\d{4}-\d{2}-\d{2})/g)].map(m=>m[1]);
check(arNear.length>=3 && arNear.every(d=>d===ar), `worker.ts agent-readiness "Measured" all == ${ar} (saw ${[...new Set(arNear)].join(', ')||'none'}, n=${arNear.length})`);
// Tek-725: the sentence may name a later Internet.nl run after the date of all three, and then that later date is
// facts.security.measuredAt; without it the date of all three is.
const secMatches = [...src.worker.text.matchAll(/asserted\. I measured all three on (\d{4}-\d{2}-\d{2})(?:, Internet\.nl again on (\d{4}-\d{2}-\d{2}))?/g)];
const secNear = secMatches.map(m=>m[2]||m[1]);
check(secNear.length>=1 && secNear.every(d=>d===sec), `worker.ts security "Measured" all == ${sec} (saw ${[...new Set(secNear)].join(', ')||'none'}, n=${secNear.length})`);
// T1-2 (round 24). Only the later date is bound to facts.json. The first date, the day all three were
// measured together, has no home in facts.json, so it is held to what can be tested: a real calendar
// day that is not after the date the sentence ends on.
check(secMatches.length>=1 && secMatches.every(m=>isRealIsoDate(m[1]) && m[1] <= (m[2]||m[1])), `worker.ts security sentence: the first measurement date is a real day not after the last one (saw ${secMatches.map(m=>m[1]+' -> '+(m[2]||m[1])).join('; ')||'none'})`);
// The home page's JSON says until when its prices hold. This script reads that object back as JSON, so the date is
// written out in it, and it has to be the date of the constant that the other price surfaces use.
const priceEnd = (src.worker.text.match(/^const PRICE_VALID_UNTIL = "(\d{4}-\d{2}-\d{2})";\r?$/m) || [])[1];
const homePriceEnd = (src.worker.text.match(/^const HOME_JSON = .*"pricesValidUntil": "([^"]*)" \}, null, 2\);\r?$/m) || [])[1];
check(!!priceEnd && homePriceEnd === priceEnd, `worker.ts HOME_JSON pricesValidUntil == PRICE_VALID_UNTIL ${priceEnd} (saw ${homePriceEnd || 'none'})`);
check(src.readme.text.includes(ar), `README.md carries ${ar}`);
// WL-25: on top of the includes() above, which passes on a date found anywhere in the README,
// each date is read from its own sentence, so the scanner claim cannot borrow the security
// date or the other way round. The includes() lines stay: a negative control in the author's private workspace reads them.
const rmDates = readmeMeasurementDates(src.readme.text);
check(rmDates.scannerDate === ar, `README.md scanner sentence carries ${ar} (saw ${JSON.stringify(rmDates.scannerDate)})`);
// B2-06 (round 12, batch E16). Only the agent-readiness date was anchored in README.md,
// although the same file carries the security measurement date in its own sentence
// ("Measured on `turva.dev` on <date>") and `sec` was already read above. That sentence does
// not match the "Measured <date>" pattern used for worker.ts either, because a word sits in
// between, so nothing was watching it. Both dates are anchored now.
check(src.readme.text.includes(sec), `README.md carries ${sec}`);
check(rmDates.securityDate !== null && rmDates.securityLine.includes(sec), `README.md security sentence carries ${sec} (saw ${JSON.stringify(rmDates.securityDate)})`);

console.log('\nScanner results');
const iar = facts.agentReadiness.isitagentready, lvl = iar.level;
// The category set is stated on six surfaces and facts.json is the only one of them
// that is a source of truth. Read defensively: if the array ever goes missing the
// checks below must name that and fail, not compare undefined against undefined and
// report a pass, which is how a repaired gate went green in round 7.
const CATS: VerifyFactsCat[] = Array.isArray(iar.categories) ? iar.categories : [];
// Tek-911 (2026-11-24). The scanner's own web page sends a default check list without a2aAgentCard and ap2 and marks
// Commerce optional: its checks are shown for information and do not affect the score. facts.json carries that as
// countsInScore on every category, and a category that does not count is written with commerceSuffix wherever it is
// listed with its score (home board, evidence twin, README table). catDisplay is that one spelling, built here from
// the data so the gate holds no copy of the wording; catSpellings is every spelling a surface may use for a category.
const COMMERCE_SUFFIX: string = typeof iar.commerceSuffix === 'string' ? iar.commerceSuffix : '';
const catDisplay = (c: VerifyFactsCat): string => (c.countsInScore === false ? String(c.label) + COMMERCE_SUFFIX : String(c.label));
const catSpellings = (c: VerifyFactsCat): string[] =>
  [...new Set([c.label, catDisplay(c), ...(Array.isArray(c.prose) ? c.prose : [])].map((x) => String(x).toLowerCase()))];
check(CATS.length > 0 && CATS.every((c) => typeof c.countsInScore === 'boolean'),
  'every category declares countsInScore as a boolean (Tek-911)');
check(CATS.filter((c) => c.countsInScore === true).length === 4 && CATS.filter((c) => c.countsInScore === false).map((c) => c.id).join(',') === 'commerce',
  `the scanner's page shape holds: four scored categories and commerce as the one that is not scored (scored ${CATS.filter((c) => c.countsInScore === true).map((c) => c.id).join(', ') || 'none'}; not scored ${CATS.filter((c) => c.countsInScore === false).map((c) => c.id).join(', ') || 'none'})`);
// Tek-938 (2026-11-30): the suffix reads " (optional)" as the scanner's own page labels the category; that the
// category does not count is carried by countsInScore, checked on the line above, not by the wording.
check(COMMERCE_SUFFIX.trim().length > 0 && /\boptional\b/i.test(COMMERCE_SUFFIX),
  `facts.json commerceSuffix marks the category optional (saw ${JSON.stringify(iar.commerceSuffix)})`);
{
  const disc = CATS.find((c) => c.id === 'api_auth_mcp_a2a_discovery');
  check(!!disc && !/a2a/i.test(disc.label) && disc.label.endsWith(' / MCP'),
    `the discovery group is labelled the way the scanner's page labels it, without A2A (saw ${JSON.stringify(disc && disc.label)})`);
  // The raw-output link of the evidence sentences carries the measurement date, so a date that moves without the
  // link (or the link without the date) fails here, and the file it names has to exist in public/evidence.
  const evLinks = [...src.worker.text.matchAll(/\/evidence\/isitagentready-turva-dev-(\d{4}-\d{2}-\d{2})\.(?:json|txt)/g)];
  check(evLinks.length >= 3 && evLinks.every((m) => m[1] === facts.agentReadiness.measuredAt),
    `worker.ts evidence links all carry the agent-readiness date ${facts.agentReadiness.measuredAt} (saw ${[...new Set(evLinks.map((m) => m[1]))].join(', ') || 'none'}, n=${evLinks.length})`);
  const evFiles = [...new Set(evLinks.map((m) => m[0]))];
  check(evFiles.length > 0 && evFiles.every((p) => existsSync(join(ROOT, 'turva-worker/public' + p))),
    `every evidence file the sentences link exists under public/evidence (${evFiles.join(', ') || 'none'})`);
  // Tek-934 (2026-11-30). The scanner's page sends 22 checks by default and shows five of them as optional rows
  // that it leaves out of the category score. A buyer who opens the page sees every row, so every row stays green:
  // the linked JSON must have every check of the default run passing (optional rows and commerce included) and
  // the not-run checks neutral, and each category's reading computed the page's way must equal its pageReading.
  const PS = (iar.pageShape && typeof iar.pageShape === 'object') ? iar.pageShape : {};
  const notRun: string[] = Array.isArray(PS.notRun) ? PS.notRun.map(String) : [];
  const optional: string[] = Array.isArray(PS.optional) ? PS.optional.map(String) : [];
  const evJson = evFiles.filter((p) => p.endsWith('.json'));
  check(notRun.length > 0 && optional.length > 0 && evJson.length > 0,
    `facts.json pageShape names the not-run and optional checks, and the sentences link an evidence JSON (notRun ${notRun.length}, optional ${optional.length}, json ${evJson.length})`);
  // The scan date of the evidence file. The linked file name already carries facts.agentReadiness.measuredAt (checked above), but a
  // file can be renamed or copied from an older scan without its content changing, so the date INSIDE the file (scannedAt) has to
  // agree with the date in the name and with the measurement date. scannedAt is UTC and the name is the maintainer's local date
  // (Europe/Helsinki; the 2026-11-25 file was scanned at 2026-11-24T22:20Z), so the UTC instant is converted to that zone first.
  // Named limit: this reads only the isitagentready evidence file. The Internet.nl and Hardenize results are not stored as files
  // in the repo, so their dates (facts.security.*) are compared with the prose, never read back from the services.
  const scanDateProblem = (scannedAt: unknown, nameDate: string | undefined, measured: string): string | null => {
    const t = typeof scannedAt === 'string' ? Date.parse(scannedAt) : NaN;
    if (!Number.isFinite(t)) return `scannedAt is missing or not a date (saw ${JSON.stringify(scannedAt)})`;
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Helsinki', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(t));
    if (!nameDate) return 'the file name carries no date';
    if (day !== nameDate) return `scannedAt is ${day} (Europe/Helsinki), the file name says ${nameDate}`;
    if (day !== measured) return `scannedAt is ${day}, facts.json agentReadiness.measuredAt says ${measured}`;
    return null;
  };
  // Negative controls: each branch must fail on a planted input, and a UTC evening that is already the next local day must pass.
  check(scanDateProblem('2026-12-07T10:00:00.000Z', '2026-12-08', '2026-12-08') !== null, 'evidence scan-date gate self-test: scannedAt a day before the measurement date is caught');
  check(scanDateProblem('2026-12-08T10:00:00.000Z', '2026-12-07', '2026-12-08') !== null, 'evidence scan-date gate self-test: a file name that disagrees with scannedAt is caught');
  check(scanDateProblem('2026-12-08T10:00:00.000Z', '2026-12-08', '2026-12-09') !== null, 'evidence scan-date gate self-test: a measurement date that disagrees with scannedAt is caught');
  check(scanDateProblem(undefined, '2026-12-08', '2026-12-08') !== null && scanDateProblem('not a date', '2026-12-08', '2026-12-08') !== null, 'evidence scan-date gate self-test: a missing or unreadable scannedAt is caught');
  check(scanDateProblem('2026-11-24T22:20:07.159Z', '2026-11-25', '2026-11-25') === null, 'evidence scan-date gate self-test: a late UTC evening that is already the next day in Helsinki passes');
  for (const p of evJson) {
    let ev: any = null;
    try { ev = JSON.parse(readFileSync(join(ROOT, 'turva-worker/public' + p), 'utf8')); } catch { ev = null; }
    const groups: Record<string, any> = ev && ev.checks && typeof ev.checks === 'object' ? ev.checks : {};
    const rows = Object.entries(groups).flatMap(([g, v]) =>
      Object.entries(v && typeof v === 'object' ? v : {}).map(([n, x]: [string, any]) => ({ g, n, s: x && x.status })));
    const ran = rows.filter((r) => !notRun.includes(r.n));
    const notGreen = ran.filter((r) => r.s !== 'pass').map((r) => `${r.n}=${r.s}`);
    const notRunBad = notRun.filter((n) => !rows.some((r) => r.n === n && r.s === 'neutral'));
    // K18 (R21, Erik 2026-12-12 P3): each of the optional rows facts.json names must be PRESENT and pass. Before this a recording
    // that lacked one of the five stayed green, because the gate read only the rows it was given.
    const optionalBad = optionalRowProblems(rows, optional);
    check(!!ev && ev.level === 5 && ran.length > 0 && notGreen.length === 0 && notRunBad.length === 0 && optionalBad.length === 0,
      `evidence ${p}: Level 5, every check of the page's default run passes with all ${optional.length} optional rows present and commerce, and the not-run checks are neutral (level ${ev && ev.level}, ran ${ran.length}, not pass: ${notGreen.join(', ') || 'none'}, optional rows not passing: ${optionalBad.join(', ') || 'none'}, not neutral: ${notRunBad.join(', ') || 'none'})`);
    const unmapped = Object.keys(groups).filter((g) => !CATS.some((c) => (c as any).evidenceKey === g));
    check(Object.keys(groups).length > 0 && unmapped.length === 0,
      `evidence ${p}: every check group maps to a facts.json category by evidenceKey (unmapped: ${unmapped.join(', ') || 'none'})`);
    const scanProblem = scanDateProblem(ev && ev.scannedAt, /(\d{4}-\d{2}-\d{2})\.json$/.exec(p)?.[1], facts.agentReadiness.measuredAt);
    check(scanProblem === null,
      `evidence ${p}: scannedAt, the date in the file name and facts.json agentReadiness.measuredAt are the same day${scanProblem ? ' :: ' + scanProblem : ''}`);
    for (const c of CATS) {
      const inCat = ran.filter((r) => r.g === (c as any).evidenceKey && !optional.includes(r.n));
      const reading = `${inCat.filter((r) => r.s === 'pass').length}/${inCat.length}`;
      check(inCat.length > 0 && typeof (c as any).pageReading === 'string' && reading === (c as any).pageReading,
        `evidence ${p}: ${c.label} reads ${reading} the page's way, facts.json pageReading ${JSON.stringify((c as any).pageReading)}`);
    }
  }
}
for (const k of Object.keys(src)) {
  check(containsAny(src[k].text, slashVariants(iar.score)), `${src[k].rel} shows ${iar.score}`);
  check(src[k].text.includes(lvl), `${src[k].rel} shows "${lvl}"`);
}
check(rmDates.scannerResult === `${iar.score}, ${lvl} Agent-Native`, `README.md scanner sentence states ${iar.score}, ${lvl} Agent-Native (saw ${JSON.stringify(rmDates.scannerResult)})`);

// B2-20 (round 12, batch E16). The two files read into `doc` above are checked here against
// facts.json, each on what it actually claims. agent-readiness.md states the scanner numbers
// and the measurement date; SECURITY.md states neither, and its one volatile value is the day
// the advisories were last cleared, which had no canonical home at all and was 14 days old.
// It has one now (facts.security.advisoriesCheckedAt), so the date can no longer drift
// silently in a published file.
console.log('\nPublished docs that state a fact (SECURITY.md, docs/agent-readiness.md)');
check(containsAny(doc.readiness.text, slashVariants(iar.score)), `${doc.readiness.rel} shows ${iar.score}`);
check(doc.readiness.text.includes(lvl), `${doc.readiness.rel} shows "${lvl}"`);
// The date is read from the sentence that carries the measurement ("Measured on `https://turva.dev` on <date>"),
// not from anywhere in the file: the "Checked <date>" sentence or a row date equal to `ar` must not hide a stale
// measurement line. The status paragraph's own dates (checked, last read directly) are not read here.
const arDocDates = [...doc.readiness.text.matchAll(/Measured on `https:\/\/turva\.dev` on (\d{4}-\d{2}-\d{2})/g)].map((m) => m[1]);
check(arDocDates.length === 1 && arDocDates[0] === ar, `${doc.readiness.rel} measurement sentence carries ${ar} (saw ${arDocDates.join(', ') || 'none'})`);
{
  const checkedAt = facts.security.advisoriesCheckedAt;
  check(typeof checkedAt === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(checkedAt),
    `facts.json records when the advisories were last checked (${checkedAt})`);
  check(doc.security.text.includes(`Checked ${checkedAt}`), `${doc.security.rel} carries Checked ${checkedAt}`);
}

// SECURITY.md states more moving numbers than its Checked date: the wrangler version, the esbuild version, the undici and
// sharp versions that wrangler's miniflare pins, and the size of the runtime tree. Only the date was read, so the wrangler
// sentence went stale twice. Each of them is read out of the text here and compared with package-lock.json, the file that
// decides what wrangler bundles. The narrative keeps the older undici and sharp versions in it, so for those two the LAST
// "`name` at exactly X" in the text is the current one: keep the newest statement last. The runtime tree is every lockfile
// package except the root entry and the ones marked dev.
const lockPackages: Record<string, any> = JSON.parse(readFileSync(join(ROOT, 'turva-worker/package-lock.json'), 'utf8')).packages;
const securityDocDrift = (text: string, packages: Record<string, any>): string[] => {
  const flat = text.replace(/\s+/g, ' ');
  const lockVersion = (name: string): string | undefined => packages['node_modules/' + name]?.version;
  const problems: string[] = [];
  const same = (what: string, stated: string | undefined, want: string | undefined) => {
    if (stated === undefined) problems.push(`${what}: SECURITY.md does not state it where this gate reads it`);
    else if (want === undefined) problems.push(`${what}: not found in package-lock.json`);
    else if (stated !== want) problems.push(`${what}: SECURITY.md says ${stated}, package-lock.json has ${want}`);
  };
  const lastOf = (re: RegExp) => { const all = [...flat.matchAll(re)]; return all.length ? all[all.length - 1][1] : undefined; };
  same('wrangler', /Wrangler (\d+\.\d+\.\d+) declares/.exec(flat)?.[1], lockVersion('wrangler'));
  same('esbuild declared by wrangler', /declares it at exactly `(\d+\.\d+\.\d+)`/.exec(flat)?.[1], packages['node_modules/wrangler']?.dependencies?.esbuild);
  same('esbuild resolved', /package-lock\.json` resolves `(\d+\.\d+\.\d+)`/.exec(flat)?.[1], lockVersion('esbuild'));
  same('undici', lastOf(/`undici` at exactly (\d+\.\d+\.\d+)/g), lockVersion('undici'));
  same('sharp', lastOf(/`sharp` at exactly (\d+\.\d+\.\d+)/g), lockVersion('sharp'));
  // Tek-1025 R5: the miniflare version the newest wrangler brings in was stated but not read. Only the present-tense
  // "brings in" sentence is current; the narrative's "brought in" sentences are history and are not read.
  // Tek-1027 S4: miniflare ships prerelease builds (-alpha, -beta), so the version is read with its semver prerelease
  // part; a bare X.Y.Z would cut "-beta" and refuse a correct SECURITY.md. The wrangler that brings it in and the ws
  // version the lockfile resolves are stated beside it and are read too.
  same('miniflare', lastOf(/brings in `miniflare` (\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?)/g), lockVersion('miniflare'));
  same('wrangler that brings in miniflare', lastOf(/wrangler (\d+\.\d+\.\d+) brings in `miniflare`/g), lockVersion('wrangler'));
  same('ws resolved', /the lockfile still resolves (\d+\.\d+\.\d+)/.exec(flat)?.[1], lockVersion('ws'));
  same('runtime package count', /resolves the runtime tree to (\d+) packages/.exec(flat)?.[1],
    String(Object.entries(packages).filter(([k, v]) => k !== '' && !v.dev).length));
  return problems;
};
{
  const drift = securityDocDrift(doc.security.text, lockPackages);
  check(drift.length === 0,
    `${doc.security.rel} wrangler, esbuild, undici, sharp, miniflare and ws versions and the runtime package count match package-lock.json`
    + (drift.length ? ' :: ' + drift.join(' | ') : ''));
  // Negative controls: each reading must fail on a changed copy, so a pattern that stopped matching cannot pass silently.
  const t = doc.security.text;
  const changed = (from: RegExp, to: (m: RegExpExecArray) => string): string => {
    const m = from.exec(t);
    return m ? t.slice(0, m.index) + to(m) + t.slice(m.index + m[0].length) : t;
  };
  const drifts = (text: string, word: string, packages: Record<string, any> = lockPackages) =>
    text !== t || packages !== lockPackages ? securityDocDrift(text, packages).some((x) => x.startsWith(word)) : false;
  check(drifts(changed(/Wrangler\s+\d+\.\d+\.\d+/, () => 'Wrangler 4.0.0'), 'wrangler'), 'SECURITY.md gate self-test: a wrong wrangler version is caught');
  check(drifts(changed(/declares\s+it\s+at\s+exactly\s+`\d+\.\d+\.\d+`/, () => 'declares it at exactly `0.0.1`'), 'esbuild declared'), 'SECURITY.md gate self-test: a wrong esbuild version declared by wrangler is caught');
  check(drifts(changed(/resolves\s+`\d+\.\d+\.\d+`/, () => 'resolves `0.0.1`'), 'esbuild resolved'), 'SECURITY.md gate self-test: a wrong resolved esbuild version is caught');
  // The undici and sharp controls rewrite the LAST statement, the one the gate reads, so a later version bump that
  // appends a new sentence cannot turn the control red against a correct SECURITY.md (audit 2026-12-03, S11).
  const changedLast = (from: RegExp, to: (m: RegExpExecArray) => string): string => {
    const all = [...t.matchAll(from)];
    const m = all[all.length - 1];
    return m ? t.slice(0, m.index) + to(m as RegExpExecArray) + t.slice(m.index! + m[0].length) : t;
  };
  check(drifts(changedLast(/`undici`\s+at\s+exactly\s+\d+\.\d+\.\d+/g, () => '`undici` at exactly 7.0.0'), 'undici'), 'SECURITY.md gate self-test: a wrong undici version is caught');
  check(drifts(changedLast(/`sharp`\s+at\s+exactly\s+\d+\.\d+\.\d+/g, () => '`sharp` at exactly 0.0.1'), 'sharp'), 'SECURITY.md gate self-test: a wrong sharp version is caught');
  // Tek-1028 T1: the controls rewrite the stated miniflare version WITH its prerelease part, as the gate reads it, so a
  // SECURITY.md that already states a prerelease is not left with the old suffix hanging after the new version.
  const mfStated = /brings\s+in\s+`miniflare`\s+\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?/g;
  check(drifts(changedLast(mfStated, () => 'brings in `miniflare` 0.0.1'), 'miniflare'), 'SECURITY.md gate self-test: a wrong miniflare version is caught');
  check(drifts(changedLast(/wrangler\s+\d+\.\d+\.\d+\s+brings\s+in/g, () => 'wrangler 4.0.0 brings in'), 'wrangler that brings in miniflare'), 'SECURITY.md gate self-test: a wrong version of the wrangler that brings in miniflare is caught');
  check(drifts(changed(/the\s+lockfile\s+still\s+resolves\s+\d+\.\d+\.\d+/, () => 'the lockfile still resolves 0.0.1'), 'ws resolved'), 'SECURITY.md gate self-test: a wrong resolved ws version is caught');
  {
    // A prerelease stated whole and equal to the lockfile passes; the same version stated without its prerelease part fails.
    const pre = '5.20261210.1-beta.2';
    const prePackages = { ...lockPackages, 'node_modules/miniflare': { ...lockPackages['node_modules/miniflare'], version: pre } };
    const stated = (v: string) => changedLast(mfStated, () => 'brings in `miniflare` ' + v);
    check([...stated('5.20261220.0-beta.1.2').matchAll(mfStated)].some((m) => m[0].endsWith('5.20261220.0-beta.1.2')), 'SECURITY.md gate self-test: the miniflare control reads a stated prerelease whole');
    check(!securityDocDrift(stated(pre), prePackages).some((x) => x.startsWith('miniflare')), 'SECURITY.md gate self-test: a prerelease miniflare version is read whole');
    check(securityDocDrift(stated('5.20261210.1'), prePackages).some((x) => x.startsWith('miniflare')), 'SECURITY.md gate self-test: a miniflare version without the lockfile prerelease part is caught');
  }
  check(drifts(changed(/runtime\s+tree\s+to\s+\d+\s+packages/, () => 'runtime tree to 1 packages'), 'runtime package count'), 'SECURITY.md gate self-test: a wrong runtime package count is caught');
  check(drifts(t, 'runtime package count', { ...lockPackages, 'node_modules/self-test-extra': { version: '1.0.0' } }), 'SECURITY.md gate self-test: a lockfile with one more runtime package is caught');
  check(!drifts(t, 'runtime package count', { ...lockPackages, 'node_modules/self-test-extra': { version: '1.0.0', dev: true } }), 'SECURITY.md gate self-test: a dev-only package does not change the runtime count');
}

// THIRD-PARTY-NOTICES.md states how many runtime packages the lockfile resolves and how they split by licence ("resolves N of them:
// N under the MIT license, N under BSD-2-Clause and N under ISC"). Nothing compared that sentence with package-lock.json, so a
// dependency update could change the tree and leave the notice stale. The runtime tree is counted the way SECURITY.md's count is:
// every lockfile package except the root entry and the ones marked dev. Named limit: the licence is the lockfile's own license field,
// so a package that the lockfile gives no license field is counted under "none" and fails the split, never guessed.
const noticesDrift = (text: string, packages: Record<string, any>): string[] => {
  const flat = text.replace(/\s+/g, ' ');
  const m = /resolves (\d+) of them: ([^.]+)\./.exec(flat);
  if (!m) return ['count: THIRD-PARTY-NOTICES.md does not state the runtime package count and licence split where this gate reads it'];
  const problems: string[] = [];
  const have: Record<string, number> = {};
  let total = 0;
  for (const [k, v] of Object.entries(packages)) {
    if (k === '' || v.dev) continue;
    total++;
    const lic = String(v.license ?? 'none');
    have[lic] = (have[lic] || 0) + 1;
  }
  if (Number(m[1]) !== total) problems.push(`count: THIRD-PARTY-NOTICES.md says ${m[1]}, package-lock.json has ${total}`);
  const stated: Record<string, number> = {};
  let statedSum = 0;
  for (const part of m[2].split(/, | and /)) {
    const x = /^(\d+) under (?:the )?(.+?)(?: license)?$/.exec(part.trim());
    if (!x) { problems.push(`split: cannot read "${part.trim()}"`); continue; }
    stated[x[2]] = (stated[x[2]] || 0) + Number(x[1]);
    statedSum += Number(x[1]);
  }
  if (statedSum !== Number(m[1])) problems.push(`split: the licence counts add up to ${statedSum}, the sentence says ${m[1]} packages`);
  for (const lic of new Set([...Object.keys(have), ...Object.keys(stated)])) {
    if ((have[lic] || 0) !== (stated[lic] || 0)) problems.push(`split: ${lic} is ${stated[lic] || 0} in THIRD-PARTY-NOTICES.md and ${have[lic] || 0} in package-lock.json`);
  }
  return problems;
};
{
  const noticesText = readFileSync(join(ROOT, 'THIRD-PARTY-NOTICES.md'), 'utf8');
  const nd = noticesDrift(noticesText, lockPackages);
  check(nd.length === 0,
    `THIRD-PARTY-NOTICES.md runtime package count and licence split match package-lock.json`
    + (nd.length ? ' :: ' + nd.join(' | ') : ''));
  // Negative controls, each on a changed copy or a changed lockfile, so a reading that stopped matching cannot pass silently.
  const nChanged = (from: RegExp, to: string): string => noticesText.replace(from, to);
  const ndHas = (text: string, word: string, packages: Record<string, any> = lockPackages) => noticesDrift(text, packages).some((x) => x.startsWith(word));
  check(ndHas(nChanged(/resolves\s+\d+\s+of\s+them/, 'resolves 1 of them'), 'count'), 'THIRD-PARTY-NOTICES.md gate self-test: a wrong package count is caught');
  check(ndHas(nChanged(/\d+\s+under\s+the\s+MIT\s+license/, '1 under the MIT license'), 'split'), 'THIRD-PARTY-NOTICES.md gate self-test: a wrong MIT count is caught');
  check(ndHas(nChanged(/\s+and\s+\d+\s+under\s+ISC/, ' and 1 under Apache-2.0'), 'split'), 'THIRD-PARTY-NOTICES.md gate self-test: a changed licence in the split is caught');
  check(ndHas(nChanged(/resolves\s+\d+\s+of\s+them:\s+[^.]+\./, 'resolves 69 of them.'), 'count'), 'THIRD-PARTY-NOTICES.md gate self-test: a missing sentence reading is caught');
  check(ndHas(noticesText, 'count', { ...lockPackages, 'node_modules/self-test-extra': { version: '1.0.0', license: 'MIT' } }), 'THIRD-PARTY-NOTICES.md gate self-test: a lockfile with one more runtime package is caught');
  check(!ndHas(noticesText, 'count', { ...lockPackages, 'node_modules/self-test-extra': { version: '1.0.0', license: 'MIT', dev: true } })
    && !ndHas(noticesText, 'split', { ...lockPackages, 'node_modules/self-test-extra': { version: '1.0.0', license: 'MIT', dev: true } }), 'THIRD-PARTY-NOTICES.md gate self-test: a dev-only package changes neither the count nor the split');
}

let CAT_LOOKUP: (item?: any) => any = () => undefined;
console.log('\nCategory set (facts.json owns which categories exist)');
// Five checks and one board proved the score. Nothing proved the SET. The five
// categories are stated on six surfaces, in six different spellings, and until
// 2026-08-01 only the MCP tools/call gate and the static index.ts driver compared any
// of them to anything. A six-category model shipped in guide prose and in the FAQ
// JSON-LD once (v3.79.0), and a fifth category name that existed on no other surface
// shipped in MCP once (v3.80.0), so both failure modes are real.
//
// The split: facts.json owns WHICH categories exist and how many checks each carries.
// Each surface owns HOW it spells them, because "bot_access_control" is a machine key
// and "bot access control" is user interface text. category.label is the board's
// spelling, category.prose lists every other spelling in use, and every declared
// prose spelling must be used somewhere or this section fails.
//
// EVERY surface here is read as a bounded region and its members are ENUMERATED, not
// searched for. The first version of this section searched: it asked whether all five
// were named and it never asked what else was named, so a sixth category passed on
// three of the four surfaces. Measured, all three, on the day it was written.
{
  // Tek-225 (2026-08-16). The three surfaces below used to have their sentence shape written
  // into this file. It now lives in facts.json next to the categories it describes, and this
  // block fails loudly if a field is missing, so the move cannot silently turn into a gate
  // that reads nothing. Same reason category.prose has to be USED somewhere: a declared value
  // nobody reads is not evidence.
  const SW = (iar && iar.surfaceWording) || {};
  const swMissing = [];
  // Tek-1038: the evidence twin, the home page's five category rows, left the home page with the hero scan card,
  // so its wording left facts.json too. The category set stays bound on the README table and the audit guide.
  for (const [k, keys] of [['auditGuide', ['introVerb', 'locatingSentence']],
                           ['readme', ['countSentence', 'allSentence']]] as [string, string[]][]) {
    if (!SW[k]) { swMissing.push(k); continue; }
    for (const kk of keys) if (!SW[k][kk]) swMissing.push(`${k}.${kk}`);
  }
  check(swMissing.length === 0,
    `facts.json declares the wording of both gate-owned surfaces${swMissing.length ? ' :: missing ' + swMissing.join(', ') : ''}`);
  check(!SW.evidenceTwin, 'facts.json declares no evidence twin wording: the home page carries no category rows since Tek-1038');

  const spellings = catSpellings;
  const resolve = (item: unknown) => CATS.find((c) => spellings(c).includes(String(item).trim().toLowerCase()));
  // The same lookup is needed on three other surfaces (the README table, the home table and the
  // MCP live response), and until 2026-08-30 all three compared their row with the TOTAL SCORE.
  // That is the trap found on 2026-08-01. Lifted to module level so that every
  // surface reads the same field the same way instead of each inventing its own lookup.
  CAT_LOOKUP = resolve;
  check(CATS.length > 0, `facts.json records the category set (${CATS.length})`);
  check(CATS.length > 0 && CATS.every((c) => typeof c.label === 'string' && c.label.trim().length > 0),
    'every category carries a non-empty board label');
  check(CATS.length > 0 && CATS.every((c) => Array.isArray(c.prose) && c.prose.every((x) => typeof x === 'string' && x.trim().length > 0)),
    'every category carries a prose spelling list with no empty entries');
  check(new Set(CATS.map((c) => c.id)).size === CATS.length,
    `category ids are unique (${CATS.length} categories, ${new Set(CATS.map((c) => c.id)).size} distinct ids)`);
  // The per-category check COUNT was dropped from facts.json on 2026-08-29. The scanner
  // reports a different check set through its MCP tool than through its public page
  // (commerce 5/5 with ap2 versus 4/4 without it, api/auth 9 versus 8), so a count is a
  // figure a buyer cannot reproduce on the surface he checks. The category set and the
  // per-category score stay, because those agree on both surfaces.
  check(CATS.length > 0 && CATS.every((c) => c.checks === undefined),
    'no category carries a check count (dropped 2026-08-29: the scanner\'s public page and its MCP tool count different denominators)');
  // The per-category SCORE, added 2026-08-30. It is not the count that Tek-296 dropped:
  // the count's DENOMINATOR differs between the scanner's public page and its MCP tool
  // (commerce 5 versus 4, api/auth 9 versus 8), which is why the count cannot be published,
  // but the score is the same on both surfaces because 9/9 and 8/8 are both 100. Until this
  // field existed every surface repeated the site-wide score in every category, and the
  // board check below enforced exactly that. See the trap found on 2026-08-01.
  // CATS.length > 0 is part of the condition on purpose: an empty category list must not
  // make `every` vacuously true, the same reason the label check above carries it.
  check(CATS.length > 0 && CATS.every((c) => typeof c.score === 'string' && c.score.trim().length > 0),
    'every category carries a non-empty score');
  // Resolution has to be unambiguous. Containment is the obvious collision and it is
  // not the only one: two spellings that merely OVERLAP, "bot access" and "access
  // control", both resolve inside the single phrase "bot access control" while neither
  // contains the other. So the rule below is containment, and every enumerating
  // surface resolves by exact equality rather than by substring, which is what
  // actually closes the overlap case.
  const collide = [];
  for (const a of CATS) for (const b of CATS) {
    if (a.id === b.id) continue;
    for (const x of spellings(a)) for (const y of spellings(b)) if (x.includes(y)) collide.push(`${a.id}:"${x}" contains ${b.id}:"${y}"`);
  }
  check(collide.length === 0, `category spellings do not collide across categories${collide.length ? ' :: ' + collide.join(' | ') : ''}`);

  const used = new Set();
  // Compare an enumerated list against the category set: same length, every item
  // resolves, every category hit exactly once, and in the declared order.
  const enumerated = (items: string[], label: string, ordered?: boolean) => {
    const got = items.map((x) => String(x).trim());
    const res = got.map(resolve);
    check(got.length === CATS.length, `${label} enumerates exactly ${CATS.length} categories (saw ${got.length}: ${got.join(' / ') || 'none'})`);
    const bad0 = got.filter((x, i) => !res[i]);
    check(bad0.length === 0, `${label}: every item resolves to a category${bad0.length ? ' :: unknown ' + bad0.map((x) => `"${x}"`).join(', ') : ''}`);
    check(got.length === CATS.length && res.every(Boolean) && new Set(res.map((c) => c!.id)).size === CATS.length,
      `${label}: no category is named twice`);
    if (ordered) {
      check(got.length === CATS.length && res.every(Boolean) && res.map((c) => c!.id).join(',') === CATS.map((c) => c.id).join(','),
        `${label}: in the facts.json order (saw [${got.join(', ')}])`);
    }
    got.forEach((x, i) => { if (res[i]) used.add(x.toLowerCase()); });
  };
  const span = (text: string, from: string, to: string, label: string) => {
    const i = text.indexOf(from);
    const j = i < 0 ? -1 : text.indexOf(to, i + from.length);
    if (i < 0 || j < 0) { bad(`${label}: anchor not found (${i < 0 ? 'start' : 'end'})`); return null; }
    return text.slice(i, j);
  };
  // The markdown section around a unique sentence, heading to heading. Anchoring a
  // section by its own heading text does not work in this file: "## Frequently asked"
  // appears in many guides, indexOf finds the first one, and the span then covers a
  // different page entirely and captures nothing. The section is therefore located
  // from a sentence that occurs once and expanded outward.
  const sectionAround = (text: string, unique: string, label: string) => {
    const i = text.indexOf(unique);
    if (i < 0) { bad(`${label}: locating sentence not found`); return null; }
    if (text.indexOf(unique, i + 1) >= 0) { bad(`${label}: locating sentence is not unique`); return null; }
    const heads = [...text.matchAll(/^#{1,6} .+$/gm)];
    const before = heads.filter((m) => m.index < i).slice(-1)[0];
    const after = heads.find((m) => m.index > i);
    return text.slice(before ? before.index : 0, after ? after.index : text.length);
  };
  const sc = iar.score.toLowerCase(), lv = lvl.toLowerCase();

  // A. The evidence twin in PAGE_MARKDOWN was the home page's list of the five category scores, compared whole with
  // a sentence built from facts.json. It left the home page with the hero scan card (Tek-1038, replacing Tek-1018
  // points 1 and 4): the home page now states the total score, the level and the date once, in the My own site
  // card, and the own-site gate further down reads that card. The README table is where the categories are bound.

  // B. The audit guide introduces each category as "<name> covers ...". The subjects
  // are extracted and resolved, rather than the five known names being searched for:
  // the first version counted the word "covers" inside a span that ENDED at the last
  // category's own sentence, so a sixth category appended right after it fell outside
  // the span entirely and passed. Measured 2026-08-01. The span is now the whole
  // markdown section, heading to heading.
  {
    const B = sectionAround(src.worker.text, SW.auditGuide.locatingSentence, 'audit guide');
    const VERB = SW.auditGuide.introVerb;
    if (B) {
      const subjects = [...B.matchAll(new RegExp(`(?:^|\\.\\s+)([A-Z][^.\\r\\n]{0,60}?) ${VERB} `, 'gm'))].map((m) => m[1]);
      enumerated(subjects, `audit guide "<name> ${VERB}"`, true);
      // And nothing else in the section may use that introduction form, or a sixth
      // category could hide behind a subject the regex above declines to capture.
      const covers = (B.match(new RegExp(`\\b${VERB}\\b`, 'g')) || []).length;
      check(covers === subjects.length,
        `audit guide: every "${VERB}" in the section is a category introduction (${covers} occurrences, ${subjects.length} captured)`);
    }
  }

  // C. The FAQ answer in GUIDE_PAGE_FAQ (not SCHEMA_HOME, which carries its own
  // FAQPage and does not name the category set at all). A plain comma list whose only
  // internal punctuation is slashes, so it parses exactly.
  {
    const C = span(src.worker.text, 'It checks the surfaces an agent reaches first, covering ', '. Each check passes or fails', 'FAQ JSON-LD');
    if (C) {
      const list = C.slice(C.indexOf('covering ') + 'covering '.length)
        .split(',').map((x) => x.replace(/^\s*and\s+/i, '').trim()).filter(Boolean);
      enumerated(list, 'FAQ JSON-LD list', true);
    }
  }

  // D. The README states the count in words and repeats the set as a table. The table
  // rows are ALL parsed and then resolved; the first version filtered to resolvable
  // rows before counting them, which made a sixth row literally invisible to its own
  // count. Measured 2026-08-01, and it is the same defect as the two above.
  {
    const WORDS = ['zero','one','two','three','four','five','six','seven','eight','nine','ten'];
    const word = WORDS[CATS.length] || String(CATS.length);
    const countS = SW.readme.countSentence.replace(/\{countWord\}/g, word);
    const allS = SW.readme.allSentence.replace(/\{countWord\}/g, word);
    check(src.readme.text.includes(countS),
      `README states the set size in words as "${word}" (${CATS.length} categories in facts.json)`);
    check(src.readme.text.includes(allS), `README's "all ${word}" agrees with the set size`);
    const D = span(src.readme.text, '### isitagentready.com category breakdown', '## Web security', 'README table');
    if (D) {
      const rows = [...D.matchAll(/^\| ([^|]+?) \| ([^|]+?) \|\s*$/gm)]
        .map((m) => ({ cat: m[1].trim(), val: m[2].trim() }))
        .filter((r) => r.cat !== 'Category' && !/^-+$/.test(r.cat));
      enumerated(rows.map((r) => r.cat), 'README table', true);
      // Tek-911: a category that does not count is listed with its suffix.
      const notDisplay = rows.filter((r) => { const c = CAT_LOOKUP(r.cat); return !c || (c.countsInScore === false && r.cat.toLowerCase() !== catDisplay(c).toLowerCase()); });
      check(rows.length > 0 && notDisplay.length === 0,
        `README table rows use the display label of facts.json (${notDisplay.length ? 'wrong: ' + notDisplay.map((r) => r.cat).join(', ') : 'all ' + rows.length + ' rows'})`);
      // Fixed 2026-08-30 together with the home table: the row used to be compared with the
      // total score, which is correct only as long as every category is full.
      // A missing expected value is a FAIL and not a skip, so that two vanishing values cannot
      // be compared with each other (same section).
      const wrong = rows.filter((r) => {
        const want = (CAT_LOOKUP(r.cat) || {}).score;
        return typeof want !== 'string' || want.trim().length === 0 || r.val !== want;
      });
      check(rows.length > 0 && wrong.length === 0,
        `every README table row reads its own category score from facts.json (${wrong.length ? 'wrong: ' + wrong.map((r) => r.cat + ' = ' + r.val + ' want ' + JSON.stringify((CAT_LOOKUP(r.cat) || {}).score)).join(', ') : 'all ' + rows.length + ' rows'})`);
    }
  }

  // E. The sample report's technical-scan tables (C2-P4, round 19, C2-2 follow-up). SAMPLE_PATHS
  // below lists the pages read, and the loop reads each one it lists; today that is one page.
  // A sample exists to show a buyer what a real report reads, so its own category column
  // is read against the same canonical list a real report's cells are checked against
  // above (block D), not left as an unwatched copy of its own invention (that gap is
  // C2-2, and it shipped a wrong category name for at least three rounds unnoticed).
  // Matched by a scored reading in the same row (PASS, FAIL or INFO), because that is
  // what marks a row as a scan-result row and not some other table on either page: the
  // a sample without a scan table would contribute zero rows here.
  {
    const SAMPLE_PATHS = ['/samples/audit-report'];
    const rows2 = [];
    for (const p of SAMPLE_PATHS) {
      const open = `\n  "${p}": \``;
      const i = src.worker.text.indexOf(open);
      if (i < 0) { bad(`${p}: PAGE_MARKDOWN entry not found`); continue; }
      const rest = src.worker.text.slice(i + open.length);
      const relEnd = rest.search(/`,\r?\n/);
      const body = relEnd < 0 ? '' : rest.slice(0, relEnd);
      for (const m of body.matchAll(/^\| ([^|]+?) \| [^|]+? \| (?:PASS|FAIL|INFO) \|/gm)) {
        rows2.push({ path: p, cat: m[1].trim() });
      }
    }
    // The sample report is dated history and keeps the scanner's group name of the day it was written, so its rows
    // may also use historicalProse; no other surface reads that field (Tek-911).
    const resolveSample = (item: unknown) => CATS.find((c) => [...spellings(c), ...(Array.isArray(c.historicalProse) ? c.historicalProse : []).map((x) => String(x).toLowerCase())].includes(String(item).trim().toLowerCase()));
    const unknown2 = rows2.filter((r) => !resolveSample(r.cat));
    check(rows2.length > 0 && unknown2.length === 0,
      `the scan table of each page in SAMPLE_PATHS (${SAMPLE_PATHS.length}) uses only the scanner's real category names (${rows2.length} rows checked)${unknown2.length ? ' :: unknown ' + unknown2.map((r) => `${r.path} "${r.cat}"`).join(', ') : ''}`);
  }

  // The dead-spelling rule. A spelling nobody uses is either a leftover from copy that
  // has since changed, or room for a future mismatch to resolve into. Scoped to
  // category.prose: the labels are the board's spelling, the board is a served
  // surface, and the live gate proves every label is used by matching all of them
  // against the served cells in order. A static run cannot see an unused label, and
  // saying so is cheaper than a rule that fails offline for a reason that is not a
  // defect.
  const declared = CATS.flatMap((c) => (Array.isArray(c.prose) ? c.prose : []).map((x) => String(x).toLowerCase()));
  const unused = declared.filter((x) => !used.has(x));
  check(unused.length === 0, `every declared prose spelling is used on a surface${unused.length ? ' :: unused ' + unused.map((x) => `"${x}"`).join(', ') : ` (${declared.length} spellings)`}`);
}

console.log('\nService set (facts.json owns which services exist)');
// Checked statically as well as live, because this file is the deploy gate and a
// static run has to be able to see a corrupted facts.json. The served surfaces that
// state the service set are checked in the live block.
{
  const S: VerifyFactsService[] = Array.isArray(facts.services) ? facts.services : [];
  check(S.length > 0, `facts.json records the service set (${S.length})`);
  check(S.length > 0 && S.every((x) => typeof x.name === 'string' && x.name.trim()), 'every service carries a non-empty name');
  check(new Set(S.map((x) => x.name)).size === S.length, 'service names are unique');
  check(S.length > 0 && S.every((x) => x.priceKey === null || Number.isFinite(facts.prices[x.priceKey])),
    'every service priceKey is null or resolves to a number in facts.json prices');
  // B2-11 (round 12, batch E16). facts.json carried no service id at all, which is why the
  // MCP gate below had two of them hardcoded. The ids are canonical here now, so both the
  // priced and the unpriced set are derived rather than copied.
  check(S.length > 0 && S.every((x) => typeof x.id === 'string' && /^[a-z0-9-]+$/.test(x.id)),
    'every service carries a lowercase id');
  check(new Set(S.map((x) => x.id)).size === S.length, 'service ids are unique');
  check(S.length > 0 && S.every((x) => x.priceKey === null || x.priceKey === x.id),
    'a priced service uses its own id as its price key');
  const keys = S.filter((x) => x.priceKey).map((x) => x.priceKey);
  const priceKeys = Object.keys(facts.prices).filter((k) => k !== 'currency');
  check(keys.slice().sort().join(',') === priceKeys.slice().sort().join(','),
    `the priced services and facts.json prices name the same keys (services [${keys}], prices [${priceKeys}])`);
}

console.log('\nSecurity evidence');
const H = facts.security.hardenize, I = facts.security.internetnl;
for (const k of Object.keys(src)) check(src[k].text.includes(H.url), `${src[k].rel} links canonical Hardenize URL`);
// Tek-561: Hardenize has its own measurement date, separate from facts.security.measuredAt (Internet.nl).
check(isRealIsoDate(String(H.measuredAt)), `facts.security.hardenize.measuredAt is a real ISO date (saw ${JSON.stringify(H.measuredAt)})`);
// When Hardenize shares the Internet.nl date the prose names one date for all three;
// otherwise it names the later Hardenize run separately. Either way the date must match facts.json.
const hSentence = H.measuredAt === facts.security.measuredAt ? `I measured all three on ${H.measuredAt}.` : `and Hardenize again on ${H.measuredAt}.`;
// The home page bullet itself names no date (Erik 2026-11-16): the paragraph above it carries the one date.
check(src.worker.text.includes(hSentence) && src.worker.text.includes('- Hardenize: all ') && !src.worker.text.includes('- Hardenize, measured '), `worker.ts security prose carries the Hardenize date ${H.measuredAt} and the bullet repeats none`);
check(src.readme.text.includes(`Measured on ${H.measuredAt}: all `), `README.md carries the Hardenize date ${H.measuredAt}`);
for (const k of Object.keys(src)) check(containsAny(src[k].text, slashVariants(I.score)), `${src[k].rel} shows Internet.nl ${I.score}`);
check(src.worker.text.includes(I.url), `Internet.nl URL in worker.ts`);
const IM = facts.security.internetnlMail;
for (const k of Object.keys(src)) check(containsAny(src[k].text, slashVariants(IM.score)), `${src[k].rel} shows the Internet.nl mail test ${IM.score}`);
check(src.worker.text.includes(IM.url), `Internet.nl mail URL in worker.ts`);
// Round 24 (T2-15). What facts.security.measuredAt MEANS: the date of the Internet.nl runs (the
// website test and the email test), not the latest date of all scanners. Hardenize carries its own
// measuredAt and may be newer, so the top-level date can be older than the Hardenize one without a
// fault. The Internet.nl dates were not recorded anywhere else, so each Internet.nl block carries a
// measuredAt of its own and the top-level date has to be the later of the two.
const imDates = [String(I.measuredAt), String(IM.measuredAt)];
check([sec, ...imDates].every((d) => isRealIsoDate(String(d))), `facts.security.measuredAt and both Internet.nl measuredAt are real ISO dates (saw ${sec}, ${imDates.join(', ')})`);
check(sec === [...imDates].sort()[1], `facts.security.measuredAt is the date of the latest Internet.nl run (top-level ${sec}, website ${I.measuredAt}, email ${IM.measuredAt})`);
// The README states one date for both Internet.nl tests, in the one sentence that names them.
const rmInl = src.readme.text.match(/Measured on (\d{4}-\d{2}-\d{2}): \d+\/100 on the \[Internet\.nl website test\]\([^)]*\) and \d+\/100 on the \[Internet\.nl email test\]/);
check(!!rmInl && rmInl[1] === I.measuredAt && rmInl[1] === IM.measuredAt, `README.md dates the two Internet.nl tests ${I.measuredAt} and ${IM.measuredAt} (saw ${JSON.stringify(rmInl ? rmInl[1] : null)})`);
// Fixed 2026-08-16 (round 12, finding B4-19, surface B2-07). The number 13 was hardcoded into
// this regex while its canonical home is facts.security.hardenize.result ("all 13 categories
// passed"), and the Rot gates block lower in this same file already derives it correctly. A
// second copy of a measured number is not a second proof; it is the place the number rots.
const HZ_CATS = (/(\d+)\s+categories/.exec(H.result) || [])[1];
check(!!HZ_CATS, `facts.security.hardenize.result carries the category count (${H.result})`);
// Tek-1032 K13: "17 of 24 categories" in a sample report is another domain's result, so a part before the count, written "N of",
// "N of the", "N out of" or "N/", does not match.
for (const k of Object.keys(src)) check(new RegExp('(?<![\\d]|\\d\\s*/\\s*|\\d (?:out )?of (?:the )?)' + HZ_CATS + ' categories').test(src[k].text), `${src[k].rel} states ${HZ_CATS} categories`);
// Timestamped or per-domain report URLs rot: Hardenize report snapshots expire
// and isitagentready is a SPA whose per-domain URLs render an empty page.
// Only the canonical forms may appear.
const deadHz = /hardenize\.com\/report\/turva\.dev\/\S/;
for (const f of Object.values(src)) check(!deadHz.test(f.text), `${f.rel}: no dead/timestamped Hardenize URL`);
const deadIar = /isitagentready\.com\/[A-Za-z0-9]/;
for (const f of Object.values(src)) check(!deadIar.test(f.text), `${f.rel}: no dead per-domain isitagentready URL`);

console.log('\nSecurity headers copy (public/_headers)');
// Round 24 (D1-5). public/_headers is a second copy of the header values applySecurityHeaders sets in
// worker.ts. The Worker answers every route itself and the file only covers static assets, so the
// two copies must say the same thing for every header both of them set.
{
  const hdr = headersFileProblems(readFileSync(join(ROOT, 'turva-worker/public/_headers'), 'utf8'), src.worker.text);
  check(hdr.compared.length >= 8, `public/_headers and applySecurityHeaders share at least 8 headers to compare (${hdr.compared.length}: ${hdr.compared.join(', ')})`);
  check(hdr.problems.length === 0, `public/_headers agrees with applySecurityHeaders in worker.ts on every header both set${hdr.problems.length ? ' :: ' + hdr.problems.join('; ') : ''}`);
}

console.log('\nService prerequisites and the Advisory first-month exit');
// K20 and K1 (OpenAI December 4 outside read, 2026-12-07). facts.json `services` lists what can be bought on
// its own, so a page sentence that makes one of them a hard prerequisite of another contradicts it, and every line
// that states the Advisory price must carry the first-month exit. The vocabulary and its limits are named in
// verify-helpers.mts (servicePrerequisiteProblems, advisoryExitProblems). The services page and the home page are
// read from their PAGE_MARKDOWN twins; the add-on statements are required on the services page only.
{
  const pmAll = src.worker.text.slice(src.worker.text.indexOf('const PAGE_MARKDOWN = {'), src.worker.text.indexOf('\nconst PRIMARY_PATHS'));
  const keyAts = [...pmAll.matchAll(/\n  "(\/[a-z0-9/.-]*)": `/g)].map((m) => ({ key: m[1], at: m.index as number }));
  const twinOf = (key: string) => {
    const i = keyAts.findIndex((k) => k.key === key);
    return i < 0 ? '' : pmAll.slice(keyAts[i].at, i + 1 < keyAts.length ? keyAts[i + 1].at : pmAll.length);
  };
  const aliases: Record<string, string[]> = { 'audit-fixes': ['correction add-on'], 'active-security-testing': ['active security testing'] };
  const addOns = [...(facts.bundledImplementation || []), ...(facts.quotedAddOns || [])];
  const svc = twinOf('/services');
  const home = twinOf('/');
  check(svc.length > 5000 && home.length > 1000, `the services twin and the home twin were located (${svc.length} and ${home.length} characters)`);
  const sp = servicePrerequisiteProblems(svc, facts.services || [], addOns, aliases, true);
  check(sp.sentencesRead > 100, `the services twin was read sentence by sentence (${sp.sentencesRead})`);
  check(sp.problems.length === 0, `/services makes no standalone service a hard prerequisite and states every add-on's prerequisite${sp.problems.length ? ' :: ' + sp.problems.join(' | ') : ''}`);
  const hp = servicePrerequisiteProblems(home, facts.services || [], addOns, aliases, false);
  check(hp.sentencesRead > 20, `the home twin was read sentence by sentence (${hp.sentencesRead})`);
  check(hp.problems.length === 0, `the home page makes no standalone service a hard prerequisite${hp.problems.length ? ' :: ' + hp.problems.join(' | ') : ''}`);
  const ax = advisoryExitProblems(src.worker.text, facts.prices.advisory);
  check(ax.read >= 8, `lines that state the Advisory price were read in worker.ts (${ax.read})`);
  const ms = machineSurfaceProblems(src.worker.text);
  check(ms.auditItems >= 3 && ms.p1d >= 3, `machine-surface items were read (${ms.auditItems} Audit price items, ${ms.p1d} P1D response times)`);
  check(ms.problems.length === 0, `every Audit price item carries its two-week delivery and every P1D its business-day note${ms.problems.length ? ' :: ' + ms.problems.join(' | ') : ''}`);
  check(ax.problems.length === 0, `every line that states the Advisory price also states the first-month exit, the blog post that links the payment page included${ax.problems.length ? ' :: ' + ax.problems.join(' | ') : ''}`);
  // Outside read 2026-12-07, U6: the share card manifest states prices too, and its services card named the
  // Advisory price without the exit. The same line rule reads tools/og-cards.json (one entry per line group, the
  // subhead on one line); the pixels are not read (agent-memory do-not-fix, og-cards.json).
  const axc = advisoryExitProblems(readFileSync(join(ROOT, 'tools/og-cards.json'), 'utf8'), facts.prices.advisory);
  // A read count of 0 means the detector matched nothing (the word Advisory renamed, the price written "3 000"
  // or the card deleted), which would pass the line rule silently, so at least one line must be read.
  check(axc.read >= 1 && axc.problems.length === 0, `every og-cards.json line that states the Advisory price also states the first-month exit (${axc.read} read, at least 1 required)${axc.problems.length ? ' :: ' + axc.problems.map((p) => p.replace(/^worker\.ts/, 'og-cards.json')).join(' | ') : ''}`);
}

console.log('\nOne name for the advisory service on the machine and payment surfaces');
// Outside audit M2 (2026-12-15, decision of the same day). The service was named "Continuous advisory" in the 402
// challenge and the ACP catalogue, "Monthly advisory" in the x402 manifest and openapi, and "Ongoing advisory" on the
// pages. The pages carry the name, so every payment and machine surface that names the service in words must say
// "Ongoing advisory" and none may say Continuous or Monthly advisory. The short facts.json name "Advisory" is not a
// variant: it is read as a prefix of the page name, like "Audit" for the audit. Each region is read from worker.ts and
// must hold at least one occurrence, so a renamed region or a deleted line cannot pass by matching nothing.
{
  const w = src.worker.text;
  const cut = (from: string, to: string) => {
    const a = w.indexOf(from);
    const b = a < 0 ? -1 : w.indexOf(to, a + from.length);
    return a < 0 || b < 0 ? '' : w.slice(a, b);
  };
  const oas = cut('const OPENAPI_SPEC', 'const X402_MANIFEST');
  const oasAdv = oas.slice(oas.indexOf('    "/api/agent/advisory": {'));
  const surfaces: Array<[string, string]> = [
    ['openapi /api/agent/advisory operations', oasAdv.slice(0, Math.max(oasAdv.indexOf('\n    "/', 10), 0))],
    ['x402 manifest advisory entry', cut('"resource": "https://turva.dev/api/agent/advisory"', '"asset"')],
    ['402 challenge route X402_ROUTES advisory', (() => { const r = cut('const X402_ROUTES', 'const ACP_SERVICES'); const i = r.indexOf('"/api/agent/advisory": {'); return i < 0 ? '' : r.slice(i, r.indexOf('  },', i)); })()],
    ['ACP_SERVICES advisory entry', cut('  advisory: { item: "advisory"', '\n  implementation:')],
  ];
  for (const [name, text] of surfaces) {
    check(text.length > 100, `the ${name} was located (${text.length} characters)`);
    check(/Ongoing advisory/.test(text), `the ${name} names the service "Ongoing advisory", as the pages do`);
    check(!/(Continuous|Monthly) advisory/i.test(text), `the ${name} does not name the service Continuous advisory or Monthly advisory`);
  }
}

console.log('\nPricing');
// Fixed 2026-08-16 (round 12, finding B4-14, surface B2-07). Three keys were hardcoded here
// while facts.json's services table names FOUR priceKey rows: shopify was never checked on
// this path, and the loop bound a price to a bare string rather than to a named service. The
// Rot gates block lower in this same file already derives its set from
// facts.services.filter(s => s.priceKey), so this block was the one copy that could drift.
// Enumerate, do not search: a search for each expected name passes a list missing one.
const PRICED_STATIC = (facts.services || []).filter((s: VerifyFactsService) => s.priceKey);
check(PRICED_STATIC.length > 0, `facts.json names at least one priced service (${PRICED_STATIC.length})`);
// Tek-716. The presence check below read "price": 99 and €99 as substrings, and both are the first
// characters of "price": 999 and €999, so a price of 99 was found before any surface carried it. A price
// token now counts only as a whole number: no digit may follow it, and no thousands separator that
// continues it either (€99,500). Nothing in the token's own surroundings is trusted beyond that.
const hasWholePrice = (text: string, token: string): boolean => {
  for (let i = text.indexOf(token); i >= 0; i = text.indexOf(token, i + 1)) {
    const next = text.charAt(i + token.length);
    const after = text.charAt(i + token.length + 1);
    const continues = (next >= '0' && next <= '9') || (next === ',' && after >= '0' && after <= '9');
    if (!continues) return true;
  }
  return false;
};
// Negative control, both ways: 99 must not be found inside 999 or inside 99,500, and a whole 99 must be found.
check(!hasWholePrice('{ "price": 999 } costs €999.', '"price": 99') && !hasWholePrice('{ "price": 999 } costs €999.', '€99') && !hasWholePrice('costs €99,500.', '€99'),
  'price presence self-test: 99 is not found inside 999 or 99,500');
check(hasWholePrice('{ "price": 99, "unit": "fixed" }', '"price": 99') && hasWholePrice('costs €99.', '€99') && hasWholePrice('€99,€999', '€99'),
  'price presence self-test: a whole 99 is found');
for (const svc of PRICED_STATIC) {
  const val = facts.prices[svc.priceKey];
  check(Number.isFinite(val), `facts.prices resolves ${svc.priceKey} to a number (${svc.name})`);
  if (!Number.isFinite(val)) continue;
  const euro = '€' + val.toLocaleString('en-US');
  check(hasWholePrice(src.worker.text, `"price": ${val}`), `worker.ts "price": ${val} (${svc.name})`);
  check(hasWholePrice(src.worker.text, euro), `worker.ts ${euro} (${svc.name})`);
}

console.log('\nBundled implementation add-ons (Tek-317)');
// Added 2026-08-31. The bundled add-ons are priced but they are NOT services: they are sold only
// together with the diagnosis they follow, so putting them in facts.prices would have made
// them standalone products to every gate above and to every checkout surface below. The
// claim this block defends is exactly that split: the amounts are declared on the catalog
// surfaces an agent reads, and they are absent from the surfaces an agent buys from.
{
  const B: VerifyBundled[] = Array.isArray(facts.bundledImplementation) ? facts.bundledImplementation : [];
  const w = src.worker.text;
  const ids = (facts.services || []).map((s: VerifyFactsService) => s.id);
  check(B.length > 0, `facts.json declares the bundled add-ons (${B.length})`);
  check(B.length > 0 && B.every((x) => typeof x.id === 'string' && /^[a-z0-9-]+$/.test(x.id)), 'every bundled add-on carries a lowercase id');
  check(new Set(B.map((x) => x.id)).size === B.length, 'bundled add-on ids are unique');
  check(new Set(B.map((x) => x.name)).size === B.length, 'bundled add-on names are unique');
  check(B.length > 0 && B.every((x) => Number.isFinite(x.price)), 'every bundled add-on carries a numeric price');
  check(B.length > 0 && B.every((x) => typeof x.scope === 'string' && x.scope.trim()), 'every bundled add-on carries a scope sentence');
  check(B.length > 0 && B.every((x) => ids.includes(x.requires)), `every bundled add-on requires a service that exists (${B.map((x) => x.requires).join(', ')})`);
  // The whole point of the split. A key in prices is a standalone product to every other
  // gate in this file, and these cannot be bought on their own.
  const priceKeys = Object.keys(facts.prices);
  check(B.every((x) => !priceKeys.includes(x.id)), 'no bundled add-on id doubles as a facts.prices key');
  for (const x of B) {
    const euro = '\u20ac' + x.price.toLocaleString('en-US');
    check(w.includes(euro), `worker.ts states ${euro} (${x.name})`);
    check(w.includes(`"price": ${x.price}`) || w.includes(`price: ${x.price}`), `worker.ts carries a structured price ${x.price} (${x.name})`);
    // Absent from the checkout surfaces, in cents. An amount that appears here would mean an
    // agent can buy the add-on without the diagnosis, which is the thing being promised away.
    const cents = String(x.price * 100);
    const acpI = w.indexOf('const ACP_SERVICES');
    const acp = acpI < 0 ? '' : w.slice(acpI, w.indexOf('\nfunction buildAcpCheckoutSession', acpI));
    check(acpI >= 0 && !acp.includes(cents), `ACP_SERVICES does not sell ${x.name} on its own (${cents} cents absent)`);
  }
  // Per-surface, not file-wide. The first version of this block searched the whole of
  // worker.js for the amount, and an independent reviewer measured that deleting €499 from
  // the llms.txt price list left the gate green, because the same amount sits on eight other
  // surfaces in the same file. A gate that cannot see one surface go dark is not watching
  // that surface. Anchors are data: a missing end anchor slices to the end of the file.
  {
    const regionOf = (label: string, start: string, end: string) => {
      const i = w.indexOf(start);
      if (i < 0) { bad(`bundled add-ons: ${label} start anchor missing (${start.slice(0, 40)})`); return null; }
      const j = w.indexOf(end, i + start.length);
      if (j < 0) { bad(`bundled add-ons: ${label} end anchor missing (${end.slice(0, 40)})`); return null; }
      return w.slice(i, j);
    };
    const SURFACES = [
      ['llms.txt price list',      '## Pricing (EUR, VAT not included)', 'Final price is confirmed'],
      ['services skill markdown',  'const SKILL_SERVICES = ',              'const SKILL_COMPANY = '],
      ['WebMCP get_services',      "name: 'get_services'",               "name: 'get_company'"],
    ];
    for (const [label, a, z] of SURFACES) {
      const r = regionOf(label, a, z);
      if (r === null) continue;
      for (const x of B) {
        const euro = '\u20ac' + x.price.toLocaleString('en-US');
        check(r.includes(euro) || r.includes(`price: ${x.price}`) || r.includes(`"price": ${x.price}`),
          `${label} states ${x.price} (${x.name})`);
      }
    }
    // The A2A services skill answers from HOME_JSON, so the field has to be handed through.
    check(w.includes('bundledImplementation: home.bundledImplementation'),
      'a2aSkillData("services") hands the bundled add-ons to A2A');
  }

  // HOME_JSON is what A2A services and the JSON twin hand an agent, so the add-ons are read
  // back from it rather than from the source line that writes them.
  const homeSrc = (w.match(/const HOME_JSON = JSON\.stringify\(([\s\S]*?), null, 2\);/) || [])[1] || '{}';
  let hb: VerifyHomeEntry[] = [];
  try { hb = JSON.parse(homeSrc).bundledImplementation || []; } catch { hb = []; }
  check(hb.length === B.length, `HOME_JSON lists all ${B.length} bundled add-ons (saw ${hb.length})`);
  for (const x of B) {
    const got: VerifyHomeEntry = hb.find((h) => h.name === x.name) || {};
    check(got.price === x.price, `HOME_JSON ${x.name} priced ${x.price} (saw ${JSON.stringify(got.price)})`);
    check(got.soldSeparately === false, `HOME_JSON ${x.name} says it is not sold separately (saw ${JSON.stringify(got.soldSeparately)})`);
    check(typeof got.requires === 'string' && got.requires.trim(), `HOME_JSON ${x.name} names what it requires (saw ${JSON.stringify(got.requires)})`);
    // WL-26: not only a non-empty string, exactly the name of the service facts.json says it requires.
    check(homeRequiresMatches(facts.services || [], x.requires, got.requires), `HOME_JSON ${x.name} requires exactly the service id ${JSON.stringify(x.requires)} (saw ${JSON.stringify(got.requires)})`);
    // G2-3 (round 19): scope was declared and type-checked in facts.json but never
    // compared to what HOME_JSON actually states, so the two could read differently
    // with no red check anywhere.
    check(got.scope === x.scope, `HOME_JSON ${x.name} scope matches facts.json (facts: ${JSON.stringify(x.scope)}, saw ${JSON.stringify(got.scope)})`);
    // Outside read 2026-12-08 (R6): the purchase window sentence. It is read only once facts.json declares it,
    // so the check is a no-op until the field exists and exact afterwards.
    if (typeof (x as { purchaseWindow?: unknown }).purchaseWindow === 'string') {
      check((got as { purchaseWindow?: unknown }).purchaseWindow === (x as { purchaseWindow?: string }).purchaseWindow,
        `HOME_JSON ${x.name} purchaseWindow matches facts.json (saw ${JSON.stringify((got as { purchaseWindow?: unknown }).purchaseWindow)})`);
    }
  }

  console.log('');
  console.log('Quoted add-ons (Tek-784)');
  // Added 2026-11-08. A quoted add-on is priced by quote, so its machine price is the string on
  // request. It is declared on the catalog surfaces an agent reads, like the bundled add-on, and
  // it is absent from every surface an agent buys from and from the two price lists, because a
  // surface that lists it next to the priced services would present a quote as a price. The
  // checkout and price-list surfaces are read per region, never file-wide: the add-on is named
  // in page prose all over worker.ts, so a file-wide search could only ever pass or fail for the
  // wrong reason.
  {
    const Q: VerifyQuoted[] = Array.isArray(facts.quotedAddOns) ? facts.quotedAddOns : [];
    const svcIds: string[] = (facts.services || []).map((s: VerifyFactsService) => s.id);
    const lc = (s: string) => s.toLowerCase();
    check(Q.length > 0, `facts.json declares the quoted add-ons (${Q.length})`);
    check(Q.length > 0 && Q.every((x) => typeof x.id === 'string' && /^[a-z0-9-]+$/.test(x.id)), 'every quoted add-on carries a lowercase id');
    check(new Set(Q.map((x) => x.id)).size === Q.length, 'quoted add-on ids are unique');
    check(new Set(Q.map((x) => x.name)).size === Q.length, 'quoted add-on names are unique');
    check(Q.length > 0 && Q.every((x) => x.price === 'on request'), 'no quoted add-on carries a numeric price (every price is the string on request)');
    check(Q.length > 0 && Q.every((x) => typeof x.scope === 'string' && x.scope.trim()), 'every quoted add-on carries a scope sentence');
    check(Q.length > 0 && Q.every((x) => typeof x.url === 'string' && x.url.startsWith('https://turva.dev/services#')), 'every quoted add-on names its section on /services');
    check(Q.length > 0 && Q.every((x) => svcIds.includes(x.requires)), `every quoted add-on requires a service that exists (${Q.map((x) => x.requires).join(', ')})`);
    check(Q.every((x) => !Object.keys(facts.prices).includes(x.id) && !svcIds.includes(x.id) && !B.some((b) => b.id === x.id)),
      'no quoted add-on id doubles as a facts.prices key, a service id or a bundled add-on id');

    // HOME_JSON, which A2A services and the JSON twin hand an agent.
    let hq: VerifyHomeEntry[] = [];
    try { hq = JSON.parse(homeSrc).quotedAddOns || []; } catch { hq = []; }
    check(hq.length === Q.length, `HOME_JSON lists all ${Q.length} quoted add-ons (saw ${hq.length})`);
    for (const x of Q) {
      const got: VerifyHomeEntry = hq.find((h) => h.name === x.name) || {};
      check(got.pricing === 'on request' && got.price === undefined,
        `HOME_JSON ${x.name} is on request and carries no numeric price (saw pricing ${JSON.stringify(got.pricing)}, price ${JSON.stringify(got.price)})`);
      check(got.soldSeparately === false, `HOME_JSON ${x.name} says it is not sold separately (saw ${JSON.stringify(got.soldSeparately)})`);
      check(homeRequiresMatches(facts.services || [], x.requires, got.requires),
        `HOME_JSON ${x.name} requires exactly the service id ${JSON.stringify(x.requires)} (saw ${JSON.stringify(got.requires)})`);
      check(got.scope === x.scope, `HOME_JSON ${x.name} scope matches facts.json (facts: ${JSON.stringify(x.scope)}, saw ${JSON.stringify(got.scope)})`);
      check(got.url === x.url, `HOME_JSON ${x.name} url matches facts.json (facts: ${JSON.stringify(x.url)}, saw ${JSON.stringify(got.url)})`);
    }

    const regionQ = (label: string, start: string, end: string) => {
      const i = w.indexOf(start);
      if (i < 0) { bad(`quoted add-ons: ${label} start anchor missing (${start.slice(0, 40)})`); return null; }
      const j = w.indexOf(end, i + start.length);
      if (j < 0) { bad(`quoted add-ons: ${label} end anchor missing (${end.slice(0, 40)})`); return null; }
      return w.slice(i, j);
    };

    // Declared: the A2A hand-through, the A2A card skill text, the MCP server card, the WebMCP get_services tool.
    check(w.includes('quotedAddOns: home.quotedAddOns'), 'a2aSkillData("services") hands the quoted add-ons to A2A');
    const a2aCard = regionQ('A2A agent card', 'const A2A_AGENT_CARD = ', 'const X402_MANIFEST');
    if (a2aCard !== null) {
      const si = a2aCard.indexOf('"id": "services"');
      const skill = si < 0 ? '' : a2aCard.slice(si, a2aCard.indexOf('"tags"', si));
      for (const x of Q) check(lc(skill).includes(lc(x.name)), `A2A agent card services skill names ${x.name}`);
    }
    const card = regionQ('MCP server card', 'const MCP_SERVER_CARD = ', '\nconst OAUTH_DISCOVERY');
    if (card !== null) {
      const qi = card.indexOf('"quotedAddOns": [');
      const cq = qi < 0 ? '' : card.slice(qi, card.indexOf(']', qi) + 1);
      for (const x of Q) {
        check(cq.includes(`"name": "${x.name}"`) && cq.includes('"price": "on request"') && !/"price": \d/.test(cq)
            && cq.includes(`"requires": "${x.requires}"`) && cq.includes(`"url": "${x.url}"`) && cq.includes('"soldSeparately": false'),
          `MCP server card quotedAddOns states ${x.name}, price on request, requires ${x.requires}, url, soldSeparately false`);
      }
    }
    const web = regionQ('WebMCP get_services', "name: 'get_services'", "name: 'get_company'");
    if (web !== null) {
      const qi = web.indexOf('var quoted = [');
      const wq = qi < 0 ? '' : web.slice(qi, web.indexOf('];', qi) + 2);
      for (const x of Q) {
        check(wq.includes(`name: '${x.name}'`) && wq.includes("price: 'on request'") && !/price: \d/.test(wq)
            && wq.includes(`requires: '${x.requires}'`) && wq.includes(`url: '${x.url}'`) && wq.includes('soldSeparately: false'),
          `WebMCP get_services states ${x.name}, price on request, requires ${x.requires}, url, soldSeparately false`);
      }
      check(web.includes('quotedAddOns: quoted'), 'WebMCP get_services returns the quoted add-ons');
    }

    // Absent: the checkout surfaces, the OfferCatalog and the llms.txt price list.
    const ABSENT: [string, string, string][] = [
      ['ACP_SERVICES',          'const ACP_SERVICES',          '\nfunction buildAcpCheckoutSession'],
      ['ACP_INDEX_JSON',        'const ACP_INDEX_JSON',        '\nfunction serveAcpIndex'],
      ['x402 manifest',         'const X402_MANIFEST',         'const MPP_MANIFEST'],
      ['MPP manifest',          'const MPP_MANIFEST',          'const UCP_PROFILE'],
      ['UCP profile',           'const UCP_PROFILE',           'function buildAgentAuthInstruction'],
      ['AP2 manifest',          'const AP2_MANIFEST',          'const A2A_AGENT_CARD'],
      ['openapi spec',          'const OPENAPI_SPEC',          'const AGENT_JSON'],
      ['schema.org OfferCatalog', 'const SCHEMA_SERVICE',      '\nconst SCHEMA_HOME'],
      ['llms.txt price list',   '## Pricing (EUR, VAT not included)', 'Final price is confirmed'],
    ];
    for (const [label, a, z] of ABSENT) {
      const r = regionQ(label, a, z);
      if (r === null) continue;
      for (const x of Q) {
        const hit = lc(r).includes(lc(x.name)) || r.includes(x.id) || r.includes(x.url);
        check(!hit, `${label} does not list ${x.name}, a quote and not something to buy or a price`);
      }
    }
  }
}

console.log('\nVersions');
// Escape every regex metacharacter, not only the dot: a version string is not
// user input, but a partial escape is the same defect wherever it is copied,
// and CodeQL flags it as one (turva-worker alert #2, 2026-07-26).
const sv = facts.versions.site.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
check((src.worker.text.match(new RegExp(`"version":\\s*"${sv}"`,'g'))||[]).length>=2, `worker.ts site version ${facts.versions.site} (>=2 manifests)`);
check(src.worker.text.includes(`worker v${facts.versions.site}`), `worker.ts header v${facts.versions.site}`);
// package.json "version" is inert (private, wrangler ignores it) but the repo
// is public, so a reader sees it next to the worker.ts header. Enforced so it
// cannot drift silently.
const pkgSite = JSON.parse(readFileSync(join(ROOT, 'turva-worker/package.json'), 'utf8'));
check(pkgSite.version === facts.versions.site, `turva-worker package.json version == ${facts.versions.site} (saw ${pkgSite.version})`);
// facts.json versions.mcp was read only by the live half further down, so the static run and CI compared it with nothing,
// although the signed MCP server card carries the version twice. The card literal is EXECUTED here from the stripped
// source, the way the robots.txt block is, and both "version" values are read from the resulting JSON.
const mcpCardVersions = (js: string): { card?: string; serverInfo?: string; error?: string } => {
  const start = 'const MCP_SERVER_CARD = JSON.stringify(';
  const i = js.indexOf(start);
  const j = i < 0 ? -1 : js.indexOf('\nconst OAUTH_DISCOVERY', i);
  if (i < 0 || j < 0) return { error: 'the MCP_SERVER_CARD literal was not found in worker.ts' };
  try {
    const card = JSON.parse(new Function(js.slice(i, j) + '\nreturn MCP_SERVER_CARD;')());
    return { card: card.version, serverInfo: card.serverInfo?.version };
  } catch (e) { return { error: 'could not evaluate the MCP_SERVER_CARD literal: ' + (e as Error).message }; }
};
{
  const seen = mcpCardVersions(workerJs);
  check(seen.error === undefined && seen.card === facts.versions.mcp && seen.serverInfo === facts.versions.mcp,
    `worker.ts MCP server card "version" and serverInfo "version" == facts.json versions.mcp ${facts.versions.mcp}`
    + ` (saw ${seen.error ?? `${seen.card} and ${seen.serverInfo}`})`);
  // Negative controls on an in-memory copy of the source: change the first, then the second "version" value inside the card.
  const cardAt = workerJs.indexOf('const MCP_SERVER_CARD = JSON.stringify(');
  const wanted = `"version": "${facts.versions.mcp}"`;
  const firstAt = workerJs.indexOf(wanted, cardAt);
  const secondAt = firstAt < 0 ? -1 : workerJs.indexOf(wanted, firstAt + wanted.length);
  const withValueAt = (at: number) => workerJs.slice(0, at) + '"version": "0.0.1"' + workerJs.slice(at + wanted.length);
  check(firstAt > cardAt && secondAt > firstAt, 'MCP server card gate self-test: both version values are located in the card');
  if (firstAt > cardAt && secondAt > firstAt) {
    check(mcpCardVersions(withValueAt(firstAt)).card === '0.0.1' && mcpCardVersions(withValueAt(firstAt)).serverInfo === facts.versions.mcp,
      'MCP server card gate self-test: a changed card "version" is read as changed');
    check(mcpCardVersions(withValueAt(secondAt)).serverInfo === '0.0.1' && mcpCardVersions(withValueAt(secondAt)).card === facts.versions.mcp,
      'MCP server card gate self-test: a changed serverInfo "version" is read as changed');
  }
  check(mcpCardVersions(workerJs.replace('const MCP_SERVER_CARD = JSON.stringify(', 'const MCP_SERVER_CARD_X = JSON.stringify(')).error !== undefined,
    'MCP server card gate self-test: a missing literal is an error and not a pass');
}

console.log('\nCSP script hash');
// script-src carries no 'unsafe-inline', so the sha256 in the CSP is the only
// permission the one inline script has. Editing WEBMCP_SCRIPT without moving the
// hash blocks that script on every page, and nothing else in this file could see
// it (the drift shipped once, on 2026-08-01, and was caught by a reader). The
// hash is over the served string, so CRLF is normalised to LF first: a template
// literal normalises its line terminators per the ECMAScript spec, and a working
// copy on Windows is CRLF while the repo stores LF.
{
  const w = src.worker.text;
  const at = w.indexOf('const WEBMCP_SCRIPT = `<script>');
  const from = at < 0 ? -1 : w.indexOf('<script>', at) + '<script>'.length;
  const to = from < 0 ? -1 : w.indexOf('<\\/script>', from);
  if (at < 0 || to < 0) bad('CSP: WEBMCP_SCRIPT body not found');
  else {
    const body = w.slice(from, to).replace(/\r\n/g, '\n');
    const want = createHash('sha256').update(body, 'utf8').digest('base64');
    // Matched against the script-src directive itself, not the file. The hash
    // sitting anywhere in worker.ts proves nothing: it could be in a comment,
    // or in style-src, and script-src would still carry no permission.
    const dir = (w.match(/"script-src ([^"]*)"/) || [])[1] || '';
    check(dir.includes(`'sha256-${want}'`), `CSP script-src carries the current WEBMCP_SCRIPT hash (sha256-${want}, script-src is "${dir}")`);
    // B2-08 (round 12, batch E16). The comment at the top of this block rests the whole
    // argument on script-src carrying no 'unsafe-inline', and nothing here asked. The hash
    // is only the sole permission the inline script has if that is true, so it is a check.
    // Read from the same directive string as the hash, never from the file: the hash check
    // itself was once a file-wide search and went green on a mutation that moved the hash
    // into style-src (2026-08-01).
    check(!dir.includes(`'unsafe-inline'`), `CSP script-src carries no 'unsafe-inline' (script-src is "${dir}")`);
    // A substitution or an escape in the body would make the source slice and
    // the served string differ, and the hash above would then be computed over
    // the wrong bytes. Neither appears today; this fails the run if one lands.
    check(!/[\\`]|\$\{/.test(body), 'WEBMCP_SCRIPT body has no escape or substitution (source slice == served string)');
  }
}

// The pages that publish a FAQPage, enumerated from the twins by the static gate and
// re-read from the served HTML by the live one.
const faqPaths = [];
const setSameLive = <T,>(label: string, found: T[], want: T[]) => {
  const seen = new Set(), dupes = [];
  for (const n of found) { if (seen.has(n)) dupes.push(n); else seen.add(n); }
  const unknown = found.filter((n) => !want.includes(n));
  const missing = want.filter((n) => !found.includes(n));
  check(want.length > 0 && found.length === want.length && !unknown.length && !dupes.length && !missing.length,
    `${label} enumerates exactly ${want.length} (saw ${found.length}`
    + `${missing.length ? ', missing: ' + missing.join(' | ') : ''}`
    + `${unknown.length ? ', unknown: ' + unknown.join(' | ') : ''}`
    + `${dupes.length ? ', duplicated: ' + dupes.join(' | ') : ''})`);
};

console.log('\nTwin gate (prose from PAGE_MARKDOWN)');
// End state of the 2026-07-18 conversion: every card page renders its prose
// from its PAGE_MARKDOWN twin at request time, so twin parity holds by
// construction and the old two-direction comparison is retired (it caught six
// real drifts while it lived). What can still rot is a converted function
// growing hand-written prose again, or referencing a section the twin does
// not have; that is what this gate checks. Mutation-tested from both sides:
// a planted literal paragraph and a misspelled section name both fail the
// run, and a named exception that goes unused also fails the run.
// One pass over the whole entity set, not a chain of replaces. A chain that
// takes &amp; first turns &amp;lt; into < , which is a double unescape; one
// pass leaves it as &lt; (turva-worker alert #1, 2026-07-26).
const TW_ENTITIES: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&#x27;': "'" };
const twDecode = (s: string) => s.replace(/&(?:amp|lt|gt|quot|#39|#x27);/g, (m) => TW_ENTITIES[m]);
// Same family, used by the h1 twin comparison below. Two rules. Strip tags to a
// FIXED POINT rather than in one pass: deleting the match is what CodeQL flags
// as incomplete multi-character sanitization (js/incomplete-multi-character-
// sanitization, turva-worker alert #6, 2026-08-17), because a delete can move a
// surviving < next to a surviving >. And decode in ONE pass over the entity set
// instead of a chain of replaces, the same rule as twDecode above (alert #1,
// 2026-07-26). Strip runs before decode, never after: decoding first would turn
// &lt;b&gt; into a tag and hand it to the stripper. The entity set is deliberately
// small, because each entity in it decides that new h1 pairs match, which moves the
// set that passes the gate (Tek-160). The two quote marks are in it since 2026-12-22
// (Tek-1063): the site writes an apostrophe as &#39;, so six headings that say the
// same in both versions were reported as different. &lt; and &gt; stay out.
const H1_ENTITIES: Record<string, string> = { '&middot;': '\u00b7', '&amp;': '&', '&#39;': "'", '&quot;': '"' };
const h1Strip = (s: string) => { let prev; do { prev = s; s = s.replace(/<[^>]+>/g, ''); } while (s !== prev); return s; };
const h1Decode = (s: string) => s.replace(/&(?:middot|amp|#39|quot);/g, (m) => H1_ENTITIES[m]);
const twSquash = (s: string) => s.replace(/https?:\/\//g,'').replace(/\s+/g,' ').replace(/ ([,.;:])/g,'$1').trim();
// The last pass of the Worker holds a date or a number with its unit on one line with a span. That span is no space in the text.
const twHtml = (s: string) => twSquash(twDecode(s.replace(/<span class="nb">([^<]*)<\/span>/g,'$1').replace(/<[^>]+>/g,' ')));
const twFnBody = (name: string) => {
  const i = src.worker.text.indexOf('function ' + name + '(');
  if (i < 0) return null;
  let j = src.worker.text.length;
  // The delimiter is the bare newline, NOT '\r\nfunction ': the repo stores LF (.gitattributes
  // says `* text=auto`), so a clone on Linux or macOS, and every GitHub Actions run, reads this
  // file with LF while the Windows working copy has CRLF. With the CR in the pattern the search
  // found nothing there, the body ran to the end of worker.js, and eleven checks failed for a
  // cloner while the same script was green on the machine that wrote it. Measured 2026-09-10 by
  // running this script against an LF copy of the tracked tree: 306 passed, 11 failed, the same
  // eleven the first CI run reported. A trailing CR inside the slice is harmless, the body is
  // read with regexes.
  for (const pat of ['\nfunction ', '\nasync function ']) {
    const k = src.worker.text.indexOf(pat, i + 1); if (k > i && k < j) j = k;
  }
  return src.worker.text.slice(i, j);
};
const twPmStart = src.worker.text.indexOf('const PAGE_MARKDOWN');
const twMdTwin = (path: string) => {
  const key = `"${path}": \``;
  const s0 = src.worker.text.indexOf(key, twPmStart);
  if (s0 < 0) return null;
  let j = s0 + key.length;
  while (true) { j = src.worker.text.indexOf('`', j); if (src.worker.text[j-1] !== '\\') break; j++; }
  return src.worker.text.slice(s0 + key.length, j);
};
// hand: sections deliberately hand-rendered per medium (form instructions,
// the contact block); short lines only, the prose ban still applies.
// prose: named literal-prose exceptions with a reason, each must be used or
// the run fails. The home page has none left (see the comment inside the table);
// the one exception in use is the /llms-txt-validator note.
const twConverted: Record<string, any> = {
  // The home scan result is hand-rendered as the hero's scan card (Tek-1018; a board further down
  // the page until then), not as prose. It was previously 'covered' by a mdParas() call in serveHomeHtml whose result nothing interpolated,
  // so this gate read a no-op as proof the section was rendered (2026-08-01).
  // Since Tek-357 (2026-09-06) every home section reads its prose from the twin: the scan
  // card is hero markup with no paragraph over 80 characters, and the two prose exceptions
  // (the curl demo intro and the contact lead) left with their text.
  // Since Tek-488 the home page shows the twin's own FAQ heading and renders its Markdown views
  // section, so no display alias is left (Tek-357 had two).
  '/': { fn: 'serveHomeHtml', mdOnly: ['More', 'Guides'], hand: [], prose: [] },
  '/blog':    { fn: 'serveBlogHtml',    mdOnly: [], hand: ['Browse all articles'] }, // the dated list, rendered by blogPostLinks() from META_BY_PATH (2026-09-03); since Tek-488 the twin carries the heading the page shows (round 19, G2-1/G2-2) and its count line
  '/llms-txt-validator': { fn: 'serveLlmsValidatorHtml', mdOnly: [], hand: ['How to use it'], prose: ['The two v2 discovery checks are informational'] }, // the result note repeats the twin's own sentence under the check list (Tek-358)
  '/markdown-parity-check': { fn: 'serveParityHtml', mdOnly: [], hand: [] }, // the form and the result come from parityFormHtml and parityResultHtml; every twin section renders through mdOpenSec (v3.154.0)
  '/services': { fn: 'serveServicesHtml', mdOnly: [], hand: [] },
  '/tools':   { fn: 'serveToolsHtml',   mdOnly: ['Related'] },
  '/badge':   { fn: 'serveBadgeHtml',   mdOnly: [] },
  '/contact': { fn: 'serveContactHtml', mdOnly: [] },
  '/company': { fn: 'serveCompanyHtml', mdOnly: [] },
  '/legal':   { fn: 'serveLegalHtml',   mdOnly: [] },
  // The audit product page: since the 2026-09-09 text round every rendered heading is the
  // twin's own, so no display alias is needed and the page carries no FAQ section.
  '/agent-readiness-audit': { fn: 'serveAuditHtml', mdOnly: [] },
  '/guides':  { fn: 'serveGuidesHtml',  mdOnly: [] },
};
let twcPages = 0;
for (const [path, cfg] of Object.entries(twConverted)) {
  const body = twFnBody(cfg.fn), md = twMdTwin(path);
  if (!body || !md) { bad(`${path}: converted function or twin not found`); continue; }
  const probs = [];
  let twcProseUsed = 0;
  for (const m of body.matchAll(/<p(?:\s[^>]*)?>([\s\S]*?)<\/p>/g)) {
    if (m[1].includes('${')) continue;
    const x = twHtml(m[1]);
    if (x.length < 80) continue;
    if ((cfg.prose || []).some((pre: string) => x.startsWith(pre))) { twcProseUsed++; continue; }
    probs.push('literal prose: ' + x.slice(0, 60));
  }
  if (twcProseUsed !== (cfg.prose || []).length) probs.push(`prose exceptions used ${twcProseUsed} of ${(cfg.prose || []).length}`);
  if (!body.includes(`"${path}"`)) probs.push('function never references its twin path');
  const heads = [...md.matchAll(/^## (.+)$/gm)].map((h) => h[1].trim());
  const twcSkip = [...cfg.mdOnly, ...(cfg.hand || [])];
  // G2-1/G2-2 (round 19): mdOnly and hand used to mean the same thing here, skip this
  // heading forever, so a hand-rendered section (real HTML, not an md*() call) could
  // vanish from the page with nothing red. mdOnly still means what it says: the twin
  // may carry a heading the HTML never shows. hand means the opposite: the page renders
  // it by hand, sometimes under a different literal string than the twin's own words
  // (cfg.h2 names that string when it differs; since Tek-488 no page needs one, because
  // every rendered heading is the twin's own), and that string must still be found in the source.
  const twcH2Rev = Object.fromEntries(Object.entries(cfg.h2 || {}).map(([shown, twin]) => [twin, shown]));
  for (const h of heads) {
    if (cfg.mdOnly.includes(h)) continue;
    if ((cfg.hand || []).includes(h)) {
      if (!body.includes(twcH2Rev[h] || h)) probs.push('hand-rendered heading not found in source: ' + h);
      continue;
    }
    if (!body.includes(`"${h}"`)) probs.push('twin section not rendered: ' + h);
  }
  for (const m of body.matchAll(/\bmd\w+\("([^"]+)", "([^"]+)"\)/g)) {
    if (m[1] === path && !heads.includes(m[2])) probs.push('references a section the twin lacks: ' + m[2]);
    if (m[1].startsWith('/') && m[1] !== path) probs.push("references another page's twin: " + m[1]);
  }
  for (const h of twcSkip) { if (!heads.includes(h)) probs.push('mdOnly/hand names a heading the twin lacks: ' + h); }
  twcPages++;
  check(probs.length === 0, `${path}: prose from markdown${probs.length ? ' :: ' + probs.join(' | ') : ''}`);
}
// B2-09 (round 12, batch E16). This compared the loop counter to the length of the same
// literal, so both operands came from one object and a page missing from twConverted was
// invisible to the gate. The message read as a coverage proof and proved nothing: the only
// way it could go red was a `continue` above that had already printed its own FAIL. The set
// is derived from worker.ts now, in both directions.
//
// serveGuideHtml is a named exception with a reason: it renders any guide path rather than
// one fixed path, and its twin is gated separately below (the FAQ and guide sections read
// twMdTwin for the guide pages by name). The exception list is itself checked against
// worker.ts, so a renamed renderer cannot hide inside it.
const twServeFns = [...new Set([...src.worker.text.matchAll(/function (serve\w*Html)\s*\(/g)].map((m) => m[1]))];
const twSkipFns = ['serveGuideHtml'];
const twGated = new Set(Object.values(twConverted).map((c) => c.fn));
const twUngated = twServeFns.filter((f) => !twGated.has(f) && !twSkipFns.includes(f));
const twNoRenderer = [...twGated].filter((f) => !twServeFns.includes(f));
const twSkipStale = twSkipFns.filter((f) => !twServeFns.includes(f));
check(twServeFns.length > 0 && twcPages === Object.keys(twConverted).length
  && twUngated.length === 0 && twNoRenderer.length === 0 && twSkipStale.length === 0,
  `converted gate covered ${twcPages} of ${twServeFns.length} worker.ts page renderers`
  + `${twUngated.length ? ', ungated: ' + twUngated.join(', ') : ''}`
  + `${twNoRenderer.length ? ', names no renderer: ' + twNoRenderer.join(', ') : ''}`
  + `${twSkipStale.length ? ', exception names no renderer: ' + twSkipStale.join(', ') : ''}`);
// Negative control: the extractor must read a planted paragraph as long prose.
const twPlanted = twHtml('<p>Planted twin gate self test paragraph that must read as literal prose well over the eighty character floor.</p>');
check(twPlanted.length >= 80, 'twin gate self-test: planted paragraph reads as long prose');

// --- Card checkout links. Every other surface conditions payment on a scope agreed in
// writing, and on 2026-08-02 one published post did not: it carried these three links
// under "The services, payable now" and told the reader the audit "can be paid up
// front". Nothing caught it, because a live payment link is not a claim any checker
// reads and the post is dated, which is normally the reason to leave a page alone.
// The rule this gates is the class rather than that sentence: wherever the site names
// a checkout URL, the paragraph around it has to carry the condition too.
{
  const w = src.worker.text;
  // The condition is matched as whole sentences, not as the phrase "agreed in writing".
  // The loose version passed a planted naked link, because an unrelated sentence about
  // bespoke work carries the same phrase 400 characters up the page. A gate that any
  // nearby wording can satisfy is not measuring the thing it was built for.
  const CONDITIONS = [
    'Scope is agreed in writing before any of the three is paid.',
    'completed by a person after the scope is agreed in writing',
  ];
  const WINDOW = 400;
  const naked = [];
  for (const [name, text] of [['worker.ts', w], ['README.md', src.readme.text]]) {
    for (const m of text.matchAll(/https:\/\/buy\.stripe\.com\/[A-Za-z0-9]+/g)) {
      const near = text.slice(Math.max(0, m.index - WINDOW), m.index + WINDOW);
      if (!CONDITIONS.some((c) => near.includes(c))) naked.push(name + ' ' + m[0]);
    }
  }
  const hits = [...w.matchAll(/https:\/\/buy\.stripe\.com\/[A-Za-z0-9]+/g)];
  check(hits.length > 0, 'worker.ts names at least one card checkout link');
  check(CONDITIONS.every((c) => w.includes(c)), 'both condition sentences are present to match against');
  check(naked.length === 0,
    `every checkout link sits within ${WINDOW} characters of a condition sentence${naked.length ? ' :: naked: ' + [...new Set(naked)].join(', ') : ''}`);
  const lines = w.split(/\r?\n/);
  let h = 0; while (h < lines.length && (lines[h].startsWith('//') || lines[h].trim() === '')) h++;
  const body = lines.slice(h).join('\n');
  check(h > 0 && body.length > 0 && !/^\s*\/\//.test(body), `release-log header skipped before the wording test (${h} lines)`);
  const invites = [...body.matchAll(/payable now|paid up front/gi)].map((m) => m[0]);
  check(invites.length === 0,
    `the Worker's served text carries neither "payable now" nor "paid up front"${invites.length ? ' :: ' + [...new Set(invites)].join(', ') : ''}`);
}

// --- CHANNELS, added 2026-08-16 (Tek-238), the last of round 8 section 3's open items.
// The declared VALUES other than prices were compared to nothing: facts.json owned the money and
// the category set, while the contact channels were repeated by hand across the footer, the
// JSON-LD sameAs list, the agent manifests and the profile READMEs. That is the same shape as the
// priced services drifting from four to three, only with no gate anywhere.
//
// WHAT IS CHECKED, stated narrowly. Every channel declared in facts.json.channels appears in
// worker.ts, and every sameAs entry in the JSON-LD resolves to a declared channel. It is a
// membership and cardinality check, not a per-surface map: proving that each surface names the
// right SUBSET would need each surface to declare which subset it owns, and inventing that
// declaration now would be building a schema to satisfy a gate rather than to describe the site.
// The second half is the one that earns its keep: it is what stops a seventh link appearing in
// sameAs without anyone declaring it, which is the direction this kind of list actually drifts.
{
  const CH = facts.channels || {};
  const chKeys = Object.keys(CH);
  check(chKeys.length > 0, `facts.json declares the contact channels (${chKeys.length})`);
  const missingChannels = chKeys.filter((k) => !src.worker.text.includes(CH[k]));
  check(chKeys.length > 0 && missingChannels.length === 0,
    `every declared channel appears in worker.ts${missingChannels.length ? ' :: missing ' + missingChannels.join(', ') : ''}`);
  // sameAs is the union of two declared lists, not one. The first version of this check assumed
  // every sameAs entry is a contact channel and failed on its first run against the business
  // registry and Wikidata entries, which are identity references rather than ways to reach a
  // person. That failure is the reason facts.json now carries both lists: the gate found the
  // missing distinction, and the distinction is what lets a future addition be classified.
  const ID = facts.identityRefs || {};
  const allowedUrls = new Set([...Object.values(CH), ...Object.values(ID)].filter((v) => String(v).startsWith('https://')));
  check(Object.keys(ID).length > 0, `facts.json declares the identity references (${Object.keys(ID).length})`);
  const idMissing = Object.keys(ID).filter((k) => !src.worker.text.includes(ID[k]));
  check(Object.keys(ID).length > 0 && idMissing.length === 0,
    `every declared identity reference appears in worker.ts${idMissing.length ? ' :: missing ' + idMissing.join(', ') : ''}`);
  // matchAll, not match. The first version used .match() and read only the FIRST of the five
  // sameAs blocks in worker.ts, so four fifths of the surface it claims to cover were invisible
  // to it, including the Person block on every article. An independent review found that on the
  // same day it was written, and it is the reason the count below is printed: a gate that says
  // "4 entries" when the file holds five blocks is telling you where it stopped looking.
  const sameAsBlocks = [...src.worker.text.matchAll(/"sameAs":\s*\[([\s\S]*?)\]/g)];
  const sameAs = [...new Set(sameAsBlocks.flatMap((m) => [...m[1].matchAll(/"(https:[^"]+)"/g)].map((x) => x[1])))];
  const unlisted = sameAs.filter((u) => !allowedUrls.has(u));
  check(sameAs.length > 0 && unlisted.length === 0,
    `every sameAs entry is a declared channel or identity reference (${sameAsBlocks.length} blocks, ${sameAs.length} distinct entries${unlisted.length ? ', undeclared: ' + unlisted.join(', ') : ''})`);
}

// --- VAT ID. It lived only in the ProfessionalService JSON-LD until 2026-08-02, on no
// page a person reads, while /company promises reverse charge to EU B2B buyers, who are
// exactly the people who need it. Now that it is prose on two pages it needs the same
// treatment as every other number: one owner in facts.json, and no second spelling
// anywhere. The third check is the one that matters. Asserting the value is present
// says nothing about a mistyped copy sitting beside it, which is the defect shape the
// agent-skills Business ID check found on 2026-08-01.
{
  const w = src.worker.text;
  const want = facts.vatId;
  check(typeof want === 'string' && /^FI\d{8}$/.test(want), `facts.json vatId is well formed (saw ${JSON.stringify(want)})`);
  check(w.includes(`"vatID":"${want}"`), `JSON-LD vatID == facts.json ${want}`);
  const seen = [...new Set([...w.matchAll(/\bFI\d{8}\b/g)].map((m) => m[0]))];
  check(seen.length === 1 && seen[0] === want,
    `worker.ts spells one VAT ID and it is ${want} (saw ${JSON.stringify(seen)})`);
  // The Business ID has the same shape of risk: one mistyped copy in page prose would pass every check that reads
  // another surface (audit 2026-12-03, koodi-verify-ja-faktat-09). Every NNNNNNN-N in worker.ts must be it; the floor of
  // 10 keeps the pattern from going quiet if the spelling of the ID changes on the pages.
  // The pattern also reads spaced and dashed variants (3600281 - 8, 3600281 -8, an en dash), which are not the canonical
  // spelling and so land in bidOdd (workspace audit E4, 2026-12-04).
  const bidSeen = [...w.matchAll(/(?<![\w.-])\d{7}\s?[-\u2010-\u2015\u2212]\s?\d\b/g)].map((m) => m[0]);
  const bidOdd = [...new Set(bidSeen.filter((v) => v !== facts.businessId))];
  check(bidSeen.length >= 10 && bidOdd.length === 0,
    `every 7-digit-hyphen-digit in worker.ts is the Business ID ${facts.businessId} (${bidSeen.length} read, floor 10${bidOdd.length ? '; stray ' + JSON.stringify(bidOdd) : ''})`);
  // Derivable from the business ID, so a drift between the two is the likelier error
  // than a typo in either alone.
  check(want === 'FI' + facts.businessId.replace('-', ''),
    `vatId matches businessId ${facts.businessId} with the hyphen removed`);
  const readers = ['VAT-registered, VAT ID ' + want + '.', "turva.dev's own VAT ID is " + want + '.'];
  check(readers.every((t) => w.includes(t)),
    'the VAT ID is stated in prose on /legal and /company, not only in JSON-LD');
}

// ============================================================================
// Rot gates. Round 12 package B1 (2026-08-10) found seven values that are right
// today and watched by nothing, plus one published price list that had already
// drifted. Every check below answers "would anyone notice if this stopped being
// true", not "is it true now". The finding each one closes is named.
//
// Enumerate, do not search: same length, every element a member, none matched
// twice. A search for each expected name passes a list missing one, and a length
// check alone passes a list carrying one name twice. See B1-02.
// ============================================================================
{
  const w = src.worker.text;
  const PRICED: (VerifyFactsService & { priceKey: string })[] = (facts.services || []).filter((s: VerifyFactsService) => s.priceKey);
  const euroOf = (k: string) => '€' + facts.prices[k].toLocaleString('en-US');
  // The calendar day in Helsinki, where every date in this repo is written. The UTC day made a
  // release dated today read as "in the future" between midnight and 03.00 Helsinki time, and
  // the checked dates below had the same window. Intl with a named zone gives the same answer
  // on a UTC CI runner as on the author's machine. VERIFY_NOW (an ISO instant) pins the clock,
  // so the static mutation run can prove that 00.30 Helsinki time passes and the UTC day fails.
  const nowPin = process.env.VERIFY_NOW;
  const now = nowPin ? new Date(nowPin) : new Date();
  if (Number.isNaN(now.getTime())) {
    console.error(`VERIFY_NOW is not a valid instant: ${nowPin}`);
    process.exit(2);
  }
  const today = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Europe/Helsinki', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(now);
  const days = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
  const constOf = (name: string) => (w.match(new RegExp('const ' + name + ' = "([^"]*)"')) || [])[1];
  // A missing end anchor used to slice to the end of the file, silently handing a
  // 186 kB region to a check whose name promised one constant. Anchors are data too:
  // a gate reading the wrong block is the failure mode this file exists to catch.
  const anchorFails: string[] = [];
  const region = (start: string, end?: string) => {
    const i = w.indexOf(start);
    if (i < 0) { anchorFails.push('start missing: ' + start.slice(0, 44)); return ''; }
    if (!end) return w.slice(i);
    const j = w.indexOf(end, i + start.length);
    if (j < 0) { anchorFails.push('end missing after ' + start.slice(0, 30) + ': ' + end.slice(0, 30)); return ''; }
    return w.slice(i, j);
  };
  const setSame = <T,>(label: string, found: T[], want: T[]) => {
    const seen = new Set(), dupes = [];
    for (const n of found) { if (seen.has(n)) dupes.push(n); else seen.add(n); }
    const unknown = found.filter((n) => !want.includes(n));
    const missing = want.filter((n) => !found.includes(n));
    check(want.length > 0 && found.length === want.length && !unknown.length && !dupes.length && !missing.length,
      `${label} enumerates exactly ${want.length} (saw ${found.length}: [${found.join(', ')}]`
      + `${missing.length ? ', missing: ' + missing.join(', ') : ''}`
      + `${unknown.length ? ', unknown: ' + unknown.join(', ') : ''}`
      + `${dupes.length ? ', duplicated: ' + dupes.join(', ') : ''})`);
  };
  // Every euro amount in a passage, resolved back to the service it prices. Prose
  // cannot be parsed into a list, but the amounts in it can be, and a fourth service
  // missing from a sentence changes the set.
  const euroKeys = (text: string) => (text.match(/€\d{1,3}(?:,\d{3})*/g) || [])
    .map((a) => (PRICED.find((s) => euroOf(s.priceKey) === a) || {}).priceKey || a);

  console.log('\nPublished price lists in worker.ts (B1-02)');
  // The v3.90.0 gate reads six manifests and the /services markdown. It reads no page
  // prose, no JSON-LD and no META_BY_PATH, and on 2026-08-09 the buyer guide shipped a
  // three-service price list while its own FAQ JSON-LD on the same URL listed four.
  {
    // Since v3.113.0 the Service node lives in SCHEMA_SERVICE, one constant that both the
    // home page and /services render, so the price gate reads that constant and not SCHEMA_HOME.
    const home = region('const SCHEMA_SERVICE', '\nconst SCHEMA_HOME');
    const cat = region('"hasOfferCatalog"', '\nconst SCHEMA_HOME');
    // An addOn offer (Tek-528, Y3) is nested inside its base offer and is not a catalog entry,
    // so the catalog count reads top-level offers only and the add-ons get their own check.
    const offers = [...cat.matchAll(/(?<!"addOn":)\{"@type":"Offer","name":"([^"]+)"[\s\S]*?"price":"(\d+)"/g)];
    setSame('SCHEMA_HOME OfferCatalog', offers.map((m) => m[1]), PRICED.map((s) => s.name));
    const bundled: VerifyBundled[] = Array.isArray(facts.bundledImplementation) ? facts.bundledImplementation : [];
    const addOns = [...cat.matchAll(/"addOn":\{"@type":"Offer","name":"([^"]+)"[\s\S]*?"price":"(\d+)"/g)];
    setSame('SCHEMA_SERVICE addOn offers (Tek-528)', addOns.map((m) => m[1]), bundled.map((x) => x.name));
    for (const x of bundled) {
      const m = addOns.find((a) => a[1] === x.name);
      check(!!m && m[2] === String(x.price), `SCHEMA_SERVICE addOn ${x.name} priced ${x.price} (saw ${JSON.stringify(m && m[2])})`);
      // The add-on must sit under the offer of the service it requires: the last top-level
      // offer that starts before it.
      const parentName = ((facts.services || []).find((s: VerifyFactsService) => s.id === x.requires) || {}).name;
      const under = m ? offers.filter((o) => o.index < m.index).pop() : null;
      check(!!under && under[1] === parentName, `SCHEMA_SERVICE addOn ${x.name} sits under ${parentName} (saw ${under ? under[1] : 'none'})`);
    }
    for (const s of PRICED) {
      const got = (offers.find((m) => m[1] === s.name) || [])[2];
      check(got === String(facts.prices[s.priceKey]),
        `SCHEMA_HOME Offer ${s.name} priced ${facts.prices[s.priceKey]} (saw ${JSON.stringify(got)})`);
    }
    const agg = (home.match(/"@type":"AggregateOffer"[^}]*}/) || [''])[0];
    const nums = PRICED.map((s) => facts.prices[s.priceKey]);
    // Tek-945 (REC-09): schema.org types offerCount as an Integer, so the value is a JSON number, not a string.
    check(agg.includes(`"offerCount":${PRICED.length},`), `AggregateOffer offerCount == ${PRICED.length}, written as an integer and not as a string`);
    check(agg.includes(`"lowPrice":"${Math.min(...nums)}"`), `AggregateOffer lowPrice == ${Math.min(...nums)}`);
    check(agg.includes(`"highPrice":"${Math.max(...nums)}"`), `AggregateOffer highPrice == ${Math.max(...nums)}`);
  }
  {
    // The buyer guide used to state its prices twice on one URL, in a prose section and in
    // a BUYER_FAQ answer beside it, and on 2026-08-09 the prose said three services while
    // the FAQ said four. Since v3.92.0 the page's Frequently asked section is the only home
    // and the FAQPage is derived from it, so there is one passage and it is the one a
    // reader sees. Two checks became one because one of the two homes ceased to exist.
    const md = (twMdTwin('/guides/choosing-an-agent-readiness-audit') || '').replace(/\r\n/g, '\n');
    const sec = md.split('\n## ').find((s: string) => s.startsWith('Frequently asked')) || '';
    const blocks = sec.split(/\n{2,}/).map((b: string) => b.trim()).filter(Boolean);
    const qi = blocks.indexOf('**What does an agent-readiness audit cost?**');
    check(qi > 0, 'the buyer guide carries its cost question in the twin');
    setSame('buyer guide cost answer', euroKeys(qi > 0 ? blocks[qi + 1] || '' : ''), PRICED.map((s) => s.priceKey));
  }
  {
    const acp = region('const ACP_SERVICES', '\nfunction buildAcpCheckoutSession');
    const rows = [...acp.matchAll(/^  "?([\w-]+)"?: \{ item: "([\w-]+)", name: "([^"]+)", amount: (\d+)/gm)];
    setSame('ACP_SERVICES', rows.map((m) => m[1]), PRICED.map((s) => s.priceKey));
    for (const m of rows) {
      check(m[1] === m[2], `ACP_SERVICES ${m[1]} key == item id (saw ${m[2]})`);
      check(Number(m[4]) === facts.prices[m[1]] * 100,
        `ACP_SERVICES ${m[1]} amount == ${facts.prices[m[1]] * 100} cents (saw ${m[4]})`);
    }
    // HOME_JSON is the surface the list of intentional tradeoffs points at when it says the catalogue
    // is deliberately narrower than the service set. That sentence is only true while this
    // list holds every service, and it named the wrong count for a day (B1-21).
    const home = (w.match(/const HOME_JSON = JSON\.stringify\(([\s\S]*?), null, 2\);/) || [])[1] || '{}';
    const hs: VerifyHomeEntry[] = JSON.parse(home).services || [];
    setSame('HOME_JSON services', hs.map((s) => s.name), (facts.services || []).map((s: VerifyFactsService) => s.name));
    for (const s of facts.services || []) {
      const got: VerifyHomeEntry = hs.find((x) => x.name === s.name) || {};
      check(s.priceKey ? got.price === facts.prices[s.priceKey] : got.pricing === 'on request',
        `HOME_JSON ${s.name} ${s.priceKey ? 'priced ' + facts.prices[s.priceKey] : 'stays on request'} (saw ${JSON.stringify(s.priceKey ? got.price : got.pricing)})`);
    }
  }

  console.log('\nNavigation menus (B1-15)');
  // The same eight-item menu is five independent copies, and /tools shipped in v3.34.0
  // with no menu linking it until v3.37.0 added it to all five by hand. Nothing compared
  // them. Order is part of the claim, so the sequences are compared, not the sets.
  {
    // Since Tek-355 (2026-09-06) every nav goes through navMenuHtml(lis), which renders the
    // list twice (a plain <ul> for wide screens and a <details> Menu for narrow ones). The
    // copies are now the call sites: two inline template arguments and one that
    // passes cardPageNav's generated `lis`. The invariant is unchanged, the anchor moved.
    const uls = [...w.matchAll(/\$\{navMenuHtml\((`[\s\S]*?`|lis)\)\}/g)]
      .map((m) => [...m[1].matchAll(/<li><a href="([^"]+)"/g)].map((x) => x[1]));
    const itemsSrc = (w.match(/const items = (\[\[[\s\S]*?\]\]);/) || [])[1] || '[]';
    const generated = JSON.parse(itemsSrc).map((p: string[]) => p[0]);
    const inline = uls.filter((u) => u.length > 0);
    // Four since v3.133.0 (Tek-358): /services moved onto cardPageNav with the other card pages. Three since
    // v3.316.0: the 404 page moved onto it too.
    check(uls.length === 3, `three navMenuHtml call sites in worker.ts (saw ${uls.length})`);
    check(uls.length - inline.length === 1, `exactly one nav is generated from an items array (saw ${uls.length - inline.length})`);
    const helper = region('function navMenuHtml', '\nfunction ');
    check((helper.match(/\$\{lis\}/g) || []).length === 2 && helper.includes('<details class="nv-mobile">') && helper.includes('<summary>Menu</summary>'),
      'navMenuHtml renders the list twice, once plain and once inside the <details> Menu');
    check(generated.length === 8, `cardPageNav items array has 8 entries (saw ${generated.length})`);
    const want = generated.join(' ');
    for (let i = 0; i < inline.length; i++) {
      check(inline[i].join(' ') === want,
        `inline nav ${i + 1} carries the same paths in the same order as cardPageNav (saw [${inline[i].join(', ')}])`);
    }
    // aria-current="page" is a claim that this menu item IS the page being served, and
    // /shopify-agent-storefront-check made it about /services for a screen reader until
    // 2026-08-10 (B1-13). Every cardPageNav argument must be a path the router serves.
    // Not "the path exists somewhere" but "the page passes its OWN path", which is the
    // claim aria-current="page" makes. The Shopify page passed /services for a week.
    const navCalls = [];
    // 2026-12-14: cardPageNav takes an optional second argument, the language of the nav when it differs from the page's
    // (the Finnish brief passes "en"). The pattern reads that form too, so the path argument of both calls stays checked.
    // 2026-12-14, Tek-1009 K10: an optional third argument names the menu item a page that is not itself in the menu
    // belongs under (aria-current="true"); the second may then be empty. The first argument stays checked in every form,
    // and the count below fails the run when a call falls outside the pattern, so no call drops out of the check unseen.
    for (const m of w.matchAll(/cardPageNav\("([^"]*)"(?:, "([a-z-]*)")?(?:, "([^"]*)")?\)/g)) {
      const head = w.lastIndexOf('\nfunction ', m.index);
      const upto = w.slice(head, m.index);
      navCalls.push({ arg: m[1], parent: m[3], fn: (upto.match(/^\nfunction (\w+)/) || [])[1] || '?', page: (upto.match(/buildMetaBlock\("([^"]*)"/) || [])[1] });
    }
    const rawNavCalls = (w.match(/cardPageNav\("/g) || []).length;
    check(navCalls.length === rawNavCalls, `the nav check reads every cardPageNav call (${navCalls.length} of ${rawNavCalls})`);
    const wrongParent = navCalls.filter((c) => c.parent !== undefined && (!generated.includes(c.parent) || c.parent === c.arg || generated.includes(c.arg)));
    check(wrongParent.length === 0,
      `a cardPageNav parent is a menu item of a page that is not itself one (${wrongParent.length ? wrongParent.map((c) => `${c.fn} ${c.arg} under ${c.parent}`).join(', ') : 'none wrong'})`);
    // 2026-08-24, Tek-269. briefHtmlPage is the first page that does NOT belong in the menu:
    // it serves /brief/<id>, which is not in the nav menu and must not be, because the
    // page belongs to one client and is not public. Its correct value is empty, so that no
    // menu item gets aria-current="page". The condition is NOT loosened to "empty is
    // always fine", because then a page that merely forgets its own path would pass. The
    // exception is named per function, and the separate condition below fails the run if the
    // named function disappears, so the exception cannot outlive a rename.
    // serve404 is the second (v3.316.0): an address that does not exist is no menu item.
    const NAV_EXEMPT = new Set(['briefHtmlPage', 'serve404']);
    for (const fnName of NAV_EXEMPT) {
      check(navCalls.some((c) => c.fn === fnName),
        `cardPageNav exception ${fnName} still exists (a rename must not keep the exception alive)`);
    }
    const wrongNav = navCalls.filter((c) => (NAV_EXEMPT.has(c.fn) ? c.arg !== '' : c.page !== c.arg));
    check(navCalls.length > 0 && wrongNav.length === 0,
      `every cardPageNav call passes the path its own page serves (${navCalls.length} calls`
      + `${wrongNav.length ? ' :: ' + wrongNav.map((c) => `${c.fn} serves ${c.page} but passes ${c.arg}`).join(', ') : ''})`);
  }

  console.log('\nHand-maintained dates (B1-16)');
  // The sitemap date, and two dates that turn into a false claim by the calendar passing
  // rather than by anyone editing them. SITEMAP_LASTMOD says when a non-blog page last changed,
  // so a new post leaves it alone: /blog and /blog/<slug> read their own dates in sitemapLastmodOf.
  // It is deliberately not compared with the newest post date, because that check moved the date
  // of every non-blog page with each new post. No check here can tell that a page changed.
  {
    const lastmod = constOf('SITEMAP_LASTMOD');
    const released = (facts.released || {}).site;
    check(!!released && days(released, today) >= 0, `facts.json released.site ${released} is not in the future`);
    check(lastmod === released, `SITEMAP_LASTMOD == facts.json released.site ${released} (saw ${lastmod})`);
    const pvu = constOf('PRICE_VALID_UNTIL');
    check(days(today, pvu) > 30, `PRICE_VALID_UNTIL ${pvu} is more than 30 days away (Google reads a past one as a withdrawn offer)`);
    // The same date is typed by hand in the prose of the price cards and the services page
    // ("Price valid until 2026-12-31."), while the constant above feeds only the structured data.
    // A bump that moves one and not the other leaves the served prose and the JSON-LD on two
    // dates with every other gate green. Every prose date has to equal the constant, so the bump
    // fails here until the constant and all the prose lines move together.
    const proseDates = [...w.matchAll(/valid until (\d{4}-\d{2}-\d{2})/gi)].map((m) => m[1]);
    const proseOtherForm = (w.match(/valid until (?!\d{4}-\d{2}-\d{2})\d/gi) || []).length;
    const proseStray = proseDates.filter((d) => d !== pvu);
    check(proseDates.length >= 5 && proseStray.length === 0 && proseOtherForm === 0,
      `every "valid until <date>" in worker.ts equals PRICE_VALID_UNTIL ${pvu} (${proseDates.length} read, at least 5 expected)`
      + (proseStray.length ? ` :: differing: ${[...new Set(proseStray)].join(', ')}; the constant and every prose date have to move together` : '')
      + (proseOtherForm ? ` :: ${proseOtherForm} date(s) not written as YYYY-MM-DD` : ''));
    const exp = (w.match(/\nExpires: (\S+)/) || [])[1] || '';
    const expDay = exp.slice(0, 10);
    check(days(today, expDay) > 30 && days(today, expDay) <= 366,
      `security.txt Expires ${expDay} is 31 to 366 days out, per RFC 9116 (saw ${days(today, expDay)} days)`);
  }

  console.log('\nMarkdown the renderer drops silently (B1-18)');
  // markdownToHtml knows ##, ### (since v3.133.0, Tek-358), paragraphs, "- " lists, tables
  // and four-space code. A numbered list or a wrapped list item renders as literal markup on a
  // published page, and node --check, node --test and this file all stay green. A fence is a
  // different case: since v3.164.0 the renderer turns a closed fence into a code block, for the
  // briefs, and a fence that never closes stays literal text. A site twin uses none (0 of 86
  // twins on 2026-11-04), so one is banned here whichever way it renders, and the pattern reads
  // every opener mdFenceOpen in worker.ts reads: three or more backticks or tildes, up to three
  // spaces in. A twin is read here as source text, where every backtick inside the template
  // literal is written \` , so the backtick form of the pattern allows the backslash; a bare
  // three-backtick pattern can never match source text. The pattern also flags a backtick
  // fence whose info string holds a backtick, which mdFenceOpen refuses; that over-reach is
  // deliberate. The card pages were skipped by name until Tek-489 (2026-09-26): their "- " lists reach
  // the same markdownToHtml through the card renderers, so a wrapped item vanishes there too. A headed
  // checklist ("Label:" or "### Label" over "- " items), which mdSecBodyHtml reads and
  // whose continuation line they join to its item, does not open with "- " and is not flagged.
  {
    const cards = new Set(Object.keys(twConverted));
    const keys = [...w.slice(twPmStart).matchAll(/\n  "(\/[^"]*)": `/g)].map((m) => m[1]);
    check(keys.length > 20, `PAGE_MARKDOWN twins found (${keys.length})`);
    const cardKeys = keys.filter((k) => cards.has(k));
    check(cardKeys.length >= 10, `the dropped-construct check reads the card pages too, ${cardKeys.length} of ${keys.length} twins (Tek-489)`);
    const droppedShapes = (md: string): string[] => {
      const out: string[] = [];
      const blockquote = md.split('\n').find((l: string) => /^ {0,3}>/.test(l));
      if (blockquote) out.push('blockquote line (' + blockquote.trim().slice(0, 40) + ')');
      const deepHeading = md.split('\n').find((l: string) => /^ {0,3}#{4,}\s/.test(l));
      if (deepHeading) out.push('heading deeper than ### (' + deepHeading.trim().slice(0, 40) + ')');
      for (const block of md.split(/\n{2,}/)) {
        const bl = block.split('\n').filter((l: string) => l.trim() !== '');
        if (bl.length > 1 && !/^(- |#|\||\d+\. )/.test(bl[0]) && !/:\s*$/.test(bl[0]) && bl.slice(1).some((l: string) => /^- /.test(l))) {
          out.push('prose followed by a list in one block (' + bl[0].trim().slice(0, 40) + ')');
        }
      }
      const noCode = md.replace(/\\`[^`\n]*\\`/g, '').replace(/`[^`\n]*`/g, '');
      const italic = /(?<![*\w\\])\*(?![\s*])[^*\n]*[^\s*\\]\*(?![*\w])/.exec(noCode);
      if (italic) out.push('single-asterisk italics (' + italic[0].slice(0, 40) + ')');
      return out;
    };
    // Controls: each new shape is caught on a synthetic twin, and the shapes the renderer reads are not flagged.
    check(droppedShapes('> quoted').length === 1 && droppedShapes('#### deep').length === 1
        && droppedShapes('Intro line\n- one\n- two').length === 1 && droppedShapes('Some *slanted* word').length === 1,
      'markdown-drop self-test: a blockquote, a #### heading, prose over a list and single-asterisk italics are each caught');
    check(droppedShapes('## H\n\nPlain **bold** and `a * b * c` code.\n\n- one\n- two\n\nLabel:\n- a\n- b\n\n### Head\n- a\n\n| a | b |\n| - | - |\n| 1 | 2 |').length === 0,
      'markdown-drop self-test: bold, inline code with asterisks, a "Label:" checklist, a headed list and a table are not flagged');
    const probs = [];
    for (const k of keys) {
      const md = (twMdTwin(k) || '').replace(/\r\n/g, '\n');
      if (/^\d+\. /m.test(md)) probs.push(k + ': numbered list');
      if (/^ {0,3}((?:\\?`){3,}|~{3,})/m.test(md)) probs.push(k + ': fenced code block');
      // Added 2026-12-04 (audit koodi-worker-4-003). Four more shapes the renderer does not read: a line that starts with
      // ">" (rendered as a paragraph with a literal greater-than sign), a heading deeper than ###, a block that opens with
      // prose and then has "- " lines (rendered as one paragraph), and single-asterisk italics (renderInline knows only
      // bold and code). A block that opens with a heading line, a "Label:" line or a table row is the headed checklist and
      // table shape the renderer does read, so it is not flagged.
      for (const s of droppedShapes(md)) probs.push(k + ': ' + s);
      for (const block of md.split(/\n{2,}/)) {
        const lines = block.split('\n').filter((l: string) => l.trim() !== '');
        if (lines.length > 1 && /^- /.test(lines[0]) && lines.some((l: string) => !/^- /.test(l))) {
          probs.push(k + ': wrapped list item (' + lines.find((l: string) => !/^- /.test(l)).trim().slice(0, 40) + ')');
        }
      }
    }
    check(probs.length === 0, `no twin rendered by markdownToHtml uses a construct it drops${probs.length ? ' :: ' + probs.join(' | ') : ''}`);
    // And the FAQ half: mdFaqBlocks now throws on an answerless question, which is a
    // build failure at request time. This names the page before a deploy can.
    const empties = [];
    for (const k of keys) {
      const md = (twMdTwin(k) || '').replace(/\r\n/g, '\n');
      const sec = md.split('\n## ').find((s: string) => s.startsWith('Frequently asked'));
      if (!sec) continue;
      const blocks = sec.split('\n\n').slice(1).map((b: string) => b.trim()).filter(Boolean);
      for (let i = 0; i < blocks.length; i++) {
        const q = blocks[i].match(/^\*\*(.+?)\*\*$/s);
        if (q && (i + 1 >= blocks.length || /^\*\*(.+?)\*\*$/s.test(blocks[i + 1]))) empties.push(k + ': ' + q[1].slice(0, 40));
      }
    }
    check(empties.length === 0, `every published FAQ question is followed by an answer${empties.length ? ' :: ' + empties.join(' | ') : ''}`);
  }

  console.log('\nFAQ, one home per page (B1-03)');
  // Nineteen pages published a FAQPage whose questions appeared on no page in any form, so
  // a crawler read a question and answer a reader could not see. Finding that needs an
  // enumeration rather than a search, and in both directions: the twins that carry a
  // Frequently asked section and the pages that publish a FAQPage are the same set, and
  // every published pair is read from its own twin rather than typed beside it. Run against
  // the tree before v3.92.0 this section fails, which is the reason it is written this way.
  {
    // A lone trailing CR survives a \r\n replace here, because region() ends on the \n.
    const gpf = region('const GUIDE_PAGE_FAQ = {', '\n};').replace(/\r/g, '');
    const rows = [...gpf.matchAll(/\n  "([^"]+)": mdFaqBlocks\("([^"]+)", "Frequently asked"\)\.pairs,/g)];
    const crossed = rows.filter((m) => m[1] !== m[2]).map((m) => `${m[1]} reads ${m[2]}`);
    check(rows.length > 0 && crossed.length === 0,
      `every GUIDE_PAGE_FAQ entry reads its own twin (${rows.length} entries)${crossed.length ? ' :: ' + crossed.join(', ') : ''}`);
    // A pair typed here rather than in the twin is the whole defect, so the shape is banned
    // rather than counted: the block may hold nothing but the derivation lines.
    const strays = gpf.split('\n').slice(1)
      .filter((l: string) => l.trim() && !/^  "[^"]+": mdFaqBlocks\("[^"]+", "Frequently asked"\)\.pairs,$/.test(l));
    check(strays.length === 0,
      `GUIDE_PAGE_FAQ holds no FAQ typed beside the twin${strays.length ? ' :: ' + strays[0].trim().slice(0, 60) : ''}`);
    check(!/\b(?:var|let|const) BUYER_FAQ\b/.test(w), 'no page keeps a second FAQ home beside its twin (BUYER_FAQ is gone)');

    const twinKeys = [...w.slice(twPmStart).matchAll(/\n  "(\/[^"]*)": `/g)].map((m) => m[1]);
    const hasFaq = (p: string) => /\n## Frequently asked\n/.test((twMdTwin(p) || '').replace(/\r\n/g, '\n'));
    const faqTwins = twinKeys.filter(hasFaq);
    // mdSection reads the first section of a given name, so a twin with two of them
    // publishes one and renders the other as loose prose, and every count above still
    // agrees with itself. A mutation test went green on exactly that (2026-08-10).
    const twice = twinKeys.filter((p) => ((twMdTwin(p) || '').replace(/\r\n/g, '\n').match(/\n## Frequently asked\n/g) || []).length > 1);
    check(twice.length === 0, `no twin carries the section twice${twice.length ? ' :: ' + twice.join(', ') : ''}`);
    // A card page builds its FAQ by name. Every other twin carrying a section is a guide,
    // rendered by the one generic path in serveGuideHtml, so the two lists together are
    // every page that can publish one.
    // mdFaqSec is the open-section form of the card since v3.133.0 (Tek-358); it reads the
    // same mdFaqRows and is counted the same way.
    const byName = [...new Set([...w.matchAll(/\bmdFaq(?:Card|Rows|Sec)\("([^"]+)", "Frequently asked"(?:, [^)]*)?\)/g)].map((m) => m[1]))];
    setSame('FAQ rendered by name vs card pages carrying a section', byName, Object.keys(twConverted).filter(hasFaq));
    setSame('twins with a Frequently asked section vs pages publishing a FAQPage',
      faqTwins, [...new Set([...rows.map((m) => m[1]), ...byName])]);

    const gfn = twFnBody('serveGuideHtml') || '';
    check(gfn.includes('const faqHead = "\\n## Frequently asked\\n";') && gfn.includes('mdFaqCard(pathname, "Frequently asked")'),
      'serveGuideHtml renders the section as a card for any guide twin that carries one');
    check(gfn.includes('markdownToHtml(md.slice(0, faqAt))') && gfn.includes('markdownToHtml(md.slice(faqEnd))'),
      'serveGuideHtml renders the article around the card, so a question is not published twice');
    // Historical count only, corrected 2026-09-02 (round 14, R2b14-4). This comment said
    // "27 of the 46 pages" and both numbers had already gone stale by round 13 (K13-V3,
    // 2026-08-20) as the guide and blog set grew past the tree it was written against. The
    // real counts are computed below from the same twinKeys/twConverted/hasFaq values this
    // block already reads and are printed in the check message instead of hand-typed, so
    // growth cannot reproduce the defect this replaces: the rule itself (guarded above) was
    // never wrong, only its own description of how many pages it applies to.
    const cardPagePaths = new Set(Object.keys(twConverted));
    const guideServedPaths = twinKeys.filter((p) => !cardPagePaths.has(p));
    const guideNoCardPaths = guideServedPaths.filter((p) => !hasFaq(p));
    check(gfn.includes('${faqAt === -1 ? "" : SCARD_CSS + "\\n" + FAQ_CSS + "\\n"}'),
      `the guide template serves the card styles only to the pages that render a card `
      + `(${guideNoCardPaths.length} of ${guideServedPaths.length} pages this template serves render no card, counted from disk, not written by hand)`);
    faqPaths.push(...faqTwins);
  }

  console.log('\nBlog index, three homes (B1-19)');
  // LLMS_TXT, the /blog twin and META_BY_PATH each carry the post list. The twin's
  // "## " headings are not empty (it carries two today, Start with the research and
  // Browse all articles, round 19 G2-P4), so this is not a comparison against nothing; it is
  // still needed because it checks the DATED list, which the heading comparison above
  // does not read.
  {
    const llms = region('const LLMS_TXT', '\nconst AUTH_MD');
    // The .md suffix arrived with llms.txt v2 (2026-08-24): the file's links point at the
    // markdown twin of each page now. The gate compares PATHS, so the suffix is optional in
    // the pattern and never part of the captured path. Without this the regex matched zero
    // links and the gate would have passed on two empty sets.
    const a = [...llms.matchAll(/\n- \[[^\]]*\]\(https:\/\/turva\.dev(\/blog\/[a-z0-9-]+)(?:\.md)?\)/g)].map((m) => m[1]);
    const twin = (twMdTwin('/blog') || '').replace(/\r\n/g, '\n');
    const b = [...twin.matchAll(/\n- \[[^\]]*\]\((\/blog\/[a-z0-9-]+)\)\.? (\d{4}-\d{2}-\d{2})\./g)];
    const meta = [...w.slice(w.indexOf('const META_BY_PATH')).matchAll(/\n  "(\/blog\/[a-z0-9-]+)": \{/g)].map((m) => m[1]);
    setSame('LLMS_TXT blog list vs META_BY_PATH', a, meta);
    setSame('/blog twin list vs META_BY_PATH', b.map((m) => m[1]), meta);
    const wrong = b.filter((m) => !w.includes(`"${m[1]}": {`) || !region(`  "${m[1]}": {`, '\n  },').includes(`date: "${m[2]}"`));
    check(b.length > 0 && wrong.length === 0,
      `every /blog index date matches META_BY_PATH${wrong.length ? ' :: ' + wrong.map((m) => m[1] + ' says ' + m[2]).join(', ') : ''}`);
    // A title that ends in . ? or ! takes no separator period before the date and every other title
    // takes one, so no line reads two sentence ends or none. Three lines read "card.. 2026-08-22."
    // once the link syntax was gone until 2026-09-26 (ChatGPT retest, Tek-487).
    const punctOff = [...twin.matchAll(/\n- \[([^\]]*)\]\((\/blog\/[a-z0-9-]+)\)(\.?) \d{4}-\d{2}-\d{2}\./g)]
      .filter((m) => /[.?!]$/.test(m[1]) === (m[3] === '.')).map((m) => m[2]);
    check(b.length > 0 && punctOff.length === 0,
      `every /blog twin line ends its title once before the date${punctOff.length ? ' :: ' + punctOff.join(', ') : ''}`);
    // Tek-488 round 2: after the date each row carries the kind and the one-sentence summary from
    // META_BY_PATH, the sentence the /blog card shows, so the card and the row read as the same
    // list item in the parity check. A new post whose row stops at the date fails here: the
    // pattern takes every dated row, the tail after the date included when it is empty, and the
    // count must equal the dated rows read above. A JS string value may carry an escaped quote.
    const metaStr = (r: string, key: string) => { const v = (r.match(new RegExp('\\n    ' + key + ': "((?:\\\\.|[^"\\\\])*)"')) || [])[1]; return v === undefined ? undefined : v.replace(/\\(.)/g, '$1'); };
    const rows = [...twin.matchAll(/\n- \[[^\]]*\]\((\/blog\/[a-z0-9-]+)\)\.? \d{4}-\d{2}-\d{2}\.([^\n]*)/g)];
    const rowOff = rows.filter((m) => {
      const r = region(`  "${m[1]}": {`, '\n  },');
      const kind = metaStr(r, 'kind');
      const desc = metaStr(r, 'description');
      return !kind || !desc || m[2] !== ' ' + kind + '. ' + desc;
    }).map((m) => m[1]);
    check(b.length > 0 && rows.length === b.length && rowOff.length === 0,
      `every /blog twin line carries its card's kind and summary from META_BY_PATH (Tek-488)${rowOff.length ? ' :: ' + rowOff.join(', ') : ''}`);
    // Tek-364: META_BY_PATH title carries the heading the page itself carries, and a short titleTag
    // goes to the <title> element only, so the /blog card, og:title and the feed say what the H1 says.
    // One post carried a shortened title and no titleTag until 2026-09-26, and its card read
    // differently from its H1 (ChatGPT retest, Tek-487).
    const titleOff = meta.filter((p) => {
      const title = (region(`  "${p}": {`, '\n  },').match(/\n    title: "([^"]*)"/) || [])[1];
      const h1 = ((twMdTwin(p) || '').match(/^# (.+)$/m) || [])[1];
      return !title || !h1 || title.replace(/ [|\u00B7] turva\.dev$/, '') !== h1.trim();
    });
    check(meta.length > 20 && titleOff.length === 0,
      `every blog post's META_BY_PATH title is its H1, ${meta.length} posts (Tek-364)${titleOff.length ? ' :: ' + titleOff.join(', ') : ''}`);
    // Tek-947: a blog post dated BLOG_FAQ_FROM or later carries a Frequently asked section with at least three
    // question and answer pairs in its markdown twin. Two posts of late November shipped without one because the
    // publishing procedure called the section optional (Tek-945, REC-21b). Older posts are left out by decision
    // (2026-12-02), so the date is the boundary and not a grandfather list. A pair is counted the way the
    // answerless-question check above reads the section: a bold paragraph followed by a paragraph that is not bold.
    // The register in GUIDE_PAGE_FAQ is checked by the one-home block, which fails a twin whose section has no entry.
    const BLOG_FAQ_FROM = '2026-12-03';
    const faqPairCount = (md: string): number => {
      const sec = md.replace(/\r\n/g, '\n').split('\n## ').find((s: string) => s.startsWith('Frequently asked\n'));
      if (!sec) return 0;
      const blocks = sec.split('\n\n').slice(1).map((b: string) => b.trim()).filter(Boolean);
      let n = 0;
      for (let i = 0; i + 1 < blocks.length; i++) {
        if (/^\*\*(.+?)\*\*$/s.test(blocks[i]) && !/^\*\*(.+?)\*\*$/s.test(blocks[i + 1])) { n++; i++; }
      }
      return n;
    };
    const faqFixture = (pairs: number) => '# T\n\nBody.\n\n## Frequently asked\n\n'
      + Array.from({ length: pairs }, (_, i) => `**Question ${i}?**\n\nAnswer ${i}.`).join('\n\n') + '\n\n## Related\n\n- [x](/x)\n';
    check(faqPairCount(faqFixture(3)) === 3 && faqPairCount(faqFixture(2)) === 2 && faqPairCount('# T\n\nBody.\n\n## Related\n') === 0
      && faqPairCount('# T\n\n## Frequently asked\n\n**Q1?**\n\n**Q2?**\n\nA2.\n\n**Q3?**\n\nA3.\n') === 2,
      'blog FAQ pair count self-test: three pairs count 3, two count 2, no section 0, an answerless question is no pair (Tek-947)');
    const faqDue = meta.filter((p) => ((region(`  "${p}": {`, '\n  },').match(/\n    date: "(\d{4}-\d{2}-\d{2})"/) || [])[1] || '') >= BLOG_FAQ_FROM);
    const faqShort = faqDue.filter((p) => faqPairCount(twMdTwin(p) || '') < 3).map((p) => `${p} (${faqPairCount(twMdTwin(p) || '')} pairs)`);
    check(faqShort.length === 0,
      `every blog post dated ${BLOG_FAQ_FROM} or later carries a Frequently asked section with at least three question and answer pairs, ${faqDue.length} such posts (Tek-947)`
      + (faqShort.length ? ` :: ${faqShort.join(', ')}; add the section before ## Related and register the path in GUIDE_PAGE_FAQ (skill julkaisu, step 8)` : ''));
    // Every hidden attribute on the card pages hides for real. A class that sets its own display
    // beats the browser's rule for [hidden] (.post until v3.148.0, .copy-btn until v3.176.0), so the
    // card-page CSS carries one global rule with !important instead of an override per class (Tek-487).
    check(/(^|\n)\[hidden\]\{display:none !important;\}\r?\n/.test(region('const CARDPAGE_CSS = `', '`;')),
      'CARDPAGE_CSS carries the global [hidden]{display:none !important} rule (Tek-487)');
  }

  console.log('\nOne site order (2026-09-04, Tek-336)');
  // Round 17 found the blog ahead of the home page in llms-full.txt, the pricing on line 78
  // of llms.txt and five guide lists in five different orders. The order now has one home,
  // PRIMARY_PATHS + AUX_PATHS + the /guides twin + META_BY_PATH dates in worker.ts
  // (siteRank), and this block reads every hand-written list against it. What the code
  // computes (sitemap.xml, llms-full.txt) is checked at runtime in test/routes.test.ts.
  {
    const primary = [...(region('const PRIMARY_PATHS = [', '];').matchAll(/"([^"]+)"/g))].map((m) => m[1]);
    const aux = [...(region('const AUX_PATHS = [', '];').matchAll(/"([^"]+)"/g))].map((m) => m[1]);
    check(primary.length >= 8 && primary[0] === '/' && primary.indexOf('/tools') < primary.indexOf('/company') && aux.length >= 2,
      `PRIMARY_PATHS parsed from worker.ts (${primary.length}: ${primary.join(' ')}) and AUX_PATHS (${aux.join(' ')})`);
    const seqSame = (label: string, found: string[], want: string[]) => {
      let firstDiff = -1;
      for (let i = 0; i < Math.max(found.length, want.length); i++) { if (found[i] !== want[i]) { firstDiff = i; break; } }
      check(want.length > 0 && firstDiff === -1,
        `${label} follows the one site order (${want.length})${firstDiff === -1 ? '' : ' :: first difference at ' + (firstDiff + 1) + ': saw ' + (found[firstDiff] || '(end)') + ', want ' + (want[firstDiff] || '(end)')}`);
    };
    const links = (text: string, re: RegExp) => [...text.matchAll(re)].map((m) => m[1]);
    const section = (text: string, head: string) => { const i = text.indexOf('\n## ' + head + '\n'); if (i < 0) return ''; const j = text.indexOf('\n## ', i + 4); return text.slice(i, j < 0 ? undefined : j); };
    const llms = region('const LLMS_TXT', '\nconst AUTH_MD').replace(/\r\n/g, '\n');
    // 1. the guides: the /guides twin is the source, read in link order
    const guidesTwin = (twMdTwin('/guides') || '').replace(/\r\n/g, '\n');
    const guideWant = links(guidesTwin, /\]\(https:\/\/turva\.dev(\/guides\/[a-z0-9-]+)\)/g);
    check(guideWant.length >= 20 && guideWant[0] === '/guides/agent-readiness-audit' && guideWant[1] === '/guides/choosing-an-agent-readiness-audit',
      `/guides twin lists ${guideWant.length} guides, the two buyer guides first`);
    // Tek-488 round 2: every guide in the /guides twin is a ### heading that links it, with the
    // guide's META_BY_PATH description as the paragraph under it, the heading and the sentence its
    // card shows. A guide link anywhere else in the twin fails, so a plain list row cannot return.
    const gHeads = [...guidesTwin.matchAll(/\n### \[[^\]]+\]\((?:https:\/\/turva\.dev)?(\/guides\/[a-z0-9-]+)\)\n\n([^\n]*)/g)];
    const gLinks = (guidesTwin.match(/\]\((?:https:\/\/turva\.dev)?\/guides\/[a-z0-9-]+\)/g) || []).length;
    const metaStr = (r: string, key: string) => { const v = (r.match(new RegExp('\\n    ' + key + ': "((?:\\\\.|[^"\\\\])*)"')) || [])[1]; return v === undefined ? undefined : v.replace(/\\(.)/g, '$1'); };
    const gOff = gHeads.filter((m) => (metaStr(region(`  "${m[1]}": {`, '\n  },'), 'description') || '') !== m[2]).map((m) => m[1]);
    check(gHeads.length >= 20 && gHeads.length === gLinks && gOff.length === 0,
      `every /guides twin guide is a ### heading with its META_BY_PATH description under it, ${gHeads.length} of ${gLinks} guide links (Tek-488)${gOff.length ? ' :: ' + gOff.join(', ') : ''}`);
    seqSame('LLMS_TXT Guides section', links(section(llms, 'Guides'), /\n- \[[^\]]*\]\(https:\/\/turva\.dev(\/guides\/[a-z0-9-]+)\.md\)/g), guideWant);
    seqSame('home twin Guides section', links(section((twMdTwin('/') || '').replace(/\r\n/g, '\n'), 'Guides'), /\n- \[[^\]]*\]\(https:\/\/turva\.dev(\/guides\/[a-z0-9-]+)\)/g), guideWant);
    // 2. the primary pages in llms.txt: one Services block, tools before company, badge last, no Tools section after the blog
    seqSame('LLMS_TXT Services section', links(section(llms, 'Services'), /\n- \[[^\]]*\]\(https:\/\/turva\.dev(\/[a-z0-9-]+)\.md\)/g), primary.slice(1).concat(['/badge']));
    check(!llms.includes('\n## Tools\n'), 'LLMS_TXT has no Tools section behind the blog (the tool pages sit in the Services block)');
    // 3. the blog, newest first everywhere: META_BY_PATH keys, PAGE_MARKDOWN keys, LLMS_TXT, the /blog twin, SITEMAP_ENTRIES
    const metaKeys = [...w.slice(w.indexOf('const META_BY_PATH')).matchAll(/\n  "(\/blog\/[a-z0-9-]+)": \{/g)].map((m) => m[1]);
    const dateOf = (p: string) => (region(`  "${p}": {`, '\n  },').match(/date: "(\d{4}-\d{2}-\d{2})"/) || [])[1] || '';
    const pmKeys = [...w.slice(w.indexOf('const PAGE_MARKDOWN'), w.indexOf('const META_BY_PATH')).matchAll(/\n  "(\/blog\/[a-z0-9-]+)": `/g)].map((m) => m[1]);
    const blogWant = pmKeys.map((p, i) => ({ p, i, d: dateOf(p) })).sort((a, b) => b.d.localeCompare(a.d) || a.i - b.i).map((x) => x.p);
    check(blogWant.length > 20 && blogWant.every((p) => dateOf(p)), `blog order derived from PAGE_MARKDOWN keys and META_BY_PATH dates (${blogWant.length}, newest ${blogWant[0]})`);
    seqSame('PAGE_MARKDOWN blog keys', pmKeys, blogWant);
    seqSame('META_BY_PATH blog keys', metaKeys, blogWant);
    seqSame('LLMS_TXT Blog section', links(section(llms, 'Blog'), /\n- \[[^\]]*\]\(https:\/\/turva\.dev(\/blog\/[a-z0-9-]+)\.md\)/g), blogWant);
    // Tek-945 (REC-13b): every page link in llms.txt carries the page's META_BY_PATH description after a colon. The
    // description has one home, META_BY_PATH, and llms.txt is a signed copy of it, so a changed description changes a
    // signed byte. Read from the META_BY_PATH entry of that path only, never from a region found elsewhere in the file.
    {
      const metaAt = w.indexOf('const META_BY_PATH');
      const metaEntry = (p: string) => {
        const i = w.indexOf(`\n  "${p}": {`, metaAt);
        if (i < 0) return '';
        const j = w.indexOf('\n  "/', i + 5);
        return w.slice(i, j < 0 ? undefined : j);
      };
      // The Agent endpoints section is the last one and lists machine documents as bare links, "- [Name](url)" with no description
      // (Tek-1016, K24): auth.md in it is no page of META_BY_PATH, so the description rule reads only what stands before it.
      const llmsPages = llms.split('\n## Agent endpoints\n')[0]!;
      const llmsPageLinks = [...llmsPages.matchAll(/\n- \[[^\]]*\]\(https:\/\/turva\.dev(\/[a-z0-9\/-]*)\.md\)([^\n]*)/g)];
      const llmsOff = llmsPageLinks.filter((m) => {
        const want = metaStr(metaEntry(m[1]), 'description');
        return want === undefined || m[2] !== ': ' + want;
      }).map((m) => m[1]);
      check(llmsPageLinks.length >= 80 && llmsOff.length === 0,
        `every page link in LLMS_TXT is followed by ": " and the page's META_BY_PATH description as it stands, ${llmsPageLinks.length} links`
        + (llmsOff.length ? ` :: differing: ${llmsOff.join(', ')}; copy the description of that META_BY_PATH entry into the llms.txt line (the entry is the one home) and re-sign llms.txt` : ''));
    }
    seqSame('/blog twin Browse all articles', links((twMdTwin('/blog') || '').replace(/\r\n/g, '\n'), /\n- \[[^\]]*\]\((\/blog\/[a-z0-9-]+)\)\.? \d{4}-\d{2}-\d{2}\./g), blogWant);
    // Tek-488: the twin states the count the page shows over the list, so a new post that adds
    // its row without raising the count, or the reverse, fails here.
    {
      const bt = (twMdTwin('/blog') || '').replace(/\r\n/g, '\n');
      const cnt = (bt.match(/\n## Browse all articles\n\n(\d+) articles?\.\n/) || [])[1];
      check(cnt !== undefined && Number(cnt) === blogWant.length,
        `/blog twin count line under Browse all articles says ${cnt} and the list carries ${blogWant.length} posts`);
    }
    const smRows = [...region('const SITEMAP_ENTRIES = [', '\n];').matchAll(/\["([^"]+)"/g)].map((m) => m[1]);
    seqSame('SITEMAP_ENTRIES blog rows (the literal; sitemap.xml sorts by siteRank at runtime and is checked in routes.test.ts)', smRows.filter((p) => p.startsWith('/blog/')), blogWant);
    seqSame('SITEMAP_ENTRIES guide rows (the literal)', smRows.filter((p) => p.startsWith('/guides/')), guideWant);
    seqSame('SITEMAP_ENTRIES primary and auxiliary rows (the literal)', smRows.filter((p) => primary.includes(p) || aux.includes(p)), primary.concat(aux));
    // 4. the service lists: facts.json services is the order, and the two ACP homes and the two skills homes agree
    const priced = (facts.services || []).filter((s: { priceKey: string | null }) => s.priceKey).map((s: { id: string }) => s.id);
    seqSame('ACP_SERVICES keys', [...region('const ACP_SERVICES = {', '\n};').matchAll(/\n  "?([a-z-]+)"?: \{ item:/g)].map((m) => m[1]), priced);
    seqSame('ACP_INDEX_JSON items', [...((region('const ACP_INDEX_JSON', '\n}, null, 2);').match(/"items": \[([^\]]*)\]/) || ['', ''])[1].matchAll(/"([a-z-]+)"/g))].map((m) => m[1]), priced);
    const a2aSkills = [...region('const A2A_AGENT_CARD', '\n}, null, 2);').matchAll(/\n      "id": "([a-z-]+)"/g)].map((m) => m[1]);
    seqSame('SKILLS (agent-skills index) vs the A2A card skills', [...region('const SKILLS = [', '\n];').matchAll(/name: "([a-z-]+)"/g)].map((m) => m[1]), a2aSkills);
    check(a2aSkills[0] === 'services', `the first skill on the A2A card is services (saw ${a2aSkills[0]})`);
    // 5. every converted page renders its sections in the twin's order. Read from the card
    // calls (md*Card render their own h2) and the literal <h2> tags; mdLists and mdParas
    // are data helpers called before the markup and say nothing about order (the class of defect
    // round 17 found on the home page: FAQ before Contact in HTML, Contact before FAQ in the twin)
    const H2_ALIAS: Record<string, string> = { 'Contact me': 'Contact' };
    for (const [path, cfg] of Object.entries(twConverted)) {
      const body = twFnBody(cfg.fn), md = twMdTwin(path);
      if (!body || !md) continue;
      const heads = [...md.matchAll(/^## (.+)$/gm)].map((h) => h[1].trim());
      const seen: string[] = [];
      // md*Sec are the open sections of the 2026-09-06 template (Tek-358): each renders its own h2.
      for (const m of body.matchAll(/\bmd\w*(?:[Cc]ard|Sec)\("([^"]+)", "([^"]+)"(?:, [^)]*)?\)|<h2(?:\s[^>]*)?>([^<{]+)<\/h2>/g)) {
        const h = m[2] && m[1] === path ? m[2] : m[3] ? H2_ALIAS[m[3].trim()] || m[3].trim() : null;
        if (h && heads.includes(h) && !seen.includes(h)) seen.push(h);
      }
      const idx = seen.map((h) => heads.indexOf(h));
      const bad3 = idx.findIndex((v, i) => i > 0 && v < idx[i - 1]);
      check(seen.length > 0 && bad3 === -1,
        `${path}: HTML section order follows the twin (${seen.length} sections)${bad3 === -1 ? '' : ' :: ' + seen[bad3] + ' is rendered before ' + seen[bad3 - 1] + ' should be'}`);
    }
    // 5b. the same order read from the RENDERED page (round 4, 2026-09-06, worker-01). The
    // call-site regex above knows renderers by name, so a heading list passed as an array
    // (mdToolCards on /tools) or a local helper (terms() on /legal) was outside it: two
    // wrong-order mutants passed 298/298. This block renders each converted page with the
    // worker itself and compares every visible h2 with the twin: each twin heading that is
    // not mdOnly/hand must be rendered, and the rendered ones must keep the twin's order.
    // Extra rendered headings (index lists, hand sections) are ignored, not failed.
    try {
      // worker.ts imports markdown-parity-check (v3.154.0) and css-what (v3.284.0), and a data: URL resolves no package, so
      // each bare specifier is pointed at the file the worker's own node_modules resolves it to.
      const mpcEntry = pathToFileURL(createRequire(join(ROOT, 'turva-worker', 'package.json')).resolve('markdown-parity-check')).href;
      const cssWhatEntry = pathToFileURL(createRequire(join(ROOT, 'turva-worker', 'package.json')).resolve('css-what')).href;
      const workerText = workerJs.replace('from "markdown-parity-check";', 'from "' + mpcEntry + '";').replace('from "css-what";', 'from "' + cssWhatEntry + '";');
      const rendered = (await import('data:text/javascript;base64,' + Buffer.from(workerText).toString('base64'))).default;
      let homePriceHtml = null, servicesPriceHtml = null;
      for (const [path, cfg] of Object.entries(twConverted)) {
        const md = twMdTwin(path);
        if (!md) continue;
        const res = await rendered.fetch(new Request('https://turva.dev' + path, { headers: { accept: 'text/html' } }), {}, { waitUntil() {} });
        const html = await res.text();
        const heads = [...md.matchAll(/^## (.+)$/gm)].map((h) => h[1].trim());
        // G2-1 (round 19): only mdOnly means "may be absent from the served page" now;
        // a hand heading is required here exactly like any other, because this block
        // already reads the actual rendered bytes and has no reason to excuse a heading
        // it can see directly.
        const skip = cfg.mdOnly;
        const h2s = [...html.matchAll(/<h2(?:\s[^>]*)?>([\s\S]*?)<\/h2>/g)].map((m) => twHtml(m[1]));
        const seenR: string[] = [];
        for (const t of h2s) { const h = (cfg.h2 || {})[t] || H2_ALIAS[t] || t; if (heads.includes(h) && !seenR.includes(h)) seenR.push(h); }
        const missing = heads.filter((h) => !skip.includes(h) && !seenR.includes(h));
        const idxR = seenR.map((h) => heads.indexOf(h));
        const badR = idxR.findIndex((v, i) => i > 0 && v < idxR[i - 1]);
        check(res.status === 200 && seenR.length > 0 && missing.length === 0 && badR === -1,
          `${path}: rendered h2 order follows the twin (${seenR.length} of ${heads.length - skip.length} headings)${missing.length ? ' :: not rendered: ' + missing.join(', ') : ''}${badR === -1 ? '' : ' :: ' + seenR[badR] + ' is rendered before ' + seenR[badR - 1]}`);
        // K5-P3 (round 19): reuse these two renders (home and /services already came
        // through this loop) to check their price cards against facts.json instead of
        // rendering the worker a second time.
        if (path === '/') homePriceHtml = html;
        if (path === '/services') servicesPriceHtml = html;
      }
      // K5-P3 (round 19): the home page's three starting-point offers render as
      // .offer-price spans, but /services states each priced service's rate as bold
      // prose inside an open section (mdOpenSec, Tek-358) with no dedicated price
      // element, so /services is checked by substring: every facts.json price must be
      // stated in EUR somewhere on the page. Neither side is cross-checked against
      // facts.json anywhere else, so a price edited in one place and forgotten in the
      // other would still render, and pass, with the wrong number.
      const priceNum = (s: string) => Number(((s.replace(/&#8364;/g, '€').match(/€([\d,]+)/) || [])[1] || 'NaN').replace(/,/g, ''));
      if (homePriceHtml) {
        // 2026-11-21: a sentence in the price slot carries price-note (sans), so the pattern takes both forms.
        const homeSpans = [...homePriceHtml.matchAll(/<span class="offer-price(?: price-note)?">([^<]+)<[/]span>/g)].map((m) => m[1]);
        // Tek-761, changed by Tek-782 (P28, 2026-11-08) and Tek-885 (2026-11-21): the home page shows six cards (2x3). Cards 1, 3 and 4 carry a euro price
        // (audit, implementation per day, advisory per month); card 2 is the active security testing add-on, card 5 the MCP server security test and
        // card 6 the shared card for agent operations and MCP server design; those three are priced per engagement.
        // /services still states every priced service in its sections.
        const perEngagement = 'Price agreed for the engagement.';
        check(homeSpans.length === 6 && [1, 4, 5].every((i) => homeSpans[i] === perEngagement), `home page offer cards: six, cards 2, 5 and 6 priced per engagement (${homeSpans.length})`);
        const cardPrice = (id: string) => facts.prices[facts.services.find((s: { id: string; priceKey: string | null }) => s.id === id).priceKey];
        setSame('home page offer-price spans vs facts.json (audit, implementation and advisory)', [homeSpans[0], homeSpans[2], homeSpans[3]].map(priceNum), [cardPrice('audit'), cardPrice('implementation'), cardPrice('advisory')]);
      } else bad('K5-P3: the home page was not rendered, cannot check its prices');
      if (servicesPriceHtml) {
        const wantEuro = (n: number) => '\u20ac' + n.toLocaleString('en-US');
        const svcPriced = Object.entries(facts.prices).filter(([k]) => k !== 'currency');
        const svcMissing = svcPriced.filter(([, v]) => !hasWholePrice(servicesPriceHtml, wantEuro(v as number)));
        check(svcPriced.length > 0 && svcMissing.length === 0,
          `/services states every facts.json price in EUR${svcMissing.length ? ' :: missing ' + svcMissing.map(([k, v]) => k + '=' + wantEuro(v as number)).join(', ') : ' (' + svcPriced.map(([k]) => k).join(', ') + ')'}`);
      } else bad('K5-P3: /services was not rendered, cannot check its prices');
    } catch (e) {
      bad('rendered h2 order: the worker could not be imported or rendered :: ' + (e && (e as Error).message));
    }
  }

  console.log('\nGuide source-check dates (site-wide review of 2026-09-06)');
  // /guides promises that each guide's own check date is the one that counts, so every guide's
  // META_BY_PATH entry carries `checked`, an ISO date of the last read against primary sources,
  // and serveGuideHtml renders it under the H1. A guide without one would make the promise false.
  {
    const metaRegion = region('const META_BY_PATH = {', '\n};');
    const guidePaths = [...src.worker.text.matchAll(/^  "(\/guides\/[a-z0-9-]+)": `/gm)].map((m) => m[1]);
    let withDate = 0;
    for (const gp of guidePaths) {
      const blk = (metaRegion.match(new RegExp('  "' + gp.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&') + '": \\{[\\s\\S]*?\\n  \\}')) || [''])[0];
      const cm = blk.match(/checked: "(\d{4}-\d{2}-\d{2})"/);
      if (cm && isRealIsoDate(cm[1]) && cm[1] <= today) withDate++; else bad(`${gp}: META_BY_PATH.checked is an ISO date not in the future (saw ${cm ? cm[1] : 'absent'})`);
    }
    check(guidePaths.length > 0 && withDate === guidePaths.length, `every guide twin has a META_BY_PATH.checked date (${withDate} of ${guidePaths.length})`);
  }

  console.log('\nBlog modification dates (B1-11)');
  // dateModified was datePublished for every post, including one whose own body reads
  // "Corrected 2026-08-02": structured data telling a reader the page had not been
  // touched while the page said it had. The marker in the prose owns the date.
  {
    const MONTHS: Record<string, string> = { January: '01', February: '02', March: '03', April: '04', May: '05', June: '06', July: '07', August: '08', September: '09', October: '10', November: '11', December: '12' };
    const bad2 = [];
    for (const m of w.slice(w.indexOf('const META_BY_PATH')).matchAll(/\n  "(\/blog\/[a-z0-9-]+)": \{/g)) {
      const path = m[1];
      const entry = region(`  "${path}": {`, '\n  },');
      const declared = (entry.match(/modified: "(\d{4}-\d{2}-\d{2})"/) || [])[1] || null;
      const date = (entry.match(/date: "(\d{4}-\d{2}-\d{2})"/) || [])[1] || '';
      const md = (twMdTwin(path) || '').replace(/\r\n/g, '\n');
      const marks = [];
      for (const x of md.matchAll(/^Corrected (\d{4}-\d{2}-\d{2})/gm)) marks.push(x[1]);
      // An "Updated YYYY-MM-DD." line is a modification the prose declares too: four posts
      // carried one while modified kept an older date (outside read 2026-10-30, C05).
      for (const x of md.matchAll(/^Updated (\d{4}-\d{2}-\d{2})\./gm)) marks.push(x[1]);
      for (const x of md.matchAll(/^(?:Note added|Update,|Status,) ([A-Z][a-z]+) (\d{1,2})[:,]/gm)) {
        if (MONTHS[x[1]]) marks.push(date.slice(0, 4) + '-' + MONTHS[x[1]] + '-' + String(x[2]).padStart(2, '0'));
      }
      const want = marks.sort().pop() || null;
      if (want !== declared) bad2.push(`${path}: prose says ${want || 'no modification'}, META_BY_PATH says ${declared || 'none'}`);
    }
    check(bad2.length === 0, `every post that declares a modification in its prose carries the same modified date${bad2.length ? ' :: ' + bad2.join(' | ') : ''}`);
    // The first version of this check searched for one line of source and passed while
    // the /blog hub, forty lines below it, still copied datePublished into dateModified
    // for all 22 posts. Every assignment is enumerated instead.
    const dm = [...w.matchAll(/dateModified = ([^;]+);/g)].map((x) => x[1].trim());
    check(dm.length >= 2 && dm.every((x) => /\.modified \|\|/.test(x)),
      `every dateModified assignment reads the modified field first (saw ${dm.length}: [${dm.join(' | ')}])`);
  }

  console.log('\nCorrection lines link their outside sources (Tek-977)');
  // A dated correction line that cites an outside source has to let the reader open it:
  // audit round 33 found 43 lines from 4 to 7 December 2026 that named documentation, a
  // specification or release notes without a link. The test is a word list, so it sees a
  // line that names its source with one of these words and nothing else: a line that names
  // a source only by its owner ("Microsoft says") passes unread. Lines dated before
  // 2026-12-04 are left as they are. The word recipe joined the list on 2026-12-27
  // (Tek-1095), because audit round 38 found lines that named the scanner's recipe
  // without a link.
  {
    const SOURCE_WORD = /\b(documentation|docs|specification|RFC \d|release notes|changelog|announcement|model card|Internet-Draft|draft|register|press release|blog post|paper|README|repository|datatracker|recipe)\b/i;
    const miss = [];
    let seen = 0;
    for (const m of w.slice(w.indexOf('const META_BY_PATH')).matchAll(/\n  "(\/(?:blog|guides)\/[a-z0-9-]+)": \{/g)) {
      const md = (twMdTwin(m[1]) || '').replace(/\r\n/g, '\n');
      for (const x of md.matchAll(/^(Corrected|Updated) (\d{4}-\d{2}-\d{2})\..*$/gm)) {
        if (x[2] < '2026-12-04') continue;
        seen++;
        // Not named `word`: the category-size check further up has a `word` that is derived from CATS (spelled-out set size), and the
        // workspace gate e16portti follows variables by name, so a second `word` was read as an unguarded index into a spelling set.
        const srcWord = x[0].match(SOURCE_WORD);
        if (srcWord && !/\]\(https?:\/\//.test(x[0])) miss.push(`${m[1]} ${x[1]} ${x[2]} names "${srcWord[0]}" without a link`);
      }
    }
    check(seen > 0 && miss.length === 0, `every correction line dated 2026-12-04 or later that names an outside source links it (${seen} lines read)${miss.length ? ' :: ' + miss.join(' | ') : ''}`);
  }

  console.log('\nSitemap / CANONICAL_PATHS / META_BY_PATH path sets (K3-P1)');
  // K3-P1 (round 19): three hand-maintained lists describe the same HTML page set, and
  // until now nothing compared them, so a new or removed page could land in one and be
  // forgotten in the other two without a red check anywhere.
  {
    const sitemapPaths = [...region('const SITEMAP_ENTRIES = [', '\n];').matchAll(/[[]"([^"]+)"/g)].map((m) => m[1]);
    const canonicalPaths = [...region('const CANONICAL_PATHS = new Set([', ']);').matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    const metaPaths = [...region('const META_BY_PATH = {', '\nconst PRICE_VALID_UNTIL').matchAll(/\n  "([^"]+)": [{]/g)].map((m) => m[1]);
    // /auth.md is served as text/markdown, not an HTML page (K3, round 19): it carries no
    // canonical link and no OG meta by design, so it is named here instead of silently
    // excluded.
    const NOT_HTML = ['/auth.md'];
    const htmlSitemapPaths = sitemapPaths.filter((p) => !NOT_HTML.includes(p));
    check(sitemapPaths.length > 0 && canonicalPaths.length > 0 && metaPaths.length > 0,
      `sitemap (${sitemapPaths.length}), CANONICAL_PATHS (${canonicalPaths.length}) and META_BY_PATH (${metaPaths.length}) all parsed`);
    setSame('sitemap HTML paths (excludes /auth.md) vs CANONICAL_PATHS', htmlSitemapPaths, canonicalPaths);
    setSame('sitemap HTML paths (excludes /auth.md) vs META_BY_PATH keys', htmlSitemapPaths, metaPaths);
    setSame('CANONICAL_PATHS vs META_BY_PATH keys', canonicalPaths, metaPaths);
  }

  console.log('\nCorrected marker starts its own line, every PAGE_MARKDOWN twin (C4-P1)');
  // C4-1 (round 19): B1-11 above reads "Corrected YYYY-MM-DD" only at a line start (^,
  // multiline), by design, because a mid-sentence date is prose and not a machine-readable
  // marker. That means a marker landing mid-sentence is invisible to B1-11 instead of
  // caught by it, which is exactly what happened to one post until v3.164.0. This block
  // watches for that failure mode directly, across every twin, not only the blog's.
  {
    const pmRegion = region('const PAGE_MARKDOWN = {', '\nconst PRIMARY_PATHS');
    const pmAllKeys = [...pmRegion.matchAll(/\n  "(\/[a-z0-9/-]*)": `/g)].map((m) => m[1]);
    const badCorrected = [];
    for (const p of pmAllKeys) {
      const md = (twMdTwin(p) || '').replace(/\r\n/g, '\n');
      for (const m of md.matchAll(/Corrected [0-9]{4}-[0-9]{2}-[0-9]{2}/g)) {
        const atLineStart = m.index === 0 || md[m.index - 1] === '\n';
        if (!atLineStart) badCorrected.push(`${p}: "${m[0]}" is not at the start of its line`);
      }
    }
    check(pmAllKeys.length > 0 && badCorrected.length === 0,
      `every "Corrected YYYY-MM-DD" marker in PAGE_MARKDOWN starts its own line, the only place B1-11 reads it (${pmAllKeys.length} pages read)${badCorrected.length ? ' :: ' + badCorrected.join(' | ') : ''}`);
  }

  console.log('\nx402 amounts, two constants (B1-20)');
  // The same three USDC amounts live in X402_MANIFEST and X402_ROUTES with nothing
  // comparing them, and they encode a EUR/USDC rate. Its measurement date is in
  // facts.json eurUsdc and in the served price note, and facts.json names the source
  // the rate was read from. Consistency is checkable; the rate itself is not.
  {
    const man = region('const X402_MANIFEST', '\nconst X402_INDEX_402');
    const acc = [...man.matchAll(/"amount": "(\d+)",\s*\n\s*"resource": "https:\/\/turva\.dev(\/api\/agent\/\w+)"/g)]
      .map((m) => ({ path: m[2], amount: m[1] }));
    const routesSrc = region('const X402_ROUTES', 'const ACP_SERVICES');
    const routes = [...routesSrc.matchAll(/"(\/api\/agent\/(\w+))": \{[\s\S]*?amountUsdcMicro: "(\d+)",\s*\n\s*amountEurCents: (\d+)/g)]
      .map((m) => ({ path: m[1], key: m[2], usdc: m[3], cents: Number(m[4]) }));
    setSame('X402_MANIFEST priced resources vs X402_ROUTES', acc.map((x) => x.path), routes.map((r) => r.path));
    const rates = [];
    for (const r of routes) {
      const fromManifest = (acc.find((x) => x.path === r.path) || {}).amount;
      check(fromManifest === r.usdc, `x402 ${r.path} amount identical in both constants (manifest ${fromManifest}, route ${r.usdc})`);
      check(r.cents === facts.prices[r.key] * 100, `x402 ${r.path} EUR cents == facts.json ${facts.prices[r.key] * 100} (saw ${r.cents})`);
      check(man.includes(`(€${facts.prices[r.key].toLocaleString('en-US')} / ${Number(r.usdc) / 1e6} USDC)`),
        `x402 manifest description for ${r.path} states €${facts.prices[r.key].toLocaleString('en-US')} and ${Number(r.usdc) / 1e6} USDC`);
      rates.push((Number(r.usdc) / 1e6) / facts.prices[r.key]);
    }
    const spread = rates.length ? (Math.max(...rates) - Math.min(...rates)) / Math.min(...rates) : 1;
    check(rates.length === routes.length && routes.length > 0 && spread < 0.001,
      `one USDC per EUR rate across all ${routes.length} amounts (${rates.map((x) => x.toFixed(4)).join(', ')}, spread ${(spread * 100).toFixed(3)} %)`);
  }

  console.log('\nx402 EIP-712 name, UCP key and ACP capabilities (Tek-562)');
  // The Base mainnet USDC contract names its EIP-712 domain "USD Coin" (name() measured on chain
  // 2026-10-03). A client that signs with "USDC" derives another domain separator and the payment
  // fails, so every extra.name that sits with the mainnet asset has to be the one constant. The
  // UCP service key follows the profile schema, which allows no hyphen. ACP capabilities is a
  // closed object, so the checkout_note property that once sat in it is not allowed back.
  {
    const nameConst = constOf('X402_USDC_NAME');
    check(nameConst === 'USD Coin', `X402_USDC_NAME is "USD Coin" (saw ${JSON.stringify(nameConst)})`);
    // Every place that writes the EIP-712 name next to a mainnet asset: the manifest entries and the
    // 402 challenge helper. A literal in any of them, or a new entry that forgets the name, fails.
    const extras = [...w.matchAll(/(?:"extra": |const extra = )\{ "name": ([^,]+),/g)].map((m) => m[1]);
    const assets = (w.match(/"asset": X402_USDC_BASE,/g) || []).length;
    check(extras.length >= 7 && extras.every((n) => n === 'X402_USDC_NAME') && !/"name": "USDC"/.test(w),
      'every x402 extra.name is X402_USDC_NAME (' + extras.length + ' places, ' + assets + ' mainnet asset lines)');
    check(extras.length === assets,
      'x402: every entry with asset X402_USDC_BASE carries its own extra.name (' + assets + ' assets, ' + extras.length + ' names)');
    check(w.includes('"dev.turva.agent_readiness": [') && !w.includes('"dev.turva.agent-readiness"'),
      'UCP service key is dev.turva.agent_readiness and the hyphen form is gone');
    const acpM = region('const ACP_MANIFEST', '\n// ====');
    check(acpM.includes('"capabilities"') && !acpM.includes('checkout_note'), 'ACP_MANIFEST capabilities carries no checkout_note');
  }

  console.log('\nStateless checkout says so (B1-10)');
  // The surface holds no state, which the 404 body explained and no successful response
  // did: cancel returned 200 "canceled" and the next GET on the same id returned
  // not_ready_for_payment, two live answers about one resource that read as a contradiction.
  {
    const acp = region('function buildAcpCheckoutSession', '\nfunction acpHeaders');
    const cancel = region('if (action === "cancel")', 'if (action === "complete")');
    check(/Sessions are stateless/.test(acp), 'a created or retrieved checkout session states that sessions are stateless');
    check(/Sessions are stateless/.test(cancel), 'a canceled checkout session states that sessions are stateless');
    check(/Sessions are stateless/.test(region('code": "not_found", "message": "Unknown checkout session id', '\n')), 'the 404 body still explains statelessness');
  }

  console.log('\nAgent-body and parity limits declared with real values (G2-4, G2-P1)');
  // G2-4 (round 19): AGENT_JSON_MAX_BYTES, A2A_MAX_PARTS and the PARITY_MAX_* limits are
  // exactly the surface the previous day's fixes (F-010, F-011) touched, and grepping this
  // whole file for their names found zero matches: nothing would notice a future edit
  // quietly loosening or dropping one of them.
  {
    const constInt = (name: string) => {
      const m = w.match(new RegExp('const ' + name + ' = ([0-9]+);'));
      return m ? Number(m[1]) : null;
    };
    const agentJsonMax = constInt('AGENT_JSON_MAX_BYTES');
    const a2aMaxParts = constInt('A2A_MAX_PARTS');
    const parityMaxRequestBytes = constInt('PARITY_MAX_REQUEST_BYTES');
    const parityMaxConcurrent = constInt('PARITY_MAX_CONCURRENT');
    check(agentJsonMax === 16384, `AGENT_JSON_MAX_BYTES == 16384 (saw ${agentJsonMax})`);
    check(a2aMaxParts === 32, `A2A_MAX_PARTS == 32 (saw ${a2aMaxParts})`);
    check(Number.isInteger(parityMaxRequestBytes) && parityMaxRequestBytes! > 0 && parityMaxRequestBytes! <= 1048576,
      `PARITY_MAX_REQUEST_BYTES is a positive integer at most 1 MB (saw ${parityMaxRequestBytes})`);
    check(parityMaxConcurrent === 4, `PARITY_MAX_CONCURRENT == 4 (saw ${parityMaxConcurrent})`);

    // F-010 (round 19, K7-2): every redirect detail fetchLlmsTxt can build is masked or
    // empty, in both the refused-redirect branches and the one accepted-redirect detail
    // v3.164.0 added.
    const fetchLlmsTxtSrc = region('async function fetchLlmsTxt', '\nfunction collectLinks');
    const locFields = (fetchLlmsTxtSrc.match(/location: /g) || []).length;
    // Since v3.284.0 every masked detail goes through shownTarget(), which cleans, masks with maskLocation and cuts to 120;
    // the check below pins that body, so a field counted here is still masked (K2 of the 2026-12-06 fix plan).
    const maskedFields = (fetchLlmsTxtSrc.match(/location: shownTarget[(]/g) || []).length;
    const shownTargetSrc = region('function shownTarget(', '\n}');
    // Since 3.304.0 (Tek-1015, U4) the address goes through cleanAddress(), which is cleanSiteText() plus the removal of any gap between two slashes.
    check(/return cut[(]maskLocation[(]cleanAddress[(]raw[)], base, written === undefined [?] undefined : cleanAddress[(]written[)][)], 120[)];/.test(shownTargetSrc),
      'shownTarget cleans the site text, masks it with maskLocation and cuts it to 120');
    const emptyFields = (fetchLlmsTxtSrc.match(/location: ""/g) || []).length;
    check(locFields > 0 && maskedFields + emptyFields === locFields,
      `every redirect detail in fetchLlmsTxt is masked or empty (${maskedFields} masked, ${emptyFields} empty, ${locFields} total)`);

    const validateLlmsTxtSrc = region('function validateLlmsTxt', '\nfunction startsTag');
    // Since 3.260.9 the shown end of the chain is shownFinalUrl when fetchLlmsTxt set it, and finalUrl otherwise; both
    // still go through maskLocation (n1 of the independent rerun 2026-11-22), since v3.284.0 inside shownTarget.
    check(validateLlmsTxtSrc.includes('const shownFinal = f.shownFinalUrl !== undefined ? shownTarget(f.shownFinalUrl) : f.finalUrl ? shownTarget(f.finalUrl) : "";')
      && validateLlmsTxtSrc.includes('f.redirectedFrom ? "HTTP 200, followed a redirect from " + shownTarget(f.redirectedFrom) + (shownFinal ? " to " + shownFinal : "")'),
      'validateLlmsTxt masks both sides of an accepted redirect (redirectedFrom, and shownFinalUrl or finalUrl) with shownTarget');

    // V6-U1 (round 19): a validator check's detail can quote a third-party llms.txt
    // verbatim, so a bidirectional control character in that quoted text must not reach
    // the answer. Since v3.183.0 (Tek-496) the same map also removes C0 and C1 control
    // characters, so the line carries stripControls around stripBidi. Since 2026-11-14 it also removes the
    // invisible formatting characters (marks, zero-width characters, line separators, tag characters), through
    // stripInvisible.
    check(w.includes('result.checks = result.checks.map((c) => (typeof c.detail === "string" ? Object.assign({}, c, { detail: stripInvisible(stripControls(stripBidi(c.detail))) }) : c));'),
      'every validator check detail is passed through stripBidi, stripControls and stripInvisible before it reaches the JSON or HTML answer');

    // K1-1 (round 19): the bare Response.redirect() carries only Location, so a redirect
    // built with it skips applySecurityHeaders; redirectTo() is the one replacement.
    check(!w.includes('return Response.redirect('),
      'handleRequest builds no redirect with the bare Response.redirect() (every redirect goes through redirectTo(), which carries the security headers)');
  }

  console.log('\nPublished limits of the parity page and the validator, bound to the code');
  // The parity page states its limits in prose (HTML and Markdown size, block pairs, checks per
  // minute) and the validator page states its two size thresholds. Only the request size and the
  // concurrency were bound to code above, so a changed constant left the published sentence wrong.
  {
    const intOf = (text: string, re: RegExp) => { const m = text.match(re); return m ? Number(m[1]) : null; };
    const codeHtml = intOf(w, /const PARITY_MAX_HTML_BYTES = (\d+);/);
    const codeMd = intOf(w, /const PARITY_MAX_MARKDOWN_BYTES = (\d+);/);
    const codePairs = intOf(w, /const PARITY_LIMITS = \{ maxAlignmentPairs: (\d+),/);
    let limiter: { limit?: number; period?: number } | null = null;
    try {
      const cfg = JSON.parse(jsoncToJson(readFileSync(join(ROOT, 'turva-worker/wrangler.jsonc'), 'utf8')));
      const rl = (cfg.ratelimits || []).find((r: { name?: string }) => r.name === 'PARITY_LIMITER');
      limiter = rl && rl.simple ? rl.simple : null;
    } catch { limiter = null; }
    const twinSize = [...w.matchAll(/- HTML up to (\d+) KiB and Markdown up to (\d+) KiB\./g)];
    check(twinSize.length >= 1 && codeHtml !== null && codeMd !== null
        && twinSize.every((m) => Number(m[1]) * 1024 === codeHtml && Number(m[2]) * 1024 === codeMd),
      `the parity page states the HTML and Markdown size limits the code enforces (${twinSize.length} sentence(s); code ${codeHtml} and ${codeMd} bytes)`);
    const twinPairs = [...w.matchAll(/- Up to (\d+(?: \d{3})*) block pairs\./g)];
    check(twinPairs.length >= 1 && codePairs !== null && twinPairs.every((m) => Number(m[1].replace(/ /g, '')) === codePairs),
      `the parity page states the block pair limit the code enforces (${twinPairs.length} sentence(s); code ${codePairs})`);
    const twinRate = [...w.matchAll(/- About (\d+) checks per minute from one IP address/g)];
    check(twinRate.length >= 1 && !!limiter && limiter.period === 60 && twinRate.every((m) => Number(m[1]) === limiter!.limit),
      `the parity page states the checks per minute wrangler.jsonc PARITY_LIMITER enforces (${twinRate.length} sentence(s); limiter ${JSON.stringify(limiter)})`);
    const valSentence = [...w.matchAll(/A file over (\d+) KiB gets a warning, and one over (\d+) KiB is read truncated/g)];
    const valWarn = intOf(region('function validateLlmsTxt', '\nfunction '), /f\.bytes <= (\d+)\)/);
    const valCap = intOf(region('async function fetchLlmsTxt', '\nfunction collectLinks'), /const cap = (\d+);/);
    check(valSentence.length >= 1 && valWarn !== null && valCap !== null
        && valSentence.every((m) => Number(m[1]) * 1024 === valWarn && Number(m[2]) * 1024 === valCap),
      `the validator page states the same warning size and read cap, in KiB, as the code applies (${valSentence.length} sentence(s); code ${valWarn} and ${valCap} bytes)`);
    // The public README repeats the same three limits and the limiter rate in two bullets (audit 2026-12-03,
    // koodi-verify-ja-faktat-08). Only the worker.ts prose was bound to the code above, so a changed constant
    // could leave the README wrong. Same numbers, read out of README.md with the same shapes.
    {
      const rm = src.readme.text;
      const rmSize = [...rm.matchAll(/HTML up to (\d+) KiB, Markdown up to (\d+) KiB and at most (\d+(?:[ \u00a0\u202f]\d{3})*) block pairs/g)];
      check(rmSize.length === 1 && codeHtml !== null && codeMd !== null && codePairs !== null
          && Number(rmSize[0][1]) * 1024 === codeHtml && Number(rmSize[0][2]) * 1024 === codeMd
          && Number(rmSize[0][3].replace(/[ \u00a0\u202f]/g, '')) === codePairs,
        `README.md states the parity HTML size, Markdown size and block pair limits the code enforces (${rmSize.length} sentence(s); code ${codeHtml} and ${codeMd} bytes, ${codePairs} pairs)`);
      const rmRate = [...rm.matchAll(/`PARITY_LIMITER` binding allows about (\d+) checks per minute/g)];
      check(rmRate.length === 1 && !!limiter && limiter.period === 60 && Number(rmRate[0][1]) === limiter.limit,
        `README.md states the checks per minute wrangler.jsonc PARITY_LIMITER enforces (${rmRate.length} sentence(s); limiter ${JSON.stringify(limiter)})`);
    }
  }

  console.log('\nPrice surfaces compared to facts.json one by one');
  // Four price-bearing surfaces were reached only by a file-wide substring match, which stays
  // true while any one surface changes, because the same amount sits on many others.
  {
    check(PRICED.length >= 3, `facts.json names at least three priced services (${PRICED.length})`);
    // llms.txt: the signed file's own pricing lines, one per service.
    const llmsAll: string = region('const LLMS_TXT', '\nconst AUTH_MD').replace(/\r\n/g, '\n');
    const pStart = llmsAll.indexOf('## Pricing');
    const pEnd = llmsAll.indexOf('Final price is confirmed');
    const pricingLines = (pStart >= 0 && pEnd > pStart ? llmsAll.slice(pStart, pEnd) : '').split('\n');
    check(pricingLines.length > 4, `the llms.txt pricing section was read (${pricingLines.length} lines)`);
    for (const s of PRICED) {
      const line = pricingLines.find((l) => l.startsWith('- ' + s.name + ': ')) || '';
      check(line.startsWith('- ' + s.name + ': ' + euroOf(s.priceKey)),
        `llms.txt pricing line for ${s.name} starts with ${euroOf(s.priceKey)} (saw ${JSON.stringify(line.slice(0, 48))})`);
    }
    // OpenAPI: the amount of each payment operation is the price in cents. Values only; the
    // shape and the operation set are not touched here.
    const oas: string = region('const OPENAPI_SPEC', '\nconst MCP_SERVER_CARD');
    const OAS_OPS: Record<string, string> = { orderAudit: 'audit', subscribeAdvisory: 'advisory', bookImplementationDay: 'implementation' };
    const oasChunks = oas.split('"operationId": "').slice(1);
    for (const [op, key] of Object.entries(OAS_OPS)) {
      const chunk = oasChunks.find((c) => c.startsWith(op + '"')) || '';
      const amount = (chunk.match(/"x-payment-info": \{[\s\S]*?"amount": "(\d+)"/) || [])[1];
      check(chunk !== '' && Number(amount) === facts.prices[key] * 100,
        `OpenAPI ${op} x-payment-info amount ${JSON.stringify(amount)} == ${facts.prices[key] * 100} (facts.json prices.${key} in cents)`);
    }
    // The payment manifests, the plugin manifests, the services skill and the WebMCP tool. The live block compares the same
    // lists as served; this reads them before a deploy (Tek-1032 K13).
    const ADD_ON_PRICES = (facts.bundledImplementation || []).map((x: VerifyBundled) => x.price);
    for (const r of pricedSurfaceProblems(w, PRICED, facts.prices, ADD_ON_PRICES)) {
      check(r.problems.length === 0,
        `${r.label} states exactly the ${PRICED.length} priced services at their facts.json prices (read [${r.rows.join(', ')}]${r.problems.length ? '; ' + r.problems.join('; ') : ''})`);
    }
    // The audit Service node of its own page carries the price twice, as strings.
    const auditLd = region('function buildAuditServiceJsonLd', '\n}');
    const ldPrices = [...auditLd.matchAll(/"price": "(\d+)"/g)].map((m) => m[1]);
    check(ldPrices.length >= 2 && ldPrices.every((p) => p === String(facts.prices.audit)),
      `buildAuditServiceJsonLd carries the audit price ${facts.prices.audit} in both places (saw ${JSON.stringify(ldPrices)})`);
    // META_BY_PATH: the price written in the title and share-card alt text of the pages that sell.
    const metaSrc = region('const META_BY_PATH = {', '\nconst PRICE_VALID_UNTIL');
    const metaField = (path: string, field: string) => {
      const i = metaSrc.indexOf('\n  "' + path + '": {');
      if (i < 0) return '';
      const j = metaSrc.indexOf('\n  },', i);
      const body = metaSrc.slice(i, j < 0 ? undefined : j);
      return (body.match(new RegExp('\\n    ' + field + ': "((?:[^"\\\\]|\\\\.)*)"')) || [])[1] || '';
    };
    const euroTokens = (text: string) => [...text.matchAll(/€(\d{1,3}(?:,\d{3})*)|(\d{1,3}(?:,\d{3})*) euros?\b/g)].map((m) => Number((m[1] || m[2]).replace(/,/g, '')));
    const allowedAmounts = new Set<number>([...PRICED.map((s) => facts.prices[s.priceKey] as number),
      ...(Array.isArray(facts.bundledImplementation) ? facts.bundledImplementation : []).map((x: VerifyBundled) => x.price)]);
    const sellPages: [string, string, string[]][] = [
      ['/agent-readiness-audit', 'title', ['audit']], ['/agent-readiness-audit', 'imageAlt', ['audit']],
      ['/services', 'imageAlt', PRICED.map((s) => s.priceKey)],
    ];
    let metaTokenCount = 0;
    for (const [path, field, keys] of sellPages) {
      const text = metaField(path, field);
      const toks = euroTokens(text);
      metaTokenCount += toks.length;
      check(text !== '' && toks.length >= keys.length && toks.every((n) => allowedAmounts.has(n)) && keys.every((k) => toks.includes(facts.prices[k])),
        `META_BY_PATH ${path} ${field} states ${keys.map((k) => euroOf(k)).join(', ')} and no other amount (read ${JSON.stringify(toks)})`);
    }
    // 2026-11-22: the floor is the sum of the rows above, 1 + 1 + 3 = 5; it was 6 while a blog post's card text was a fourth row, and that post is withdrawn.
    check(metaTokenCount >= 5, `META_BY_PATH price tokens read in the sell pages (${metaTokenCount}, at least 5 expected)`);
    // The MCP server card is signed; its add-on entry must match facts.json.
    const card = region('const MCP_SERVER_CARD = ', '\nconst OAUTH_DISCOVERY');
    const cardBundled = (card.match(/"bundledImplementation": \[([\s\S]*?)\n\s*\]/) || [])[1] || '';
    const wantBundled: VerifyBundled[] = Array.isArray(facts.bundledImplementation) ? facts.bundledImplementation : [];
    check(wantBundled.length >= 1, `facts.json declares the bundled add-on (${wantBundled.length})`);
    for (const x of wantBundled) {
      check(cardBundled.includes(`"name": "${x.name}"`) && cardBundled.includes(`"price": ${x.price},`)
          && cardBundled.includes(`"requires": "${x.requires}"`) && cardBundled.includes('"soldSeparately": false'),
        `MCP server card bundledImplementation states ${x.name}, price ${x.price}, requires ${x.requires}, soldSeparately false`);
      const pw = (x as { purchaseWindow?: unknown }).purchaseWindow;
      if (typeof pw === 'string') {
        check(cardBundled.includes(`"purchaseWindow": ${JSON.stringify(pw)}`),
          `MCP server card bundledImplementation ${x.name} carries purchaseWindow from facts.json`);
      }
    }
  }

  check(anchorFails.length === 0,
    `every source anchor these gates read resolves${anchorFails.length ? ' :: ' + anchorFails.join(' | ') : ''}`);
}

// --- The home page's own scanner result, read STATICALLY from worker.ts source -------------
// Tek-1038 (2026-12-19). Until then the hero carried this site's scan card, five category cells
// and a summary, and the board gate bound every cell to facts.json (Tek-303, Tek-1018). Erik
// decided that the site's own score is evidence of its own work, not the buyer's problem, so
// the hero now shows a fictional example and the score is stated once, in the My own site card
// of "See what the work looks like", with the scanner and date line under it. This gate reads
// that card in the twin: the total score, the level and the Agent-Native label as one phrase,
// the raw response of the measurement day, and the line "isitagentready.com · Measured <date>".
// The category scores are no longer stated on the home page, so they are no longer read here;
// the README table gate binds them (do-not-fix, Tek-218). This changes the set that passes
// (Tek-160): a home page without category rows passed nothing before and passes now.
//
// Reading the source is the weaker claim; the live block further down reads the served page
// and the served twin. Both directions are faults: a card that drifted from facts.json, and a
// facts.json that lost a value, which would otherwise compare empty with empty.
const ownSiteProblems = (source: string, totalScore: unknown, level: unknown, date: unknown) => {
  const faults: string[] = [];
  for (const [k, v] of [['score', totalScore], ['level', level], ['date', date]] as [string, unknown][]) {
    if (typeof v !== 'string' || !v.trim()) faults.push(`facts.json gives no ${k}, so the card would be compared against nothing`);
  }
  if (faults.length) return faults;
  const cards = [...source.matchAll(/^My own site\. (.*)\r?\n\r?\n(.*)$/gm)];
  if (cards.length !== 1) return [`the My own site card occurs ${cards.length} times in the source, want 1`];
  const body = cards[0][1], line = cards[0][2].replace(/\r$/, '').trim();
  const claim = `${totalScore}, ${level}, Agent-Native`;
  if (!body.includes(claim)) faults.push(`the card does not state "${claim}"`);
  const raw = `[the scanner API's raw response](/evidence/isitagentready-turva-dev-${date}.json)`;
  if (!body.includes(raw)) faults.push(`the card does not link the raw response of ${date}`);
  const want = `isitagentready.com \u00b7 Measured ${date}`;
  if (line !== want) faults.push(`the line under the card reads ${JSON.stringify(line)}, want ${JSON.stringify(want)}`);
  return faults;
};
{
  // CONTROLS FIRST (Tek-118): both directions on synthetic input whose result does not depend on the disk.
  const cCard = (claim: string, rawDate: string, lineDate: string) =>
    `x\r\n\r\nMy own site. The scanner read it at ${claim}, with defaults. I publish [the scanner API's raw response](/evidence/isitagentready-turva-dev-${rawDate}.json), unedited.\r\n\r\nisitagentready.com \u00b7 Measured ${lineDate}\r\n\r\ny`;
  const D = '2026-01-02';
  const cGood = cCard('100/100, Level 5, Agent-Native', D, D);
  const o1 = ownSiteProblems(cGood, '100/100', 'Level 5', D).length === 0;
  const o2 = ownSiteProblems(cCard('90/100, Level 5, Agent-Native', D, D), '100/100', 'Level 5', D).length > 0;   // the score drifted
  const o3 = ownSiteProblems(cCard('100/100, Level 4, Agent-Native', D, D), '100/100', 'Level 5', D).length > 0;  // the level drifted
  const o4 = ownSiteProblems(cCard('100/100, Level 5', D, D), '100/100', 'Level 5', D).length > 0;                // the label is gone
  const o5 = ownSiteProblems(cCard('100/100, Level 5, Agent-Native', '2026-01-01', D), '100/100', 'Level 5', D).length > 0; // an older raw response
  const o6 = ownSiteProblems(cCard('100/100, Level 5, Agent-Native', D, '2026-01-01'), '100/100', 'Level 5', D).length > 0; // an older date line
  const o7 = ownSiteProblems(cGood + cGood, '100/100', 'Level 5', D).length > 0;                                 // the card twice
  const o8 = ownSiteProblems('<p>no card here</p>', '100/100', 'Level 5', D).length > 0;                         // no card
  const o9 = ownSiteProblems(cGood, '', 'Level 5', D).length > 0;                                                // the data lost its value
  const all = o1 && o2 && o3 && o4 && o5 && o6 && o7 && o8 && o9;
  if (!all) {
    bad(`static own-site card gate: OWN CONTROLS DO NOT HOLD (clean ${o1}, score ${o2}, level ${o3}, label ${o4}, `
      + `raw date ${o5}, line date ${o6}, twice ${o7}, missing ${o8}, empty data ${o9})`);
  } else {
    const found = ownSiteProblems(src.worker.text, iar.score, lvl, ar);
    check(found.length === 0,
      `static own-site card gate: the My own site card states ${iar.score}, ${lvl}, Agent-Native, the raw response and the line of ${ar} (${found.length ? found.join(' | ') : '9 controls green; the SERVED page is proved by --live, not here'})`);
  }
}

console.log('\nOAuth scope count in prose (round 14, R1a-14-1)');
// AUTH_MD spells the scope count as a word ("three scope names"), far from the two
// objects that actually own the list. Nothing compared the word to scopes_supported,
// so a scope added or removed would leave the sentence wrong and silent. Both objects
// are read directly and compared to EACH OTHER too, so a divergence between the two
// specs is caught rather than papered over by trusting only one of them.
{
  // WL-24: the values are parsed and compared as unique sets, duplicates are refused, and the
  // prose word is checked against the parsed unique count (a count compare let two different
  // lists of the same length agree).
  const scopeMatches = [...src.worker.text.matchAll(/"scopes_supported":\s*\[([^\]]*)\]/g)];
  const scopeAgree = scopeListsAgree(scopeMatches.map((m) => m[1]));
  check(scopeAgree.ok,
    `OAUTH_DISCOVERY and OAUTH_PROTECTED_RESOURCE scopes_supported agree on a nonzero set of unique values (saw ${scopeAgree.detail}, ${scopeMatches.length} scopes_supported arrays found)`);
  const SCOPE_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
  const n = scopeAgree.count;
  const word = SCOPE_WORDS[n] || String(n);
  const scopeWordM = src.worker.text.match(/authorization server, (\w+) scope names/);
  check(!!scopeWordM && n > 0 && scopeWordM[1] === word,
    `AUTH_MD states the scope count in words as "${word}" (${n} scopes in OAUTH_DISCOVERY/OAUTH_PROTECTED_RESOURCE, saw ${JSON.stringify(scopeWordM && scopeWordM[1])})`);
}

console.log('\nRobots.txt agent lists, generated and checked (round 14, R1a-14-2)');
// ROBOTS_TXT is built from ROBOTS_ALLOW_AGENTS and ROBOTS_DISALLOW_AGENTS since round 13
// (R1a-2), so a hand-typed copy cannot drift from its siblings any more. But nothing
// proved the two lists still produce what this file claims they produce: every Allow
// block carrying the Content-Signal line, every Disallow block carrying none. The
// construction is EXECUTED here against the real source text via new Function, not
// re-implemented in a second copy, so a change to the join/map logic itself is
// exercised the same way it runs at request time, not just the two array literals.
{
  const robotsStart = 'const ROBOTS_ALLOW_AGENTS = [';
  const robotsEnd = '+ "Sitemap: https://turva.dev/sitemap.xml\\n";';
  const ri = workerJs.indexOf(robotsStart);
  const rj = ri < 0 ? -1 : workerJs.indexOf(robotsEnd, ri);
  if (ri < 0 || rj < 0) {
    bad('robots.txt agent lists: ROBOTS_ALLOW_AGENTS..ROBOTS_TXT block not found in worker.ts');
  } else {
    const robotsBlock = workerJs.slice(ri, rj + robotsEnd.length);
    let ROBOTS_ALLOW_AGENTS: string[] | undefined, ROBOTS_DISALLOW_AGENTS: string[] | undefined, ROBOTS_TXT: string | undefined;
    try {
      ({ ROBOTS_ALLOW_AGENTS, ROBOTS_DISALLOW_AGENTS, ROBOTS_TXT } = new Function(robotsBlock
        + '\nreturn { ROBOTS_ALLOW_AGENTS: ROBOTS_ALLOW_AGENTS, ROBOTS_DISALLOW_AGENTS: ROBOTS_DISALLOW_AGENTS, ROBOTS_TXT: ROBOTS_TXT };')());
    } catch (e) {
      bad('robots.txt agent lists: could not evaluate the ROBOTS_TXT construction: ' + (e as Error).message);
    }
    if (ROBOTS_TXT !== undefined) {
      const robotsEsc = (s: unknown) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      check(Array.isArray(ROBOTS_ALLOW_AGENTS) && ROBOTS_ALLOW_AGENTS.length > 0,
        `ROBOTS_ALLOW_AGENTS parsed from worker.ts (${(ROBOTS_ALLOW_AGENTS || []).length} agents)`);
      // Tek-945 (Erik 2026-12-02): the list may be empty, because no agent is blocked any more. It has to stay an array,
      // so a future entry still runs through the Disallow-without-Content-Signal check below.
      check(Array.isArray(ROBOTS_DISALLOW_AGENTS),
        `ROBOTS_DISALLOW_AGENTS parsed from worker.ts as an array (${(ROBOTS_DISALLOW_AGENTS || []).length} agents, an empty list is allowed)`);
      const allowMissing = (ROBOTS_ALLOW_AGENTS || []).filter((ua: string) =>
        !new RegExp(`User-agent: ${robotsEsc(ua)}\nAllow: /\nContent-Signal: search=yes, ai-input=yes, ai-train=yes\n`).test(ROBOTS_TXT!));
      check(allowMissing.length === 0,
        `every ROBOTS_ALLOW_AGENTS member has an Allow block carrying the Content-Signal line in generated robots.txt${allowMissing.length ? ' :: ' + allowMissing.join(', ') : ''}`);
      const disallowWrong = (ROBOTS_DISALLOW_AGENTS || []).filter((ua: string) => {
        const hasDisallow = new RegExp(`User-agent: ${robotsEsc(ua)}\nDisallow: /\n`).test(ROBOTS_TXT!);
        const hasSignal = new RegExp(`User-agent: ${robotsEsc(ua)}\nDisallow: /\nContent-Signal`).test(ROBOTS_TXT!);
        return !hasDisallow || hasSignal;
      });
      check(disallowWrong.length === 0,
        `every ROBOTS_DISALLOW_AGENTS member has a Disallow block with no Content-Signal line in generated robots.txt${disallowWrong.length ? ' :: ' + disallowWrong.join(', ') : ''}`);
    }
  }
}

console.log('\nSitemap and canonical path sets agree (round 14, R14d-5)');
// Two parallel path sets both claim to enumerate "published pages" and nothing compared
// them: SITEMAP_ENTRIES feeds sitemap.xml and the scheduled IndexNow submit, CANONICAL_PATHS
// feeds every <link rel="canonical"> and getCanonicalForPath. /auth.md is the one allowed
// asymmetry, named and reasoned rather than silently excluded: it is a machine-readable
// markdown document with its own route, not an HTML page, so it stays in the sitemap for
// agents without a canonical link or an IndexNow entry.
{
  const smM = src.worker.text.match(/const SITEMAP_ENTRIES = \[([\s\S]*?)\n\];/);
  const cpM3 = src.worker.text.match(/const CANONICAL_PATHS = new Set\(\[([\s\S]*?)\]\)/);
  const sitemapPaths = smM ? [...smM[1].matchAll(/\["([^"]+)"/g)].map((m) => m[1]) : [];
  const canonicalPaths = cpM3 ? [...cpM3[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]) : [];
  check(sitemapPaths.length > 2 && canonicalPaths.length > 2,
    `SITEMAP_ENTRIES (${sitemapPaths.length}) and CANONICAL_PATHS (${canonicalPaths.length}) both parsed from worker.ts`);
  const ALLOWED_SITEMAP_ONLY = ['/auth.md'];
  const sitemapExtra = sitemapPaths.filter((p) => !canonicalPaths.includes(p) && !ALLOWED_SITEMAP_ONLY.includes(p));
  const canonicalExtra = canonicalPaths.filter((p) => !sitemapPaths.includes(p));
  check(sitemapExtra.length === 0,
    `every SITEMAP_ENTRIES path is in CANONICAL_PATHS or the named allowlist (${ALLOWED_SITEMAP_ONLY.join(', ')})${sitemapExtra.length ? ' :: ' + sitemapExtra.join(', ') : ''}`);
  check(canonicalExtra.length === 0,
    `every CANONICAL_PATHS path is in SITEMAP_ENTRIES${canonicalExtra.length ? ' :: ' + canonicalExtra.join(', ') : ''}`);
}

console.log('\nRate limiter: wrangler.jsonc vs worker.ts literals (round 14, R1g-1)');
// The 100/60 s figure is written out as a literal in three places in worker.ts (the
// enforcement comment, the RateLimit-Policy header, and the 429 body) and none of them
// read the wrangler.jsonc binding that actually sets the limit. A change to the binding
// would leave every one of those three sentences advertising a number nobody enforces.
{
  const wranglerPath = join(ROOT, 'turva-worker/wrangler.jsonc');
  const wranglerText = readFileSync(wranglerPath, 'utf8');
  const rlM = wranglerText.match(/"name":\s*"RATE_LIMITER"[\s\S]{0,200}?"simple":\s*\{\s*"limit":\s*(\d+),\s*"period":\s*(\d+)\s*\}/);
  const rlLimit = rlM ? Number(rlM[1]) : null;
  const rlPeriod = rlM ? Number(rlM[2]) : null;
  check(rlLimit !== null && rlPeriod !== null,
    `wrangler.jsonc RATE_LIMITER simple.limit/period parsed (limit=${rlLimit}, period=${rlPeriod})`);
  if (rlLimit !== null && rlPeriod !== null) {
    check(src.worker.text.includes(`'"default";q=${rlLimit};w=${rlPeriod}'`),
      `worker.ts RateLimit-Policy header literal matches wrangler.jsonc (q=${rlLimit};w=${rlPeriod})`);
    const rlWording = `${rlLimit} requests per ${rlPeriod} seconds`;
    // Tek-475: this used to count the whole file, so it stayed green
    // on two incidental hits (the release-header comment, an old blog post) even if the
    // 429 body itself lost the number. Narrowed to the limiter's own response code: the
    // enforcement comment above env.RATE_LIMITER.limit() through the 429 Response() call
    // itself, the two places this check's own message already claimed to cover.
    const rlBlockStart = '// Apply the declared RateLimit policy:';
    const rlBlockEnd = ', { status: 429, headers: rlHeaders });';
    const rlBlockFrom = src.worker.text.indexOf(rlBlockStart);
    const rlBlockToRaw = rlBlockFrom >= 0 ? src.worker.text.indexOf(rlBlockEnd, rlBlockFrom) : -1;
    const rlBlockTo = rlBlockToRaw >= 0 ? rlBlockToRaw + rlBlockEnd.length : -1;
    check(rlBlockFrom >= 0 && rlBlockTo > rlBlockFrom,
      `worker.ts: the rate limiter's own enforcement comment and its 429 Response() are both found`);
    const rlBlock = rlBlockTo > rlBlockFrom ? src.worker.text.slice(rlBlockFrom, rlBlockTo) : '';
    const rlHedged = 'about ' + rlWording;
    const rlWordingCount = (rlBlock.match(new RegExp(rlHedged.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')) || []).length;
    check(rlWordingCount >= 2,
      `worker.ts's rate limiter code states "${rlHedged}" at least twice, in its own enforcement comment and its own 429 body (saw ${rlWordingCount})`);
  }
}

console.log('\nCurrency symbol matches facts.prices.currency (round 14, R2a-3)');
// facts.prices.currency is read by NAME in several places (see priceKeys above) but its
// VALUE was compared to nothing on a static run: every euro figure in worker.ts uses a
// literal "€", never facts.prices.currency. If the currency were ever changed in
// facts.json, nothing here would notice the symbols in worker.ts still say euro.
{
  const CURRENCY_SYMBOL = { EUR: '€', USD: '$', GBP: '£' };
  const cur = facts.prices.currency;
  check(cur === 'EUR', `facts.prices.currency is EUR (saw ${JSON.stringify(cur)})`);
  const symbol = (CURRENCY_SYMBOL as Record<string, string | undefined>)[cur];
  check(!!symbol, `a symbol is known for facts.prices.currency ${JSON.stringify(cur)}`);
  if (symbol) {
    // A bare "$" would match every template-literal interpolation ("${...}") in this
    // file, so a stray currency symbol is one immediately followed by a digit, the shape
    // a price actually takes, never a bare occurrence.
    // Two or more consecutive digits, not one: a bare "$1" or "$2" in this file is a
    // regex replacement backreference (String.prototype.replace's '$1'), not a price, and
    // an earlier version of this check flagged one inside an unrelated mailto: linkifier.
    const strayFound = Object.entries(CURRENCY_SYMBOL).filter(([k]) => k !== cur)
      .filter(([, s]) => new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\d{2,}').test(src.worker.text))
      .map(([k]) => k);
    check(strayFound.length === 0,
      `worker.ts prices no service in a currency symbol other than ${symbol}${strayFound.length ? ' :: found ' + strayFound.join(', ') : ''}`);
    const priceVals = Object.entries<any>(facts.prices).filter(([k]) => k !== 'currency').map(([, v]) => v);
    const missingSymbol = priceVals.filter((v) => !src.worker.text.includes(`${symbol}${v.toLocaleString('en-US')}`));
    check(priceVals.length > 0 && missingSymbol.length === 0,
      `every facts.prices amount appears in worker.ts written with ${symbol}${missingSymbol.length ? ' :: missing ' + missingSymbol.join(', ') : ''}`);
  }
}

console.log('\nAutolink: bare hosts in the served markdown (round 18, S5-1)');
// renderInline() links protocol-less "label.label/path" strings. A reverse-DNS
// identifier has that exact shape, and two MCP metadata keys in a blog post rendered
// as links to a host that does not resolve. worker.ts now requires the last label to
// be in AUTOLINK_TLDS. That alone would fail SILENTLY on a new top-level domain: the
// link would just stop being a link, and nothing would say so. This gate is the loud
// half. Every autolink-shaped string in the served markdown must either end in a
// declared top-level domain or be named in AUTOLINK_NOT_HOSTS, so adding a link with a
// new top-level domain fails here instead of shipping as plain text.
{
  const setOf = (name: string) => {
    const m = src.worker.text.match(new RegExp('const ' + name + ' = new Set\\(\\[([^\\]]*)\\]\\)'));
    return m ? [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]) : null;
  };
  const tlds = setOf('AUTOLINK_TLDS');
  const notHosts = setOf('AUTOLINK_NOT_HOSTS');
  check(Array.isArray(tlds) && tlds.length > 0, `AUTOLINK_TLDS parsed from worker.ts (${tlds ? tlds.length : 0} top-level domains)`);
  check(Array.isArray(notHosts), `AUTOLINK_NOT_HOSTS parsed from worker.ts (${notHosts ? notHosts.length : 0} declared non-hosts)`);
  if (tlds && notHosts) {
    const pmStart = src.worker.text.indexOf('const PAGE_MARKDOWN');
    const pmEnd = src.worker.text.indexOf('const META_BY_PATH');
    const markdown = src.worker.text.slice(pmStart, pmEnd);
    check(pmStart > 0 && pmEnd > pmStart, 'PAGE_MARKDOWN block located for the autolink scan');
    // The same shape renderInline matches, minus the leading-boundary group.
    const shape = /(?:^|[\s(])((?:www\.)?[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)+\/[^\s<)"`\]]*)/gi;
    const seen = new Map();
    for (const m of markdown.matchAll(shape)) {
      const raw = m[1].replace(/[.,;:!?]+$/, '');
      const host = raw.split('/')[0];
      const tld = host.slice(host.lastIndexOf('.') + 1).toLowerCase();
      if (!tlds.includes(tld)) seen.set(raw, tld);
    }
    const undeclared = [...seen.keys()].filter((r) => !notHosts.includes(r));
    check(undeclared.length === 0,
      'every autolink-shaped string in PAGE_MARKDOWN ends in a declared top-level domain or is named in AUTOLINK_NOT_HOSTS'
      + (undeclared.length ? ' :: undeclared ' + undeclared.slice(0, 5).join(', ') : ''));
    const stale = notHosts.filter((r) => !markdown.includes(r));
    check(stale.length === 0,
      'every AUTOLINK_NOT_HOSTS entry still occurs in PAGE_MARKDOWN, so the list cannot outlive its reason'
      + (stale.length ? ' :: gone ' + stale.join(', ') : ''));
  }
}

console.log('\nEuro amounts in the page prose (PAGE_MARKDOWN), bound to facts.json');
// Audit 2026-12-03 (koodi-verify-ja-faktat-10). Euro amounts were bound to facts.json on the named price surfaces
// (og cards, meta fields, the buyer guide answer, the home and /services render, llms.txt) but no check read every
// EUR amount in the page prose, so a stray or stale price in one paragraph passed. Every euro amount in PAGE_MARKDOWN
// must be a facts.json price or a bundled price, except the named entries below. An entry is [page, listed amounts,
// reason]; a null amount list exempts the whole page. Each entry must still match something, so the list cannot
// outlive its reason, and a floor of read amounts keeps the pattern from going quiet.
{
  const pmText = src.worker.text.slice(src.worker.text.indexOf('const PAGE_MARKDOWN = {'), src.worker.text.indexOf('\nconst PRIMARY_PATHS'));
  const pmKeyList = [...pmText.matchAll(/\n  "(\/[a-z0-9/-]*)": `/g)].map((m) => ({ key: m[1], at: m.index as number }));
  const allowedAmounts = new Set<number>([
    ...Object.entries(facts.prices || {}).filter(([k, v]) => k !== 'currency' && typeof v === 'number').map(([, v]) => v as number),
    ...(facts.bundledImplementation || []).filter((b: { price?: unknown }) => typeof b.price === 'number').map((b: { price: number }) => b.price),
  ]);
  const EURO_EXEMPT: Array<[string, string[] | null, string]> = [
    // Dated history: the post records the old price and the 2026-08-21 correction, so old amounts are the record.
    ['/blog/finishing-the-optional-commerce-checks', null, 'dated blog history, quotes the price before the 2026-08-21 correction'],
    // The fictional example report: the product prices in it belong to an invented shop, not to turva.dev.
    ['/samples/audit-report', ['0,42', '0,00'], 'fictional sample report, prices of an invented shop'],
    // Tek-1038: the home page's hero card is the same fictional example, marked as such, so the same two amounts.
    // Tek-1018 removed this exemption with the old finding card; this restores it for the new card.
    ['/', ['0,42', '0,00'], 'fictional example from the sample report, on the home hero card'],
    // 2026-12-22: the post states what four model runs cost, per repo and in total. They are run costs, not turva.dev prices.
    ['/blog/zero-findings-one-day-six-the-next', ['9,59', '2,96', '6,41', '5,82', '24,78'], 'model cost of the four Strix runs, not a turva.dev price'],
  ];
  // Workspace audit E4 (2026-12-04): the euro sign before the figure, EUR before it and the euro sign after it are all
  // read, and a decimal part such as .50 stays in the captured text, so '€4,300.50' is read as 4,300.50 and not as 4,300.
  const amountRe = [
    /(?<![\d,.])€\s?(\d{1,3}(?:,\d{3})+|\d+)(\.\d{1,2})?(?![\d])/g,
    /(?<![\d,.])(\d{1,3}(?:[,\u00a0 ]\d{3})+|\d+(?:,\d{1,2})?)\s?EUR\b/g,
    /\bEUR\s?(\d{1,3}(?:[,\u00a0 ]\d{3})+|\d+)(\.\d{1,2})?(?![\d])/g,
    /(?<![\d,.])(\d{1,3}(?:[,\u00a0 ]\d{3})+|\d+)(\.\d{1,2})?\s?€/g,
  ];
  let read = 0;
  const stray: string[] = [];
  const used = new Set<string>();
  pmKeyList.forEach((kk, i) => {
    const body = pmText.slice(kk.at, i + 1 < pmKeyList.length ? pmKeyList[i + 1].at : pmText.length);
    for (const re of amountRe) {
      for (const m of body.matchAll(re)) {
        read++;
        const raw = m[1] + (m[2] || '');
        const asNumber = /^\d{1,3}([,\u00a0 ]\d{3})+$/.test(raw) || /^\d+$/.test(raw) ? Number(raw.replace(/[,\u00a0 ]/g, '')) : NaN;
        if (allowedAmounts.has(asNumber)) continue;
        const ex = EURO_EXEMPT.find((e) => e[0] === kk.key && (e[1] === null || e[1].includes(raw)));
        if (ex) { used.add(ex[0] + '|' + (ex[1] === null ? '' : raw)); continue; }
        stray.push(`${kk.key} ${m[0]}`);
      }
    }
  });
  const unusedExempt = EURO_EXEMPT.filter((e) => e[1] === null ? !used.has(e[0] + '|') : !e[1].every((a) => used.has(e[0] + '|' + a)));
  check(pmKeyList.length > 20 && read >= 20 && stray.length === 0,
    `every euro amount in PAGE_MARKDOWN is a facts.json price or a bundled price (${[...allowedAmounts].join(', ')}), outside ${EURO_EXEMPT.length} named exemptions (${read} amounts read, ${pmKeyList.length} pages${stray.length ? '; stray ' + [...new Set(stray)].slice(0, 6).join(' / ') : ''})`);
  check(unusedExempt.length === 0,
    `every euro exemption still matches an amount on its page, so the list cannot outlive its reason${unusedExempt.length ? ' :: unused ' + unusedExempt.map((e) => e[0]).join(', ') : ''}`);
}

console.log('\nRetest window: the correction add-on exception (Tek-481, Tek-482)');
// Tek-481 gave every served sentence that names the start day of an included retest
// window the exception for the correction add-on: when it is bought, the window starts on
// the day the corrections are delivered, not on the report or first-package day. Eight
// sentences carry it since the Shopify check left (3.218.0; twenty-one before), written by hand across the home and
// /services audit cards, the audit page, a guide, the services skill, the JSON-LD offer and the ACP session. Nothing read
// it back, and the same promise had drifted between two repos once already (the PROMISES
// comment below, 2026-09-10). This gate reads every sentence of worker.ts that names a
// window start and fails when one of them lacks the exception, and it fails when fewer
// sentences than the measured floor name a start at all, so a rewording that slips past
// the pattern is loud rather than silently unread.
{
  const START = /re-scan within 30 days of the report|within 14 days of (that|the) (first )?(package|delivery)|within 14 days of the day the first four arrive/i;
  const EXC = /delivered corrections|corrections are delivered/i;
  const FLOOR = 8; // measured 2026-10-31 on v3.218.0: 8 sentences, all carrying the exception; it was 21 on v3.174.0 until the Shopify check left the site, which took 13 of those sentences with it (Tek-734 point 7)
  const found = [];
  const missing: string[] = [];
  src.worker.text.replace(/\r\n/g, '\n').split('\n').forEach((line: string, i: number) => {
    if (!START.test(line)) return;
    for (const s of line.split(/(?<=[.!?])\s+(?=[A-Z"\[])/)) {
      if (!START.test(s)) continue;
      found.push(i + 1);
      if (!EXC.test(s)) missing.push(`line ${i + 1}: ${s.trim().slice(0, 90)}`);
    }
  });
  check(found.length >= FLOOR,
    `at least ${FLOOR} sentences in worker.ts name the start day of an included retest window (saw ${found.length})`);
  check(missing.length === 0,
    'every sentence naming a retest window start also names the delivered corrections of the correction add-on'
    + (missing.length ? ' :: ' + missing.slice(0, 3).join(' | ') : ''));
}

console.log('\nx402 amounts derive from facts.json eurUsdc (round 18, S6-1)');
// The three x402 offers carry a USDC amount that is the euro price times a rate. The
// rate was baked into the number and named on no served surface, so it aged invisibly.
// facts.json now owns it and this is its reader: each amount is recomputed here, so a
// price change or a rate change that is not carried into X402_MANIFEST fails.
{
  const eu = facts.eurUsdc;
  check(!!eu && typeof eu.rate === 'number' && eu.rate > 0, `facts.json eurUsdc.rate is a positive number (saw ${eu ? JSON.stringify(eu.rate) : 'absent'})`);
  check(!!eu && isRealIsoDate(String(eu.measuredAt)), `facts.json eurUsdc.measuredAt is a real ISO date (saw ${eu ? JSON.stringify(eu.measuredAt) : 'absent'})`);
  // The rate is read by hand, so its age has a bound (Tek-1032 K13). VERIFY_NOW pins the clock here as it does above.
  const age = rateAge(String(eu?.measuredAt), process.env.VERIFY_NOW ? new Date(process.env.VERIFY_NOW) : new Date());
  check(age.state !== 'fail', `facts.json eurUsdc.measuredAt is a real date, not later than tomorrow in UTC and under ${RATE_FAIL_DAYS} days old (saw ${age.days} days)`);
  if (age.state === 'note') console.log(`  note  the EUR/USDC rate is ${age.days} days old: read it again, because this run fails from ${RATE_FAIL_DAYS} days on (note from ${RATE_NOTE_DAYS})`);
  // The key set is NOT named here. The three-key literal was fixed once already
  // (finding B4-19) and grew back into this block, so a fourth priced service or a
  // fourth paid route would have gone unchecked entirely. The set is read from the
  // X402_ROUTES route table, which is what the Worker actually serves, and the manifest
  // is read against it: a new route with no manifest offer fails the run by itself.
  const routeBlock = (() => {
    const i = src.worker.text.indexOf('const X402_ROUTES');
    if (i < 0) return '';
    const j = src.worker.text.indexOf('\n};', i);
    return j < 0 ? '' : src.worker.text.slice(i, j);
  })();
  const agentKeys = [...new Set([...routeBlock.matchAll(/"\/api\/agent\/([a-z0-9-]+)"/g)].map(m => m[1]))];
  check(agentKeys.length > 0, `X402_ROUTES declares at least one payable /api/agent route (saw ${agentKeys.length})`);
  if (eu && eu.rate) {
    for (const key of agentKeys) {
      const eur = facts.prices[key];
      check(typeof eur === 'number', `facts.json prices carries a EUR price for the payable route ${key} (saw ${JSON.stringify(eur)})`);
      if (typeof eur !== 'number') continue;
      const want = Math.round(eur * eu.rate);
      const res = 'https://turva.dev/api/agent/' + key;
      const m = src.worker.text.match(new RegExp('"amount": "(\\d+)",[\\s\\S]{0,120}?"resource": "' + res + '"'));
      check(!!m, `X402_MANIFEST declares an amount for ${key}`);
      if (m) {
        const got = Number(m[1]) / 1e6;
        check(got === want, `x402 ${key} amount ${got} USDC == round(${eur} EUR * ${eu.rate}) = ${want}`);
        check(src.worker.text.includes(`(\u20ac${eur.toLocaleString('en-US')} / ${want} USDC)`),
          `the ${key} offer description states \u20ac${eur.toLocaleString('en-US')} / ${want} USDC`);
      }
    }
    // The manifest names the rate and the day it was read (Tek-500), so a reader can tell a stale
    // conversion from a price. Both come from facts.json, which keeps the prose one copy of the rate.
    // facts.json holds a JSON number, and the prose writes it with a decimal comma like the site's other texts (Tek-1095).
    const rateText = String(eu.rate).replace('.', ',');
    check(src.worker.text.includes(`converted at ${rateText} USDC per EUR, the rate read on ${eu.measuredAt}`),
      `x402 manifest priceNote states the facts.json rate ${rateText} and its date ${eu.measuredAt}`);
  }
}

console.log('\nAge of every measuredAt in facts.json (note only, no pass or fail)');
// Audit 2026-12-03 (G-176). The dates were checked for being real days and for agreeing with the surfaces that print
// them, but nothing showed how old a measurement is, so the EUR/USDC rate could age for months unseen. This prints the
// age in days of each measuredAt, as a note only: the rate of refresh is the owner's decision and no threshold fails here.
// The one bound is on eurUsdc.measuredAt, in the x402 block above.
{
  const ageLines: string[] = [];
  const walk = (node: unknown, path: string) => {
    if (!node || typeof node !== 'object') return;
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      if (k === 'measuredAt' && typeof v === 'string' && isRealIsoDate(v)) {
        const days = Math.floor((Date.now() - Date.parse(v + 'T00:00:00Z')) / 86400000);
        ageLines.push(`${path ? path + '.' : ''}measuredAt ${v} is ${days} days old`);
      } else walk(v, path ? path + '.' + k : k);
    }
  };
  walk(facts, '');
  for (const l of ageLines) console.log(`  note  facts.json ${l}`);
  if (ageLines.length === 0) console.log('  note  facts.json carries no measuredAt date to age');
}

console.log('\nSigning material is declared where an agent looks (round 18, S6-3)');
// /.well-known/jwks.json and /.well-known/signatures.json are what a reader needs to
// check the four signed manifests, they are live, and /api/v1 names them, but the API
// catalog listed neither. A surface that nothing enumerates is a surface that can be
// removed without anything noticing.
{
  const cat = src.worker.text.slice(src.worker.text.indexOf('const API_CATALOG'), src.worker.text.indexOf('const API_CATALOG') + 6000);
  for (const href of ['https://turva.dev/.well-known/jwks.json', 'https://turva.dev/.well-known/signatures.json']) {
    check(cat.includes(href), `API_CATALOG service-meta names ${href.replace('https://turva.dev', '')}`);
  }
}

console.log('\nSigned surfaces match their stored signature, offline before deploy (Tek-475)');
// Everything above this line, including the declaration check just above, is what the ship script's
// static gate runs before every deploy, and it Die()s on a nonzero exit. Everything from
// if (LIVE) below, including the live signature check further down, only runs AFTER a
// deploy, and on failure it only prints a warning, never Die()s. So the static gate never
// checked a single signature: a signed surface's served bytes could drift away from its own
// stored signature and still pass here. This block closes that gap. It imports worker.ts's
// own default export from its own source text, no copy, no deploy, no network, no private key,
// and calls its own fetch() handler locally for the four signed paths to get the exact bytes
// this ship would serve, then verifies each against the Ed25519 signature and JWKS that
// worker.ts itself already declares. A worker.ts edit not yet followed by a fresh resign now
// fails HERE, before any ship, not only after one (Tek-475).
try {
  const jwksM = src.worker.text.match(/const JWKS_JSON = "((?:[^"\\]|\\.)*)";/);
  const sigsM = src.worker.text.match(/const SIGNATURES_JSON = "((?:[^"\\]|\\.)*)";/);
  if (!jwksM || !sigsM) throw new Error('JWKS_JSON or SIGNATURES_JSON not found in worker.ts');
  const jwksLocal = JSON.parse(new Function('return "' + jwksM[1] + '"')());
  const sigsLocal = JSON.parse(new Function('return "' + sigsM[1] + '"')());
  // WL-28: the key is built from the JWK itself, after kty, crv and alg are checked.
  const keyByKid = Object.fromEntries(jwksLocal.keys.map((k: { kid: string; x: string }) => [k.kid, jwkToEd25519Key(k)]));
  const preDeployCount = Object.keys(sigsLocal.signatures).length;
  check(preDeployCount > 0, `worker.ts SIGNATURES_JSON declares at least one surface to check pre-deploy (saw ${preDeployCount})`);
  // F06: count equality alone passes a dropped path paired with an added query-variant
  // alias of another signed path. Check the exact required set instead.
  {
    const gotPaths = new Set(Object.keys(sigsLocal.signatures));
    const missing = [...REQUIRED_SIGNED_PATHS].filter((x) => !gotPaths.has(x));
    const extra = [...gotPaths].filter((x) => !REQUIRED_SIGNED_PATHS.has(x));
    check(missing.length === 0 && extra.length === 0,
      `pre-deploy: SIGNATURES_JSON carries exactly the required signed-path set (missing: ${missing.join(', ') || 'none'}; extra: ${extra.join(', ') || 'none'})`);
  }
  // Same technique as 5b above, not a plain file:// import of worker.ts. A private mutation gate runs
  // this file inside a sandbox copy that deliberately excludes node_modules, with NODE_PATH
  // pointed at the real one instead (a second private gate copies turva-worker the same way, but its
  // own cases never invoke this file). NODE_PATH is not consulted for ESM import resolution,
  // only for CommonJS require(), so a direct import(file://...worker.js) threw
  // ERR_MODULE_NOT_FOUND on worker.js's own "markdown-parity-check" import inside that sandbox
  // (measured), even though the very same import works from the real tree. createRequire(...)
  // .resolve() DOES follow NODE_PATH, so the bare specifier is pointed at a real file first,
  // the same fix already applied to 5b above.
  const mpcEntry = pathToFileURL(createRequire(join(ROOT, 'turva-worker', 'package.json')).resolve('markdown-parity-check')).href;
  const cssWhatEntry = pathToFileURL(createRequire(join(ROOT, 'turva-worker', 'package.json')).resolve('css-what')).href;
  const workerTextForImport = workerJs.replace('from "markdown-parity-check";', 'from "' + mpcEntry + '";').replace('from "css-what";', 'from "' + cssWhatEntry + '";');
  const { default: workerModule } = await import('data:text/javascript;base64,' + Buffer.from(workerTextForImport).toString('base64'));
  for (const [p, s] of Object.entries<any>(sigsLocal.signatures)) {
    const res = await workerModule.fetch(new Request('https://turva.dev' + p), {});
    const body = Buffer.from(await res.arrayBuffer());
    const pub = keyByKid[s.kid];
    const valid = res.ok && !!pub && edVerify(null, body, pub, Buffer.from(s.signature, 'base64url'));
    check(valid, `pre-deploy: this worker.ts's own served bytes for ${p} still match its own stored signature`);
  }
} catch (e) { bad('pre-deploy signature check: ' + (errWhy(e))); }

console.log('\nNo JavaScript files in the repository (Tek-663, phase W6)');
// Since 2026-10-20 the Worker source, its tests and this checker are TypeScript: src/worker.ts,
// test/*.test.ts and tools/verify.mts. Tek-663 decided that the repository holds no .js, .mjs or
// .cjs file at all. Nothing else would notice one coming back. This walk fails the run and names
// every such file. It skips node_modules, .wrangler and .git at any depth, because they are
// installed or generated, not source. The three scripts the Worker serves to browsers are strings
// inside worker.ts, not files. They are outside this check by design.
{
  const skipDirs = new Set(['node_modules', '.wrangler', '.git']);
  const jsFiles: string[] = [];
  const walk = (dir: string, rel: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (skipDirs.has(e.name)) continue;
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) walk(join(dir, e.name), r);
      else if (/\.[cm]?js$/i.test(e.name)) jsFiles.push(r);
    }
  };
  walk(ROOT, '');
  check(jsFiles.length === 0, 'the repository holds no .js, .mjs or .cjs file outside node_modules, .wrangler and .git'
    + (jsFiles.length ? ' (found: ' + jsFiles.join(', ') + ')' : ''));
}

console.log('\nMTA-STS policy hash, offline');
// The live block reads the same hash only after two DNS lookups, and a lookup that times out
// skips it. The hash needs no network, so it is also checked here, where every ship runs it.
// The TXT id is a cache key that only DNS can show, and stays in the live block.
{
  const staticPolSrc = (src.worker.text.match(/const MTA_STS_POLICY = `([\s\S]*?)`;/) || [])[1] || '';
  const staticPol = staticPolSrc.replace(/\r\n/g, '\n');
  const staticSha = createHash('sha256').update(Buffer.from(staticPol, 'utf8')).digest('hex');
  const staticMs = facts.mtaSts || {};
  check(staticPol.length > 0 && /^version: STSv1$/m.test(staticPol) && /^mode: enforce$/m.test(staticPol) && /^mx:/m.test(staticPol),
    `MTA_STS_POLICY was read from worker.ts (${staticPol.length} characters, STSv1, enforce, at least one mx)`);
  check(staticPol.length > 0 && staticMs.policySha256 === staticSha,
    `facts.json mtaSts.policySha256 == the policy in worker.ts, offline (facts ${String(staticMs.policySha256).slice(0, 16)}..., worker.ts ${staticSha.slice(0, 16)}...)`);
}

// Web Bot Auth (Tek-910). The hosted llms.txt validator signs the requests it sends and the Worker serves a signed key
// directory. Static checks: the signer is passed through fetchLlmsTxt for every hop and both callers pass it, the
// directory route exists, and the public JWK constant is a real key whose kid is the RFC 7638 thumbprint of its x.
// A placeholder is a failure on purpose: shipping one would publish a key nobody holds.
const wbaPubM = src.worker.text.match(/const WBA_PUBLIC_JWK = \{ kty: "OKP", crv: "Ed25519", x: "([^"]*)", kid: "([^"]*)" \};/);
const wbaPub = wbaPubM ? { x: wbaPubM[1], kid: wbaPubM[2] } : null;
{
  const wt = src.worker.text;
  check(/async function fetchLlmsTxt\(host: string, path\?: string, accept\?: string, sign\?: WbaSigner \| null\)/.test(wt)
    && wt.includes('const signed: Record<string, string> = sign ? await sign(new URL(url).host) : {};')
    && /"x-real-ip": VALIDATOR_CLIENT_IP,\s*\.\.\.signed\s*\}/.test(wt),
    'fetchLlmsTxt passes the Web Bot Auth signer through to the headers of every redirect hop');
  check(wt.includes('await fetchLlmsTxt(host, undefined, undefined, wbaSign)') && wt.includes('await fetchLlmsTxt(host, "/", "text/html, */*;q=0.1", wbaSign)'),
    'both validator fetches (llms.txt and the home page) pass the Web Bot Auth signer');
  check(wt.includes('pathLower === "/.well-known/http-message-signatures-directory"') && wt.includes('return serveWbaDirectory(request, env);')
    && wt.includes('"application/http-message-signatures-directory+json"'),
    'the Web Bot Auth key directory route exists at /.well-known/http-message-signatures-directory');
  if (!wbaPub) bad('WBA_PUBLIC_JWK was not found in worker.ts in its documented form');
  else if (wbaPub.x === 'PLACEHOLDER' || wbaPub.kid === 'PLACEHOLDER') bad('WBA_PUBLIC_JWK is a placeholder');
  else {
    const wbaThumb = /^[A-Za-z0-9_-]{43}$/.test(wbaPub.x)
      ? createHash('sha256').update('{"crv":"Ed25519","kty":"OKP","x":"' + wbaPub.x + '"}').digest('base64url') : '';
    check(wbaThumb !== '' && wbaPub.kid === wbaThumb, `WBA_PUBLIC_JWK.kid is the RFC 7638 thumbprint of its x (kid ${wbaPub.kid}, computed ${wbaThumb || 'x is not a 32 byte base64url value'})`);
  }
}

if (LIVE) {
  console.log('\nLive (URLs + signatures)');
  const base = 'https://turva.dev';
  const paths = ['/','/robots.txt','/sitemap.xml','/llms.txt','/llms-full.txt','/openapi.json',
    '/.well-known/api-catalog','/.well-known/ard.json','/.well-known/ai-catalog.json','/.well-known/mcp/server-card.json',
    '/.well-known/agent-card.json','/.well-known/agent-skills/index.json',
    '/.well-known/oauth-authorization-server','/.well-known/oauth-protected-resource',
    '/.well-known/ap2','/.well-known/acp','/.well-known/security.txt','/auth.md','/.well-known/ai.txt','/blog/feed.xml'];
  for (const p of paths) {
    try { const r = await fetch(base+p, {redirect:'follow'}); check(r.ok, `GET ${p} -> ${r.status}`); }
    catch (e) { bad(`GET ${p} -> ${errWhy(e)}`); }
  }
  // Third-party links: the Hardenize and Internet.nl website reports and the scanner's home page. The
  // Internet.nl email report (facts.security.internetnlMail.url) is only compared as text, not fetched.
  for (const u of [H.url, I.url, 'https://isitagentready.com/']) {
    try { const r = await fetch(u, {redirect:'follow'}); check(r.ok, `GET ${u} -> ${r.status}`); }
    catch (e) { bad(`GET ${u} -> ${errWhy(e)}`); }
  }

  // Round 15 P4-2: a CORS preflight is part of the served contract of an agent-api surface.
  // Live, OPTIONS on /api, /openapi.json, /llms.txt and every /.well-known/ manifest fell
  // through to the GET handler and returned the body with no preflight headers, while
  // /x402 and /api/v1 answered 204. Ask the agent-api surfaces in this list the same question. The list is fixed by hand and is not derived
  // from the declared set, so a new surface is preflighted only once it is added here.
  for (const p of ['/api', '/api/v1', '/x402', '/openapi.json', '/llms.txt', '/auth.md',
    '/.well-known/ai-plugin.json', '/.well-known/mcp/server-card.json', '/.well-known/agent-card.json',
    '/.well-known/x402', '/.well-known/api-catalog']) {
    try {
      const r = await fetch(base+p, { method: 'OPTIONS', redirect: 'manual', headers: { origin: 'https://example.com', 'access-control-request-method': 'GET' } });
      // Round 16 (S1-4): the preflight advertises the methods the route honours, so a GET-only
      // surface says GET, OPTIONS and only the x402 roots add POST.
      const want = (p === '/api' || p === '/x402') ? 'GET, POST, OPTIONS' : (p === '/.well-known/mcp/server-card.json' ? 'GET' : 'GET, OPTIONS');
      check(r.status === 204 && r.headers.get('access-control-allow-methods') === want,
        `OPTIONS ${p} -> 204 with preflight headers (saw ${r.status} / ${r.headers.get('access-control-allow-methods')}, want ${want})`);
    } catch (e) { bad(`OPTIONS ${p} -> ${errWhy(e)}`); }
  }
  // Tek-562: the server card is read cross-origin with a conditional request. The GET exposes ETag,
  // the preflight allows If-None-Match, and the live x402 manifest names the mainnet asset "USD Coin".
  try {
    const g = await fetch(base + '/.well-known/mcp/server-card.json', { headers: { origin: 'https://example.com' } });
    check(g.status === 200 && /(^|, *)etag(,|$)/i.test(g.headers.get('access-control-expose-headers') || ''),
      `GET server card exposes ETag to browsers (saw ${g.status} / ${g.headers.get('access-control-expose-headers')})`);
    check(g.headers.get('access-control-allow-methods') === 'GET' && g.headers.get('access-control-allow-headers') === 'Content-Type, If-None-Match',
      `GET server card carries allow-methods GET and allow-headers Content-Type, If-None-Match (saw ${g.headers.get('access-control-allow-methods')} / ${g.headers.get('access-control-allow-headers')})`);
    const o = await fetch(base + '/.well-known/mcp/server-card.json', { method: 'OPTIONS', headers: { origin: 'https://example.com', 'access-control-request-method': 'GET' } });
    check(o.status === 204 && /if-none-match/i.test(o.headers.get('access-control-allow-headers') || '') && /etag/i.test(o.headers.get('access-control-expose-headers') || ''),
      `OPTIONS server card allows If-None-Match and exposes ETag (saw ${o.status} / ${o.headers.get('access-control-allow-headers')} / ${o.headers.get('access-control-expose-headers')})`);
    // Audit round 38, P3 (Tek-1095): the card and the two catalogs are served under their own media types, the card's older alias included.
    for (const [p, type] of [
      ['/.well-known/mcp/server-card.json', 'application/mcp-server-card+json'], ['/.well-known/mcp.json', 'application/mcp-server-card+json'],
      ['/.well-known/ai-catalog.json', 'application/ai-catalog+json'], ['/.well-known/ard.json', 'application/ai-catalog+json'],
    ] as const) {
      const seen = (await fetch(base + p, { redirect: 'follow' })).headers.get('content-type');
      check(seen === type, `GET ${p} is served as ${type} (saw ${seen})`);
    }
    const x = JSON.parse(await (await fetch(base + '/.well-known/x402')).text());
    const main = (x.accepts || []).filter((a: { network?: string; asset: string }) => a.network === 'eip155:8453' && /^0x833589fcd6edb6e08f4c7c32d4f71b54bda02913$/i.test(a.asset));
    check(main.length > 0 && main.every((a: { extra?: { name?: string } }) => (a.extra || {}).name === 'USD Coin'),
      `live x402 manifest: ${main.length} mainnet USDC entries all carry extra.name "USD Coin"`);
  } catch (e) { bad('server card CORS and x402 name: ' + errWhy(e)); }

  // Served site version and CSP hash (audit 2026-12-03, koodi-verify-ja-faktat-04). The version was compared with
  // facts.json only in worker.ts source and package.json, and the CSP hash only in source, so a deploy that served an
  // older build or a changed header passed this live block. Read from what is served: the version the agent card and
  // openapi.json state, and the script-src directive of the response to GET /. facts.json moves with every version
  // bump, so these follow the release without a second edit.
  try {
    const card2 = JSON.parse(await (await fetch(base + '/.well-known/agent-card.json')).text());
    check(card2.version === facts.versions.site, `served agent-card.json version == facts.json versions.site ${facts.versions.site} (saw ${JSON.stringify(card2.version)})`);
    const oa = JSON.parse(await (await fetch(base + '/openapi.json')).text());
    check(oa && oa.info && oa.info.version === facts.versions.site, `served openapi.json info.version == facts.json versions.site ${facts.versions.site} (saw ${JSON.stringify(oa && oa.info && oa.info.version)})`);
    const w2 = src.worker.text;
    const at2 = w2.indexOf('const WEBMCP_SCRIPT = `<script>');
    const from2 = at2 < 0 ? -1 : w2.indexOf('<script>', at2) + '<script>'.length;
    const to2 = from2 < 0 ? -1 : w2.indexOf('<\\/script>', from2);
    check(at2 >= 0 && to2 > from2, 'live CSP check: WEBMCP_SCRIPT body found in worker.ts');
    if (at2 >= 0 && to2 > from2) {
      const hash2 = createHash('sha256').update(w2.slice(from2, to2).replace(/\r\n/g, '\n'), 'utf8').digest('base64');
      const homeRes = await fetch(base + '/');
      const cspHeader = homeRes.headers.get('content-security-policy') || '';
      const scriptSrc = (cspHeader.match(/(?:^|;)\s*script-src ([^;]*)/) || [])[1] || '';
      check(scriptSrc.includes(`'sha256-${hash2}'`) && !scriptSrc.includes(`'unsafe-inline'`),
        `served CSP script-src of / carries the WEBMCP_SCRIPT hash sha256-${hash2} and no 'unsafe-inline' (script-src is "${scriptSrc}")`);
    }
  } catch (e) { bad('served site version and CSP hash: ' + errWhy(e)); }

  // The payable 402 challenges as served (audit 2026-12-03, koodi-verify-ja-faktat-05). The amounts were compared with
  // facts.json only in worker.ts source. Each route in X402_ROUTES is asked once: it must answer 402 and accepts[0].amount
  // must be round(price * eurUsdc.rate) USDC in micro units, the same figure the static block above derives.
  try {
    const w3 = src.worker.text;
    const i3 = w3.indexOf('const X402_ROUTES');
    const j3 = i3 < 0 ? -1 : w3.indexOf('\n};', i3);
    const routeKeys = i3 < 0 || j3 < 0 ? [] : [...new Set([...w3.slice(i3, j3).matchAll(/"\/api\/agent\/([a-z0-9-]+)"/g)].map((m) => m[1]))];
    check(routeKeys.length > 0, `live 402 check: X402_ROUTES keys read from worker.ts (${routeKeys.join(', ') || 'none'})`);
    for (const key of routeKeys) {
      const eur3 = facts.prices[key];
      if (typeof eur3 !== 'number' || !facts.eurUsdc) { bad(`live 402 ${key}: no facts.json price or rate to compare with`); continue; }
      const wantMicro = String(Math.round(eur3 * facts.eurUsdc.rate) * 1e6);
      const r402 = await fetch(base + '/api/agent/' + key);
      const j402: any = await r402.json().catch(() => ({}));
      const gotMicro = j402 && Array.isArray(j402.accepts) && j402.accepts[0] ? j402.accepts[0].amount : undefined;
      check(r402.status === 402 && gotMicro === wantMicro,
        `served /api/agent/${key} answers 402 with accepts[0].amount ${wantMicro} micro-USDC = round(${eur3} EUR * ${facts.eurUsdc.rate}) (saw ${r402.status}, ${JSON.stringify(gotMicro)})`);
    }
  } catch (e) { bad('served x402 challenge amounts: ' + errWhy(e)); }
type FaqLdNode = { '@type'?: string; mainEntity?: { name: string; acceptedAnswer?: { text?: string } }[]; '@graph'?: FaqLdNode } | FaqLdNode[] | null | undefined;
  console.log('\nFAQ published where a reader can see it (B1-03)');
  // Read from the served page, not from worker.ts: a gate that greps the source proves the
  // string is in the source, which was true all along while the reader saw nothing. The
  // list of pages comes from the twins, so a page that stops publishing its FAQ is a
  // missing card here rather than a page nobody checks.
  {
    const faqNodes: (html: string) => { q: string; a: string }[] = (html) => {
      const out = [] as { q: string; a: string }[];
      for (const m of html.matchAll(/<script type="application\/ld\+json">\s*([\s\S]*?)\s*<\/script>/g)) {
        let j; try { j = JSON.parse(m[1].replace(/<\\\/script/g, '</script')); } catch { continue; }
        const walk = (n: FaqLdNode) => {
          if (Array.isArray(n)) { n.forEach(walk); return; }
          if (!n || typeof n !== 'object') return;
          if (n['@type'] === 'FAQPage') for (const q of n.mainEntity || []) out.push({ q: twSquash(q.name), a: twSquash((q.acceptedAnswer || {}).text || '') });
          if (n['@graph']) walk(n['@graph']);
        };
        walk(j);
      }
      return out;
    };
    check(faqPaths.length > 0, `pages publishing a FAQPage, enumerated from the twins (${faqPaths.length})`);
    for (const p of faqPaths) {
      let page;
      try { page = await (await fetch(base + p)).text(); }
      catch (e) { bad(`GET ${p} -> ${errWhy(e)}`); continue; }
      const cards = [...page.matchAll(/<div class="faq">([\s\S]*?)<\/div>/g)];
      check(cards.length === 1, `${p}: exactly one FAQ card on the page (saw ${cards.length})`);
      const vis = cards.length === 1
        ? [...cards[0][1].matchAll(/<p class="q"[^>]*>([\s\S]*?)<\/p>\s*<p>([\s\S]*?)<\/p>/g)].map((m) => ({ q: twHtml(m[1]), a: twHtml(m[2]) }))
        : [];
      const jl = faqNodes(page);
      setSameLive(`${p}: questions on the page vs in the FAQPage`, vis.map((x) => x.q), jl.map((x) => x.q));
      const wrong = jl.filter((n) => !vis.some((v) => v.q === n.q && v.a === n.a));
      check(jl.length > 0 && wrong.length === 0,
        `${p}: every published answer is the text the reader sees${wrong.length ? ' :: ' + wrong.map((x) => x.q).join('; ') : ''}`);
    }
  }
  // The home page's own scanner result, read from the SERVED page (Tek-1038; until then the scan
  // board, Tek-1018). A source read proves the string is in the source, which is a different claim
  // from what a buyer's browser receives. The card is the My own site card of "See what the work
  // looks like": its text carries the total score, the level and the Agent-Native label as one
  // phrase and links the raw response of the measurement day, and the line under it names the
  // scanner and the date. A missing or empty expected value is a FAIL, never a skip.
  try {
    const homeHtml = await (await fetch(base + '/')).text();
    const m = homeHtml.match(/<span class="svc-t">My own site\.<\/span> ([\s\S]*?)<\/p><p class="rc-src">([\s\S]*?)<\/p><\/div>/);
    if (!m) bad('own-site card: the My own site card and its scanner line were not found in the served homepage');
    else {
      const claim = `${iar.score}, ${lvl}, Agent-Native`;
      const raw = `/evidence/isitagentready-turva-dev-${ar}.json`;
      const line = twSquash(twDecode(h1Strip(m[2].replace(/&nbsp;/g, ' '))));
      const wantLine = `isitagentready.com \u00b7 Measured ${ar}`;
      check(typeof iar.score === 'string' && iar.score.length > 0 && typeof lvl === 'string' && lvl.length > 0 && twDecode(h1Strip(m[1])).includes(claim),
        `served own-site card states "${claim}"`);
      check(typeof ar === 'string' && ar.length > 0 && m[1].includes(`href="${raw}"`), `served own-site card links the raw response of ${ar}`);
      check(line === wantLine, `served own-site card line reads "${wantLine}" (saw "${line}")`);
      // The hero carries no score: the card left it, so a score cell or summary that comes back is a second statement of the result.
      check(!/class="rc-(?:sum|score)"/.test(homeHtml), 'served homepage carries no hero score summary (Tek-1038)');
    }
  } catch (e) { bad('own-site card: ' + (errWhy(e))); }

  // --- A2A, WebMCP and the agent skills: three surfaces that SERVE data, none of
  // which was compared to anything before 2026-08-01. The MCP gate below proved that
  // names are not data; these are the same question asked of the other transports.
  // facts.json owns the prices, the business ID and the service set. Every check calls
  // the surface and reads the answer, rather than reading the source that produces it.
  const SERVICES: { id: string; name: string; priceKey: string | null }[] = Array.isArray(facts.services) ? facts.services : [];
  const priceOf = (svc: { priceKey: string | null }) => (svc.priceKey ? facts.prices[svc.priceKey] : 'on request');
  const PRICED = SERVICES.filter((x) => x.priceKey) as { id: string; name: string; priceKey: string }[];
  const euroOf = (key: string) => '€' + facts.prices[key].toLocaleString('en-US');
  // Every length comparison below is guarded by a positive floor as well. Two empty
  // lists compare equal, two empty joins compare equal, and every() over an empty
  // array is true, so an empty facts.json plus an empty answer reads as agreement.
  // The board block above says this in its own comment and the first version of this
  // block did not do it.
  const nonEmpty = SERVICES.length > 0;

  // The My own site card, read in the SERVED markdown twin the way an agent fetches it (Tek-1038;
  // until then the evidence twin of five category rows). The same reader as the static gate.
  try {
    const md = await (await fetch(base + '/', { headers: { accept: 'text/markdown' } })).text();
    const found = ownSiteProblems(md, iar.score, lvl, ar);
    check(found.length === 0, `served markdown twin: the My own site card states the score, the level, the raw response and the line of ${ar}${found.length ? ' :: ' + found.join(' | ') : ''}`);
  } catch (e) { bad('served markdown twin: ' + (errWhy(e))); }

  // EVERY canonical path's markdown twin, not just two of them. Added 2026-08-16 (Tek-237),
  // and this closes round 8 section 3's last open item together with the two checks above it.
  //
  // WHAT THIS ASKS, stated narrowly so it is not read as more than it is. For every path in
  // CANONICAL_PATHS it asks the page the way an agent asks: GET with `accept: text/markdown`.
  // It then checks four things per path. The response is 200. The content type is markdown
  // rather than HTML, because the real failure mode here is silent fallback: a path where
  // negotiation is not wired answers 200 with a full HTML document and looks fine to anything
  // that only checks the status. The body does not start as an HTML document, which catches the
  // same fallback from the other side. And the markdown's first heading matches the served HTML's
  // <h1>, which is what makes this a comparison rather than a liveness probe.
  //
  // WHAT IT DOES NOT ASK. It does not compare the served markdown byte for byte against the
  // PAGE_MARKDOWN twin in worker.ts. That would need a parser for a JS object of template
  // literals, and a parser that is subtly wrong reports subtly wrong results forever. Two
  // paths ARE compared against their source content above, and those two stay the deep check.
  // This is the wide one. Saying which is which is the point: a wide check presented as a deep
  // one is how a gate passes for the wrong reason.
  //
  // WHY IT IS OPT-IN, and this was measured before the check ever ran. The canonical set held 86 paths on
  // 2026-11-07, so two requests each is 172 requests, and this site applies its own advertised rate limit of about
  // 100 requests per 60 s per IP, counted approximately in each Cloudflare location. The zone
  // rule with a 10 minute block (read 2026-09-23: action block, 600 s mitigation) covers only
  // /llms-txt-validator and the parity check's POST, so this sweep meets the Worker's 429 and
  // never that block. A gate that trips the control it is verifying would fail for a reason
  // that has nothing to do with the twins. So it runs only with `--twins`, and it paces itself
  // under the limit. Erik's call
  // 2026-08-16 was to take the three new gates into trial use and drop any that cause trouble;
  // an opt-in flag is what makes dropping it a decision rather than an incident.
  if (LIVE && process.argv.includes('--twins')) try {
    const cpM = src.worker.text.match(/const CANONICAL_PATHS = new Set\(\[([\s\S]*?)\]\)/);
    const paths = cpM ? [...cpM[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]) : [];
    check(paths.length > 2, `CANONICAL_PATHS parsed from worker.ts (${paths.length} paths)`);
    const broken = [];
    const rateLimited = [];
    // 1100 ms between requests: 172 requests (86 paths on 2026-11-07) spread over about 190 s, roughly 55 in any 60 s window.
    // The first version used 700 ms and justified it with this block's own 114 requests alone. An
    // independent review pointed out the obvious omission: the same --live run makes 40 to 65 other
    // requests with no pacing at all, and they share the quota. 55 leaves room for those.
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    for (const pth of paths) {
      try {
        await sleep(1100);
        const r = await fetch(base + pth, { headers: { accept: 'text/markdown' } });
        const ct = (r.headers.get('content-type') || '').toLowerCase();
        const body = await r.text();
        // A 429 is not the same thing as a broken twin, and without that distinction the gate
        // reports its own traffic as a fault in the site. An independent review raised this
        // 2026-08-16: the 700 ms pacing counted only this block's 114 requests, while the same
        // --live run makes 40 to 65 other unpaced requests, all of which count against the same
        // 100/60 s quota. The pacing went up to 1100 milliseconds and a 429 is reported as itself.
        if (r.status === 429) { rateLimited.push(pth); continue; }
        const mdProblem = markdownTwinProblem(pth, r.status); // WL-27: exactly 200, not any 2xx
        if (mdProblem) { broken.push(mdProblem); continue; }
        if (!ct.includes('markdown')) { broken.push(`${pth}: content-type ${ct || 'none'}`); continue; }
        // At the start of the body only: the validator's page names `<!doctype` in a sentence (Tek-1063).
        if (/^\s*<(?:!doctype|html|head|body)/i.test(body)) { broken.push(`${pth}: body is an HTML document`); continue; }
        if (!body.trim()) { broken.push(`${pth}: empty body`); continue; }
        const mdH1 = (body.match(/^#\s+(.+)$/m) || [])[1];
        await sleep(1100);
        const htmlRes = await fetch(base + pth);
        const html = await htmlRes.text();
        // K20 (R24): a 429 on the HTML twin is the limiter and not a broken twin, as on the Markdown side above.
        if (htmlRes.status === 429) { rateLimited.push(pth); continue; }
        const htmlProblem = htmlTwinProblem(pth, htmlRes.status, htmlRes.headers.get('content-type')); // WL-27
        if (htmlProblem) { broken.push(htmlProblem); continue; }
        const htmlH1raw = (html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i) || [])[1];
        if (!mdH1 || !htmlH1raw) { broken.push(`${pth}: no h1 in ${!mdH1 ? 'markdown' : 'html'}`); continue; }
        const norm = (s: string) => h1Decode(h1Strip(s))
          .replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
        if (norm(mdH1) !== norm(htmlH1raw)) broken.push(`${pth}: h1 differs, md "${norm(mdH1)}" vs html "${norm(htmlH1raw)}"`);
      } catch (e) { broken.push(`${pth}: ${errWhy(e)}`); }
    }
    check(paths.length > 2 && broken.length === 0 && rateLimited.length === 0,
      `every canonical path serves a markdown twin whose h1 matches the HTML (${paths.length} paths`
      + `${broken.length ? ', broken: ' + broken.slice(0, 6).join('; ') + (broken.length > 6 ? ` and ${broken.length - 6} more` : '') : ''}`
      + `${rateLimited.length ? `; RATE LIMITED on ${rateLimited.length} paths, this run measured the limiter and not the twins, raise the pacing and re-run` : ''})`);
  } catch (e) { bad('canonical markdown twins: ' + (errWhy(e))); }
  else if (LIVE) console.log('  skip  canonical markdown twins (add --twins; two paced requests per canonical page, see the note above)');

  // A2A HTTP+JSON transport. The card declares three skills and the endpoint answers
  // them, so the question is whether what it answers agrees with facts.json. The skill
  // is named in the request AND read back out of the answer, and the answer must carry
  // exactly one part carrying only that skill's own fields: echoing the requested id
  // beside the union of all three payloads would otherwise satisfy every value check
  // below while answering a different question from the one asked.
  try {
    const a2a = async (skillId?: string | null) => {
      const body = { message: { kind: 'message', role: 'user', messageId: 'verify-' + (skillId || 'none'),
        parts: [{ kind: 'text', text: 'verify' }], ...(skillId ? { metadata: { skillId } } : {}) } };
      const r = await fetch(base + '/v1/message:send', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
      const j: any = await r.json().catch(() => ({}));
      const msg = j.message || {};
      const parts = Array.isArray(msg.parts) ? msg.parts : [];
      return { status: r.status, skills: (msg.metadata || {}).skills, parts, data: (parts[0] || {}).data };
    };
    // One field that belongs to exactly one skill. Present in its own answer, absent
    // from the other two, which is what a union payload cannot satisfy.
    const OWN: Record<string, string> = { services: 'services', 'contact-info': 'email', 'company-info': 'sameAs' };
    const card = JSON.parse(await (await fetch(base + '/.well-known/agent-card.json')).text());
    const cardSkills = (card.skills || []).map((x: { id: string }) => x.id).sort();
    check(cardSkills.length > 0, `A2A card declares skills (${cardSkills.join(', ') || 'none'})`);
    check(cardSkills.join(',') === Object.keys(OWN).sort().join(','),
      `A2A card declares the skills this gate knows how to read (saw [${cardSkills}])`);

    const answers: Record<string, any> = {};
    for (const id of Object.keys(OWN)) {
      const r = await a2a(id);
      answers[id] = r;
      check(r.status === 200 && r.parts.length === 1 && r.data && r.data.skill === id
        && Array.isArray(r.skills) && r.skills.join(',') === id,
        `A2A answers ${id} with one part for the skill it was asked for (status ${r.status}, parts ${r.parts.length}, skill ${JSON.stringify(r.data && r.data.skill)}, metadata ${JSON.stringify(r.skills)})`);
      const own = OWN[id];
      const foreign = Object.entries(OWN).filter(([k]) => k !== id).map(([, f]) => f).filter((f) => r.data && f in r.data);
      check(!!r.data && own in r.data && foreign.length === 0,
        `A2A ${id} carries its own field "${own}" and no other skill's${foreign.length ? ' :: also carries ' + foreign.join(', ') : ''}`);
    }

    const aList = (answers.services.data && Array.isArray(answers.services.data.services)) ? answers.services.data.services : [];
    check(nonEmpty && aList.length === SERVICES.length,
      `A2A services lists all ${SERVICES.length} services (saw ${aList.length})`);
    check(nonEmpty && aList.length === SERVICES.length && aList.map((x: { name: string }) => x.name).join(' | ') === SERVICES.map((x) => x.name).join(' | '),
      `A2A service names == facts.json, in order (saw [${aList.map((x: { name: string }) => x.name).join(', ')}])`);
    for (const want of SERVICES) {
      const got = aList.find((x: { name: string }) => x.name === want.name);
      const p = want.priceKey ? (got && got.price) : (got && got.pricing);
      check(!!got && p === priceOf(want), `A2A services ${want.name} == ${priceOf(want)} (saw ${JSON.stringify(p)})`);
    }
    const pricedA = aList.filter((x: { price?: unknown }) => typeof x.price === 'number').length;
    check(PRICED.length > 0 && pricedA === PRICED.length, `A2A prices exactly ${PRICED.length} of ${aList.length} services (saw ${pricedA})`);
    check(aList.length > 0 && aList.every((x: { price?: unknown; currency?: string }) => typeof x.price !== 'number' || x.currency === facts.prices.currency),
      `A2A priced services all carry currency ${facts.prices.currency}`);

    for (const id of ['contact-info', 'company-info']) {
      const d = answers[id].data || {};
      check(d.businessId === facts.businessId, `A2A ${id} states Business ID ${facts.businessId} (saw ${JSON.stringify(d.businessId)})`);
    }
    // Every channel an agent is handed has to be one it can act on. A bare username is
    // not, and that shipped once inside two quote manifests (v3.73.0).
    const con = answers['contact-info'].data || {};
    check(/^[^@\s]+@[^@\s]+$/.test(String(con.email || '')), `A2A contact-info email is an address (saw ${JSON.stringify(con.email)})`);
    for (const k of ['signal', 'linkedin']) {
      check(/^https:\/\//.test(String(con[k] || '')), `A2A contact-info ${k} is an https URL (saw ${JSON.stringify(con[k])})`);
    }
    // Card and transport must declare the same skills in BOTH directions. Card to
    // transport is the loop above. Transport to card is this: with no skillId the
    // endpoint returns everything it implements, so its own set is readable, and a
    // fourth skill the card never declares would be a surface no agent can find.
    const all = await a2a(null);
    check(Array.isArray(all.skills) && all.skills.length > 0 && all.skills.slice().sort().join(',') === cardSkills.join(','),
      `A2A transport implements exactly the card's skills (transport [${all.skills}], card [${cardSkills}])`);
    check(Array.isArray(all.parts) && all.parts.length === cardSkills.length,
      `A2A returns one part per skill when none is named (saw ${all.parts.length} of ${cardSkills.length})`);
    const bogus = await a2a('trust-and-safety');
    check(bogus.status === 400, `A2A refuses an undeclared skillId with 400 (saw ${bogus.status})`);
  } catch (e) { bad('A2A message:send: ' + (errWhy(e))); }

  // WebMCP in-page tools. Structurally these run in a browser, so a gate is tempted to
  // read WEBMCP_SCRIPT out of worker.ts and call that proof. It is not: the CSP hash
  // gate proves the script is intact in the SOURCE, and what was never proved is what
  // the tools RETURN. So the script is taken from the SERVED page and executed.
  //
  // Executing bytes fetched from the network is the dangerous half of that idea, and
  // node:vm is not a security boundary: any host function handed into the context
  // gives back the host realm through its own .constructor, which was measured working
  // here on 2026-08-01 (fetch.constructor('return process')() returned the real
  // process, and reading a file off the machine followed from it). Two changes make
  // this safe. First, the served script must be byte-identical to WEBMCP_SCRIPT in
  // this repo before a single line of it is executed, so what runs is code already in
  // the tree and the difference this gate exists to find is reported rather than run.
  // Second, the context is built with as few host objects as the script needs: no fetch,
  // no console and no host prototype on the context object (it has a null prototype),
  // the stubs are constructed inside the context from a bootstrap string, and the
  // /services markdown is fetched out here and passed in as a string. Two host
  // constructors, URL and TextEncoder, are still handed in below, and a host constructor
  // reaches the host Function through its own .constructor, so the byte-identity check
  // above is the boundary of this gate and the context is hygiene on top of it.
  try {
    const { createContext, runInContext } = await import('node:vm');
    const homeHtml2 = await (await fetch(base + '/')).text();
    // Every script element, typed or not, plus any external one. The first version
    // skipped elements carrying any type= attribute, so a second modelContext script
    // with type="module", or one loaded with src=, was invisible to a check whose own
    // message claimed the page carries exactly one.
    // A regexp cannot do this job, and two CodeQL alerts said so in a row: browsers
    // accept <SCRIPT> and end tags such as </script foo="bar">, so every pattern that
    // looked right still missed one corner. This scans by index, the way a parser reads
    // this one element: the opening tag ends at the first >, and the element ends at the
    // first </script that is followed by whitespace, a slash or >. It is a scan and not
    // a parser, and the remaining differences from a browser all make this gate louder
    // rather than quieter: a script written inside an HTML comment or inside <textarea>
    // is counted, script data double escaping ends the element early, and an unclosed
    // element is not counted at all. The one case that can still hand this gate a wrong
    // body is an unclosed <script inside a comment, and the byte-identity check below
    // is what catches that.
    const scriptElements: (html: string) => { attrs: string; body: string }[] = (html) => {
      const low = html.toLowerCase();
      const out = [];
      let i = 0;
      while ((i = low.indexOf('<script', i)) !== -1) {
        const nameEnd = i + 7;
        if (!/[\s/>]/.test(html[nameEnd] || '')) { i = nameEnd; continue; }
        // The opening tag ends at the first > that is NOT inside a quoted attribute
        // value. A hostile read of this function found that case: in
        // <script data-x="a>b" src="https://cdn.example/x.js"> the attribute list was
        // cut at the quoted >, src= fell outside it, and the gate reported "no external
        // script" about a page that loads one. That was the only difference from a
        // browser parser that made this gate quieter instead of louder.
        let openEnd = -1;
        let quote = '';
        for (let j = nameEnd; j < html.length; j++) {
          const ch = html[j];
          if (quote) { if (ch === quote) quote = ''; continue; }
          if (ch === '"' || ch === "'") { quote = ch; continue; }
          if (ch === '>') { openEnd = j; break; }
        }
        if (openEnd === -1) break;
        let close = low.indexOf('</script', openEnd);
        while (close !== -1 && !/[\s/>]/.test(html[close + 8] || '')) close = low.indexOf('</script', close + 8);
        if (close === -1) break;
        const closeEnd = html.indexOf('>', close);
        if (closeEnd === -1) break;
        out.push({ attrs: html.slice(nameEnd, openEnd), body: html.slice(openEnd + 1, close) });
        i = closeEnd + 1;
      }
      return out;
    };
    const allScripts = scriptElements(homeHtml2);
    // \b would also fire on data-src=, so the boundary is spelled out: start of the
    // attribute list, whitespace, a slash, or the quote that closed the previous value.
    const external = allScripts.filter((s) => /(?:^|[\s/"'])src\s*=/i.test(s.attrs));
    // One named exception (Tek-560): the same-origin /nav.js that closes the mobile menu on
    // Escape and when focus leaves it. It is allowed only as exactly src="/nav.js?v=" and the hash that
    // scriptTag adds since v3.316.0, with an empty body, only once, only when the served file is byte-identical
    // to NAV_JS in this repo and has that hash, and only when it never mentions modelContext, so every other
    // external script still fails here.
    const navTags = external.filter((s) => /^\s+src="\/nav\.js\?v=[0-9a-f]{8}"\s+defer\s*$/.test(s.attrs) && s.body === '');
    const otherExternal = external.filter((s) => !navTags.includes(s));
    check(otherExternal.length === 0 && navTags.length <= 1, `served homepage loads no external script other than one /nav.js (saw ${otherExternal.length} other, ${navTags.length} /nav.js)`);
    if (navTags.length === 1) {
      const wNav = src.worker.text;
      const navAt = wNav.indexOf('const NAV_JS = `');
      const navEnd = navAt < 0 ? -1 : wNav.indexOf('`;', navAt);
      const navSource = (navAt < 0 || navEnd < 0) ? null : wNav.slice(navAt + 'const NAV_JS = `'.length, navEnd).replace(/\r\n/g, '\n');
      const navServed = await (await fetch(base + '/nav.js')).text();
      check(!!navSource && navServed === navSource && !navServed.includes('modelContext'), `served /nav.js is byte-identical to NAV_JS in this repo and never mentions modelContext (source ${navSource ? navSource.length : 'n/a'} bytes, served ${navServed.length} bytes)`);
      let navHash = 0x811c9dc5; // FNV-1a over UTF-16 code units, as in scriptTag
      for (let i = 0; i < navServed.length; i++) navHash = Math.imul(navHash ^ navServed.charCodeAt(i), 0x01000193);
      const navWant = (navHash >>> 0).toString(16).padStart(8, '0');
      check(navTags[0].attrs.includes(`?v=${navWant}"`), `the address of /nav.js on the homepage carries the hash of the served file (${navWant})`);
    }
    const inline = allScripts.filter((s) => s.body.includes('modelContext')).map((s) => s.body);
    check(inline.length === 1, `served homepage carries exactly one script mentioning modelContext (saw ${inline.length})`);

    // Source side, sliced the same way the CSP hash check slices it.
    const w = src.worker.text;
    const at = w.indexOf('const WEBMCP_SCRIPT = `<script>');
    const from = at < 0 ? -1 : w.indexOf('<script>', at) + '<script>'.length;
    const to = from < 0 ? -1 : w.indexOf('<\\/script>', from);
    const sourceBody = (at < 0 || to < 0) ? null : w.slice(from, to).replace(/\r\n/g, '\n');
    check(!!sourceBody, 'WEBMCP_SCRIPT body found in worker.ts');

    const servedBody = inline.length === 1 ? inline[0] : null;
    const identical = !!sourceBody && servedBody === sourceBody;
    check(identical, `served WebMCP script is byte-identical to WEBMCP_SCRIPT in this repo${identical ? '' : ` (source ${sourceBody ? Buffer.byteLength(sourceBody, 'utf8') : 'n/a'} bytes, served ${servedBody ? Buffer.byteLength(servedBody, 'utf8') : 'n/a'} bytes)`}`);

    if (identical) {
      const svcMdForTool = await (await fetch(base + '/services', { headers: { accept: 'text/markdown' } })).text();
      const llmsForTool = await (await fetch(base + '/llms.txt')).text();
      // Object.create(null), not {}. createContext contextifies the object it is given,
      // and that object is made in THIS realm, so `this.constructor.constructor` inside
      // the context walks back out to the host Function and reaches process. Measured
      // both ways on 2026-08-01: createContext({}) leaks, createContext(Object.create(null))
      // does not, because a null-prototype object has no constructor to walk.
      const ctx = createContext(Object.create(null));
      ctx.__URL = URL;
      ctx.__TextEncoder = TextEncoder;
      runInContext(`
        globalThis.__md = ${JSON.stringify(svcMdForTool)};
        globalThis.__llms = ${JSON.stringify(llmsForTool)};
        globalThis.__provided = null;
        globalThis.URL = __URL;
        globalThis.TextEncoder = __TextEncoder;
        globalThis.navigator = { modelContext: { provideContext: function (a) { globalThis.__provided = a; } } };
        globalThis.fetch = function (u) { var s = String(u); var llms = s.indexOf('llms.txt') !== -1; var body = llms ? globalThis.__llms : globalThis.__md; var ct = llms ? 'text/plain; charset=utf-8' : 'text/markdown; charset=utf-8'; return Promise.resolve({ ok: true, status: 200, headers: { get: function (k) { return String(k).toLowerCase() === 'content-type' ? ct : null; } }, text: function () { return Promise.resolve(body); } }); };
      `, ctx, { timeout: 5000 });
      runInContext(servedBody!, ctx, { timeout: 5000 });
      const provided = ctx.__provided;
      const tools = (provided && Array.isArray(provided.tools)) ? provided.tools : [];
      check(tools.length > 0, `WebMCP script registers tools when executed (saw ${tools.length})`);
      const byName = Object.fromEntries(tools.map((t: { name: string }) => [t.name, t]));
      const answers: Record<string, any> = {};
      // runInContext's timeout does not cover a promise settled after it returns, so
      // the await gets its own deadline.
      const deadline = <T extends unknown>(p: Promise<T>, ms: number, what: string) => Promise.race([p,
        new Promise<never>((_, rej) => setTimeout(() => rej(new Error('timed out after ' + ms + ' ms')), ms).unref?.())]);
      for (const t of tools) {
        try { answers[t.name] = await deadline(t.execute({}), 10000, t.name); }
        catch (e) { bad(`WebMCP ${t.name} failed when called: ${(e as Error).message}`); }
      }
      check(tools.length > 0 && tools.every((t: { name: string }) => answers[t.name] && typeof answers[t.name] === 'object'),
        `every WebMCP tool returns an object (${tools.map((t: { name: string }) => t.name).join(', ') || 'none'})`);

      const wc = answers.get_contact || {};
      check(!!byName.get_contact && wc.businessId === facts.businessId,
        `WebMCP get_contact Business ID == ${facts.businessId} (saw ${JSON.stringify(wc.businessId)})`);
      check(/^https:\/\//.test(String(wc.signalUrl || '')), `WebMCP get_contact signalUrl is an https URL (saw ${JSON.stringify(wc.signalUrl)})`);
      check(/^https:\/\//.test(String(wc.linkedin || '')), `WebMCP get_contact linkedin is an https URL (saw ${JSON.stringify(wc.linkedin)})`);

      const ws = answers.get_services || {};
      const wp = ws.pricing || {};
      check(!!byName.get_services && wp.currency === facts.prices.currency,
        `WebMCP get_services currency == ${facts.prices.currency} (saw ${JSON.stringify(wp.currency)})`);
      for (const svc of PRICED) {
        const got = (wp[svc.priceKey] || {}).price;
        check(got === facts.prices[svc.priceKey],
          `WebMCP get_services ${svc.priceKey} price == ${facts.prices[svc.priceKey]} (saw ${JSON.stringify(got)})`);
      }
      // R2b14-1 (round 14). The loop above priced each known service but never asked
      // whether wp carried anything else: an extra key, or a missing one, both pass
      // silently, unlike the MCP tools/call sibling below, which enumerates its id set
      // exactly (missing/unknown/duplicated). WebMCP's get_services never represents the
      // quote-on-request services at all here (no id-keyed array, just this pricing
      // object), so the equivalent of the sibling's UNPRICED loop is asserting none of
      // their price keys ever show up in wp either, which the exact-set comparison below
      // already does as a side effect of comparing wpKeys to wantKeys one for one.
      {
        const wpKeys = Object.keys(wp).filter((k) => k !== 'currency' && k !== 'vatIncluded');
        const wantKeys = PRICED.map((s) => s.priceKey);
        const wpSeen = new Set(), wpDupes = [];
        for (const k of wpKeys) { if (wpSeen.has(k)) wpDupes.push(k); else wpSeen.add(k); }
        const wpUnknown = wpKeys.filter((k) => !wantKeys.includes(k));
        const wpMissing = wantKeys.filter((k: string) => !wpKeys.includes(k));
        check(!!byName.get_services && wantKeys.length > 0 && wpKeys.length === wantKeys.length
          && !wpUnknown.length && !wpDupes.length && !wpMissing.length,
          `WebMCP get_services pricing carries exactly the ${wantKeys.length} priced keys, no unpriced service and no stray key (saw [${wpKeys.join(', ')}]`
          + `${wpMissing.length ? ', missing: ' + wpMissing.join(', ') : ''}`
          + `${wpUnknown.length ? ', unknown: ' + wpUnknown.join(', ') : ''}`
          + `${wpDupes.length ? ', duplicated: ' + wpDupes.join(', ') : ''})`);
      }
      // The markdown it hands back is the page a person reads, and the price is bound
      // to its own heading. An unbound search for the amount passed a markdown with
      // the three prices swapped between the three services, because all three numbers
      // were still somewhere on the page.
      const wmd = String(ws.markdown || '');
      check(wmd.length > 0, `WebMCP get_services returns the /services markdown (${Buffer.byteLength(wmd, 'utf8')} bytes)`);
      // Since v3.133.0 (Tek-358) the /services headings carry the page instruction's titles
      // ("Website and API agent-readiness audit", "Ongoing advisory"), so the heading is
      // matched by the service name as a whole word inside it, case-insensitively, and the
      // price still has to open the block directly under that heading.
      for (const svc of PRICED) {
        const re = new RegExp(`##[^\\n]*\\b${svc.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b[^\\n]*\\s+\\*\\*${euroOf(svc.priceKey).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
        check(re.test(wmd), `WebMCP get_services markdown prices ${svc.name} at ${euroOf(svc.priceKey)} under its own heading`);
      }
      const wco = answers.get_company || {};
      check(!!byName.get_company && wco.businessId === facts.businessId,
        `WebMCP get_company Business ID == ${facts.businessId} (saw ${JSON.stringify(wco.businessId)})`);

      // The three reading and navigation tools added in v3.148.0. Each one is called with
      // an empty argument object by the loop above, so the checks here are about what they
      // do with a REAL argument and, for open_page, about where they are allowed to send a
      // person. A navigation tool that accepts a caller-supplied URL is an open redirect,
      // and the agent's input can come from a page, so the surface is an enum and these
      // checks are what hold it to that.
      const wsc = answers.search_content || {};
      check(!!byName.search_content, 'WebMCP registers search_content');
      check(wsc && Array.isArray(wsc.results) && wsc.results.length === 0 && typeof wsc.error === 'string',
        `WebMCP search_content with no query returns an error and no results (saw ${JSON.stringify(wsc.error)})`);
      if (byName.search_content) {
        const hit = await deadline<{ count: number; results: { url?: unknown }[] }>(byName.search_content.execute({ query: 'llms' }), 10000, 'search_content');
        check(hit && hit.count > 0 && Array.isArray(hit.results) && hit.results.length === hit.count,
          `WebMCP search_content finds llms.txt rows in the published index (count ${hit && hit.count})`);
        const badUrl = (hit && hit.results || []).find((r: { url?: unknown }) => !/^https:\/\/turva\.dev\//.test(String(r.url || '')));
        check(!badUrl, `WebMCP search_content returns only turva.dev URLs${badUrl ? ' :: ' + JSON.stringify(badUrl.url) : ''}`);
        const capped = await deadline<{ results: unknown[] }>(byName.search_content.execute({ query: 'a', limit: 3 }), 10000, 'search_content limit');
        check(capped && capped.results.length <= 3, `WebMCP search_content honours limit (asked 3, got ${capped && capped.results.length})`);
      }

      check(!!byName.get_page, 'WebMCP registers get_page');
      if (byName.get_page) {
        const good = await deadline<{ markdown?: string; bytes?: number }>(byName.get_page.execute({ path: '/services' }), 10000, 'get_page');
        // bytes is a byte count, so it is compared to the UTF-8 length and not to the
        // string length. Those two agree only while the page is pure ASCII, and the check
        // read the same wrong number as the tool until 2026-09-09.
        const wantBytes = Buffer.byteLength(String(good && good.markdown || ''), 'utf8');
        check(good && typeof good.markdown === 'string' && good.markdown.length > 0 && good.bytes === wantBytes,
          `WebMCP get_page bytes is the UTF-8 length of the markdown it returned (saw ${good && good.bytes}, utf8 ${wantBytes}, utf16 ${good && String(good.markdown || '').length})`);
        // An agent's argument can come from the page it is reading, so the three shapes that
        // would leave this origin are refused rather than fetched.
        for (const evil of ['//example.com/', 'https://example.com/', 'services', '/\\\\example.com/', '/\\\\/example.com/']) {
          const r = await deadline<{ error?: unknown; markdown?: unknown }>(byName.get_page.execute({ path: evil }), 10000, 'get_page ' + evil);
          check(r && typeof r.error === 'string' && r.markdown === undefined,
            `WebMCP get_page refuses ${JSON.stringify(evil)} and fetches nothing`);
        }
      }

      check(!!byName.open_page, 'WebMCP registers open_page');
      if (byName.open_page) {
        const miss = await deadline<{ error?: unknown; path?: unknown }>(byName.open_page.execute({ page: 'https://example.com/' }), 10000, 'open_page evil');
        check(miss && typeof miss.error === 'string' && miss.path === undefined,
          'WebMCP open_page refuses a URL and exposes only named pages');
        const enumVals = ((byName.open_page.inputSchema || {}).properties || {}).page || {};
        const names = Array.isArray(enumVals.enum) ? enumVals.enum : [];
        check(names.length > 0, `WebMCP open_page declares its pages as an enum (${names.length})`);
        // Every destination it offers has to be a real page of this site, or the tool sends
        // a person to a 404 that no other gate would catch.
        const cpMw = src.worker.text.match(/const CANONICAL_PATHS = new Set\(\[([\s\S]*?)\]\)/);
        const cpForOpen = cpMw ? [...cpMw[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]) : [];
        check(cpForOpen.length > 2, `CANONICAL_PATHS parsed for the open_page check (${cpForOpen.length})`);
        const missing = [];
        for (const n of names) {
          const r = await deadline<{ path?: string }>(byName.open_page.execute({ page: n }), 10000, 'open_page ' + n);
          if (!r || !r.path || !cpForOpen.includes(r.path)) missing.push(n + ' -> ' + JSON.stringify(r && r.path));
        }
        check(!missing.length, `every WebMCP open_page destination is in CANONICAL_PATHS${missing.length ? ' :: ' + missing.join(', ') : ''}`);
      }

      // The same script, run again in an environment that offers ONLY the registerTool
      // interface of document.modelContext. Two things are measured here and in the block
      // below and neither is provable from the source: that every branch registers the same
      // six tools, and that an environment offering several interfaces registers them once
      // and not twice. The second is the one that could cost the public scanner's webMcp
      // pass, because a page that offers the same six tools through two interfaces has
      // offered twelve.
      const ctx2 = createContext(Object.create(null));
      ctx2.__URL = URL;
      ctx2.__TextEncoder = TextEncoder;
      runInContext(`
        globalThis.__md = ${JSON.stringify(svcMdForTool)};
        globalThis.__llms = ${JSON.stringify(llmsForTool)};
        globalThis.__registered = [];
        globalThis.URL = __URL;
        globalThis.TextEncoder = __TextEncoder;
        globalThis.document = { modelContext: { registerTool: function (t) { globalThis.__registered.push(t); } } };
        globalThis.fetch = function () { return Promise.resolve({ ok: true, status: 200, headers: { get: function () { return 'text/markdown; charset=utf-8'; } }, text: function () { return Promise.resolve(globalThis.__md); } }); };
      `, ctx2, { timeout: 5000 });
      runInContext(servedBody!, ctx2, { timeout: 5000 });
      const viaRegister = (ctx2.__registered || []).map((t: { name: string } | null | undefined) => t && t.name);
      const viaProvide = tools.map((t: { name: string }) => t.name);
      check(viaRegister.length === viaProvide.length && viaProvide.every((n: string) => viaRegister.includes(n)),
        `WebMCP registerTool branch registers the same ${viaProvide.length} tools (saw ${viaRegister.length}: ${viaRegister.join(', ') || 'none'})`);

      // The newest interface wins (Tek-1095, P2; until site 3.319.0 the oldest did): window.toolManager,
      // the interface of the WebMCP draft, then document.modelContext, then navigator.modelContext, whose
      // provideContext is the last resort. Each interface keeps a list of its own, so the check names the one
      // that got the tools and not only how many there were.
      const MANAGER = 'globalThis.window = { toolManager: { registerTool: function (t) { globalThis.__got.toolManager.push(t); return Promise.resolve(); } } };';
      const DOCUMENT = 'globalThis.document = { modelContext: { registerTool: function (t) { globalThis.__got.document.push(t); } } };';
      const NAVIGATOR = 'globalThis.navigator = { modelContext: { registerTool: function (t) { globalThis.__got.navigator.push(t); }, provideContext: function (a) { globalThis.__got.provideContext.push.apply(globalThis.__got.provideContext, a.tools); } } };';
      const registeredWith = (offered: string): Record<string, any[]> => {
        const c = createContext(Object.create(null));
        c.__URL = URL;
        c.__TextEncoder = TextEncoder;
        runInContext(`
          globalThis.__got = { toolManager: [], document: [], navigator: [], provideContext: [] };
          globalThis.URL = __URL;
          globalThis.TextEncoder = __TextEncoder;
          ${offered}
        `, c, { timeout: 5000 });
        runInContext(servedBody!, c, { timeout: 5000 });
        return c.__got;
      };
      for (const [label, offered, winner] of [
        ['toolManager, document and navigator', MANAGER + DOCUMENT + NAVIGATOR, 'toolManager'],
        ['document and navigator', DOCUMENT + NAVIGATOR, 'document'],
        ['navigator alone, with registerTool and provideContext', NAVIGATOR, 'navigator'],
      ] as const) {
        const got = registeredWith(offered);
        const counts = Object.entries(got).map(([k, v]) => `${k} ${v.length}`).join(', ');
        check(Object.entries(got).every(([k, v]) => v.length === (k === winner ? viaProvide.length : 0)),
          `WebMCP registers its ${viaProvide.length} tools once, through ${winner}, when the page offers ${label} (${counts})`);
      }
      // The draft's tool object is not the older one: the texts and the schemas sit in naturalLanguageProperties, and
      // effectHint is none for a tool that only reads and modifies for open_page. A tool in the older shape would be refused.
      const draftTools = registeredWith(MANAGER).toolManager;
      const misshapen = draftTools.filter((t) => {
        const p = (t && t.naturalLanguageProperties) || {};
        const old = byName[t && t.name] || {};
        const reads = !!(old.annotations && old.annotations.readOnlyHint);
        return typeof t.execute !== 'function' || t.description !== undefined || t.inputSchema !== undefined
          || !p.description || p.description !== old.description || !p.inputSchema || !p.outputSchema
          || (p.annotations || {}).effectHint !== (reads ? 'none' : 'modifies');
      }).map((t) => String(t && t.name));
      check(draftTools.length === viaProvide.length && viaProvide.every((n: string) => draftTools.some((t) => t.name === n)) && !misshapen.length,
        `WebMCP hands window.toolManager the same ${viaProvide.length} tools in the draft's own shape (saw ${draftTools.length}${misshapen.length ? ', wrong shape: ' + misshapen.join(', ') : ''})`);
    }
  } catch (e) { bad('WebMCP tools: ' + (errWhy(e))); }

  // --- Published price lists. Five documents carry a catalogue of priced services, and until
  // 2026-08-09 nothing compared any of them to facts.json. The service set moved to four priced
  // services and all five stayed at three, including a SIGNED server card whose own
  // serverInfo.description already named the fourth: one document contradicting itself. The change
  // that caused it touched every surface this file already watched and no surface it did not, which
  // is the finding rather than the drift.
  //
  // Enumerate, do not search. The set is read off the document and compared to facts.json PRICED
  // three ways at once: same length, every element found resolves to a member, no member resolved
  // twice. A search for each expected name passes a list that is missing one, and a length check
  // alone passes a list with one name twice and another absent. See /blog/my-gate-could-not-see-a-sixth.
  //
  // These are catalogues and not payable-rail lists, which is why all five belong here. The
  // payable-rail lists, /openapi.json, /.well-known/x402 and the x402 challenge, enumerate the published
  // offer and the challenge's discoverability, and are read by their own blocks, so they are not listed here.
  // None of them verifies that a payment settles: the x402 manifest says so itself and the resource answers
  // 402 regardless (the reads above stop at what is declared and discoverable).
  const priceList = (label: string, found: string[]) => {
    const want = PRICED.map((s) => s.name);
    const seen = new Set(), dupes = [];
    for (const n of found) { if (seen.has(n)) dupes.push(n); else seen.add(n); }
    const unknown = found.filter((n: string) => !want.includes(n));
    const missing = want.filter((n: string) => !found.includes(n));
    const ok = nonEmpty && found.length === want.length && !unknown.length && !dupes.length && !missing.length;
    check(ok, `${label} enumerates exactly the ${want.length} priced services (saw ${found.length}: [${found.join(', ')}]`
      + `${missing.length ? ', missing: ' + missing.join(', ') : ''}`
      + `${unknown.length ? ', unknown: ' + unknown.join(', ') : ''}`
      + `${dupes.length ? ', duplicated: ' + dupes.join(', ') : ''})`);
  };
  const byKey = Object.fromEntries(PRICED.map((s) => [s.priceKey, s.name]));
  // Each surface names the block it owns, so the amount check reads the same object the name
  // check read. An earlier draft re-derived the block with a conditional on the picker function,
  // which is the kind of cleverness this file exists to catch.
  const priceListSurfaces: [string, (d: any) => any, (p: any) => any, (p: any, key: any) => any][] = [
    ['/.well-known/mcp/server-card.json', (d) => (d._meta || d.meta || {}).pricing || {},
      (p) => Object.keys(p).filter((k) => k !== 'currency' && k !== 'vatIncluded').map((k) => byKey[k] || k),
      (p, key) => (p[key] || {}).price],
    ['/.well-known/ap2', (d) => d.pricing || {}, (p) => (p.items || []).map((i: { name: string }) => i.name),
      (p, key) => ((p.items || []).find((i: { name: string }) => i.name === byKey[key]) || {}).price],
    ['/.well-known/mpp', (d) => d.pricing || {}, (p) => (p.items || []).map((i: { name: string }) => i.name),
      (p, key) => ((p.items || []).find((i: { name: string }) => i.name === byKey[key]) || {}).price],
    ['/.well-known/ucp', (d) => ((d.ucp || {}).pricing || {}), (p) => (p.items || []).map((i: { name: string }) => i.name),
      (p, key) => ((p.items || []).find((i: { name: string }) => i.name === byKey[key]) || {}).price],
  ];
  for (const [path, block, names, amountOf] of priceListSurfaces) {
    try {
      const p = block(JSON.parse(await (await fetch(base + path)).text()));
      priceList(path, names(p));
      for (const s of PRICED) check(amountOf(p, s.priceKey) === facts.prices[s.priceKey],
        `${path} prices ${s.name} at ${facts.prices[s.priceKey]} (saw ${JSON.stringify(amountOf(p, s.priceKey))})`);
    } catch (e) { bad(`price list ${path}: ` + (errWhy(e))); }
  }
  // The two signed plugin manifests state the price list as prose for a model to read, so the
  // enumeration is the count of euro amounts plus membership of every one of them. Prose cannot be
  // parsed into a list, but it can be counted, and a fourth service missing from a sentence changes
  // the count.
  for (const path of ['/.well-known/ai-plugin.json', '/.well-known/agent.json']) {
    try {
      const d = JSON.parse(await (await fetch(base + path)).text());
      const desc = String(d.description_for_model || '');
      const amounts: string[] = desc.match(/\u20ac[\d,]+/g) || [];
      check(nonEmpty && amounts.length === PRICED.length,
        `${path} description_for_model states ${PRICED.length} prices (saw ${amounts.length}: [${amounts.join(', ')}])`);
      for (const s of PRICED) check(amounts.includes(euroOf(s.priceKey)),
        `${path} description_for_model prices ${s.name} at ${euroOf(s.priceKey)}`);
    } catch (e) { bad(`plugin manifest ${path}: ` + (errWhy(e))); }
  }

  // Agent skills. This surface has already served the wrong thing once: the services
  // skill listed three offerings on a site that sells five, and it was caught by a
  // person reading (v3.81.0). The index digest is computed at request time from the
  // same string it indexes, so it proves the index and the file agree as served and
  // nothing about drift from facts.json; the content checks below do that work.
  try {
    const idx = JSON.parse(await (await fetch(base + '/.well-known/agent-skills/index.json')).text());
    const skills = Array.isArray(idx.skills) ? idx.skills : [];
    check(skills.length > 0, `agent-skills index lists skills (${skills.map((s: { name: string }) => s.name).join(', ') || 'none'})`);
    const bodies: Record<string, any> = {};
    for (const s of skills) {
      const r = await fetch(base + s.url);
      const text = await r.text();
      bodies[s.name] = text;
      check(r.ok, `agent-skills ${s.name} GET ${s.url} -> ${r.status}`);
      const want = 'sha256:' + createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
      check(!!s.digest && s.digest === want, `agent-skills ${s.name} digest matches the served file (${s.digest === want ? 'ok' : s.digest + ' vs ' + want})`);
    }
    const svcMd = bodies.services || '';
    check(svcMd.length > 0, 'agent-skills services skill was served');
    // Every service in facts.json, and enumerated rather than searched for: the bullets are
    // read out of the file and compared to the set, so an extra offering is as visible
    // as a missing one.
    const bullets = [...svcMd.matchAll(/^- \*\*([^*]+?)\.\*\*/gm)].map((m) => m[1].trim());
    check(nonEmpty && bullets.length === SERVICES.length && bullets.join(' | ') === SERVICES.map((x) => x.name).join(' | '),
      `agent-skills services skill lists exactly the ${SERVICES.length} services, in order (saw [${bullets.join(', ')}])`);
    for (const svc of PRICED) {
      check(svcMd.includes(`**${svc.name}.** ${euroOf(svc.priceKey)}`), `agent-skills services skill prices ${svc.name} at ${euroOf(svc.priceKey)}`);
    }
    // And the reverse, because "on request" is a claim too: no service without a priceKey
    // may acquire a number here.
    for (const svc of SERVICES.filter((x) => !x.priceKey)) {
      check(svcMd.includes(`**${svc.name}.** On request.`), `agent-skills services skill keeps ${svc.name} on request`);
    }
    // Read the form, not the value. An earlier version searched the whole file for the
    // number and passed while the stated Business ID was wrong, because the same digits
    // also sit inside the YTJ register URL two lines down: one occurrence changed, one
    // did not, and a substring search cannot tell a claim from a link. Caught by
    // mutation on 2026-08-01, and it is the same defect as pulling loose integers out
    // of a scanner string.
    const esc = (x: unknown) => String(x).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const bidRe = new RegExp('\\*\\*Business ID[^*]*\\*\\*\\s*' + esc(facts.businessId));
    for (const name of ['contact-info', 'company-info']) {
      const body = bodies[name] || '';
      check(bidRe.test(body), `agent-skills ${name} states Business ID ${facts.businessId} as its own field`);
      const stray = [...body.matchAll(/\*\*Business ID[^*]*\*\*\s*(\S+)/g)].map((m) => m[1]).filter((v) => v !== facts.businessId);
      check(stray.length === 0, `agent-skills ${name} states no other Business ID${stray.length ? ' :: ' + stray.join(', ') : ''}`);
    }
  } catch (e) { bad('agent skills: ' + (errWhy(e))); }

  // Web Bot Auth directory (Tek-910): status, media type, content-digest, the directory's own signature verified with
  // the key it publishes, and that key equal to WBA_PUBLIC_JWK. The signature base is rebuilt here as RFC 9421 section 2.5
  // describes it; the signed authority is the host this run asked.
  try {
    const dirPath = '/.well-known/http-message-signatures-directory';
    const r = await fetch(base + dirPath, { redirect: 'manual', headers: { accept: 'application/http-message-signatures-directory+json' } });
    const bodyBuf = Buffer.from(await r.arrayBuffer());
    check(r.status === 200, `GET ${dirPath} -> ${r.status}`);
    check((r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase() === 'application/http-message-signatures-directory+json', 'the Web Bot Auth directory is served with the media type application/http-message-signatures-directory+json');
    const digest = 'sha-256=:' + createHash('sha256').update(bodyBuf).digest('base64') + ':';
    check(r.headers.get('content-digest') === digest, 'the Web Bot Auth directory content-digest matches its body');
    const dir = JSON.parse(bodyBuf.toString('utf8'));
    const k = dir && Array.isArray(dir.keys) ? dir.keys[0] : null;
    check(!!k && k.kty === 'OKP' && k.crv === 'Ed25519' && !('d' in k), 'the Web Bot Auth directory lists an Ed25519 public key and no private part');
    check(!!k && !!wbaPub && wbaPub.x !== 'PLACEHOLDER' && k.x === wbaPub.x && k.kid === wbaPub.kid, 'the live Web Bot Auth directory key and kid equal WBA_PUBLIC_JWK');
    const input = r.headers.get('signature-input') || '';
    const im = /^sig1=\(("@authority";req "content-digest")\);alg="ed25519";keyid="([^"]+)";nonce="[^"]*";tag="http-message-signatures-directory";created=(\d+);expires=(\d+)$/.exec(input);
    const sm = /^sig1=:([A-Za-z0-9+/=]+):$/.exec(r.headers.get('signature') || '');
    check(!!im && !!k && im[2] === k.kid, 'the Web Bot Auth directory Signature-Input covers "@authority";req and "content-digest" and names the listed key');
    if (im && sm && k) {
      const sigBase = '"@authority";req: ' + new URL(base).host + '\n"content-digest": ' + digest + '\n"@signature-params": ' + input.slice('sig1='.length);
      let sigOk = false;
      try { sigOk = edVerify(null, Buffer.from(sigBase, 'utf8'), createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: k.x }, format: 'jwk' }), Buffer.from(sm[1], 'base64')); } catch { sigOk = false; }
      check(sigOk, 'the Web Bot Auth directory signature verifies with the key the directory publishes');
      const nowSec = Math.floor(Date.now() / 1000);
      check(Number(im[3]) <= nowSec + 60 && Number(im[4]) > nowSec, 'the Web Bot Auth directory signature is current (created not in the future, expires not passed)');
    } else bad('the Web Bot Auth directory carries no Signature header in the form sig1=:...:');
  } catch (e) { bad('Web Bot Auth directory: ' + errWhy(e)); }

  const fetchBytesMcp = async (p: string) => Buffer.from(await (await fetch(base + p)).arrayBuffer());
  // Verify the four signed manifests against the published JWKS. Public-key
  // verification only; the same check anyone can run from these two URLs.
  try {
    const fetchBytes = async (p: string) => Buffer.from(await (await fetch(base + p)).arrayBuffer());
    const jwks = JSON.parse((await fetchBytes('/.well-known/jwks.json')).toString());
    const sigs = JSON.parse((await fetchBytes('/.well-known/signatures.json')).toString());
    // WL-28: the key is built from the published JWK itself, after kty, crv and alg are checked.
    const keyByKid = Object.fromEntries(jwks.keys.map((k: { kid: string; x: string }) => [k.kid, jwkToEd25519Key(k)]));
    // R2b14-2 (round 14). The loop below iterates Object.entries(sigs.signatures) and
    // never checked how many entries that was: a signatures.json that lost every entry
    // would run the loop zero times, issue zero bad() calls, and pass. The expected count
    // is read from worker.ts's own SIGNATURES_JSON rather than hardcoded here, so this
    // cannot itself go stale when a manifest is added to or removed from the signing set.
    {
      const sjM = src.worker.text.match(/const SIGNATURES_JSON = "((?:[^"\\]|\\.)*)";/);
      let wantSigCount = null;
      if (sjM) {
        try {
          const decodedSigJson = new Function('return "' + sjM[1] + '"')();
          wantSigCount = Object.keys(JSON.parse(decodedSigJson).signatures).length;
        } catch (e) { /* leaves wantSigCount null; the check below fails closed on that */ }
      }
      const gotSigCount = Object.keys(sigs.signatures).length;
      check(wantSigCount !== null && wantSigCount > 0 && gotSigCount === wantSigCount,
        `/.well-known/signatures.json carries the same number of entries as worker.ts SIGNATURES_JSON (want ${wantSigCount}, saw ${gotSigCount})`);
      // F06: also require the exact documented set of four paths, live, so a dropped
      // path paired with an added query-variant alias cannot hide behind equal counts.
      {
        const gotPaths = new Set(Object.keys(sigs.signatures));
        const missing = [...REQUIRED_SIGNED_PATHS].filter((x) => !gotPaths.has(x));
        const extra = [...gotPaths].filter((x) => !REQUIRED_SIGNED_PATHS.has(x));
        check(missing.length === 0 && extra.length === 0,
          `live: /.well-known/signatures.json carries exactly the required signed-path set (missing: ${missing.join(', ') || 'none'}; extra: ${extra.join(', ') || 'none'})`);
      }
    }
    for (const [p, s] of Object.entries<any>(sigs.signatures)) {
      const body = await fetchBytes(p);
      const pub = keyByKid[s.kid];
      const valid = !!pub && edVerify(null, body, pub, Buffer.from(s.signature, 'base64url'));
      check(valid, `signature valid: ${p}`);
    }
  } catch (e) { bad('signature verification: ' + (errWhy(e))); }

  // MCP parity: the signed server card must describe the server that is actually
  // running. Nothing else here can see this. The static checks read files, the
  // URL checks read bytes, and the signature check proves the card was not altered
  // in transit, but a card can be perfectly signed and still promise more than the
  // server implements. That is exactly what happened: until 2026-07-24 the card
  // declared resources and prompts capabilities while the live server declared only
  // tools and answered -32601 to both, for weeks, invisibly. So: speak the protocol.
  // The two headings around this block (Tek-845) let tools/vihreys.mjs tell the MCP lane's pass/FAIL
  // lines from the site's other live lines; it reads the lane from this heading to the next one.
  console.log('\nMCP parity (mcp.turva.dev)');
  try {
    const MCP = 'https://mcp.turva.dev/mcp';
    // Revision 2026-07-28 is stateless: no initialize, no Mcp-Session-Id, no GET stream.
    // Identity and capabilities come from server/discover, which servers MUST implement,
    // and every POST must carry the three standard headers plus the _meta envelope. The
    // header and the envelope must agree or the server answers 400 / -32020, so sending
    // them from here also proves that rejection path is wired.
    const REV = '2026-07-28';
    const SERVER_INFO_KEY = 'io.modelcontextprotocol/serverInfo';
    const rpc = async (method: string, params?: object, extraHeaders?: Record<string, string>) => {
      const h = {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': REV,
        'mcp-method': method,
        ...(extraHeaders || {}),
      };
      const body = {
        jsonrpc: '2.0',
        id: 1,
        method,
        params: {
          ...(params || {}),
          _meta: {
            'io.modelcontextprotocol/protocolVersion': REV,
            'io.modelcontextprotocol/clientInfo': { name: 'turva-verify', version: '1' },
            'io.modelcontextprotocol/clientCapabilities': {},
          },
        },
      };
      const r = await fetch(MCP, { method: 'POST', headers: h, body: JSON.stringify(body) });
      const t = await r.text();
      const line = t.match(/^data: (.*)$/m); // Streamable HTTP may answer as SSE
      let parsed = null;
      try { parsed = JSON.parse(line ? line[1] : t); } catch { parsed = null; }
      return { res: r, body: parsed || {}, raw: t };
    };
    // Only the version reads are retried: a freshly deployed Worker or a cached card can lag by
    // seconds. Three reads in all, 5 s apart, every wait printed; a version that is still wrong
    // after the third read fails below as before.
    let card, disc, result, liveInfo;
    let cardBytes: Buffer = Buffer.alloc(0);
    for (let tryN = 0; ; tryN++) {
      // K20 (R23): the first read may come from the answer cache, a re-read must not, or it returns the same bytes three times.
      cardBytes = (tryN === 0
        ? await fetchBytesMcp('/.well-known/mcp/server-card.json')
        : Buffer.from(await (await fetch(base + '/.well-known/mcp/server-card.json', { cache: 'no-store' })).arrayBuffer()));
      card = JSON.parse(cardBytes.toString());
      disc = await rpc('server/discover');
      result = disc.body.result || {};
      liveInfo = (result._meta && result._meta[SERVER_INFO_KEY]) || {};
      const lagging = liveInfo.version !== facts.versions.mcp || ((card.serverInfo || {}).version !== facts.versions.mcp);
      if (!lagging || tryN >= 2) break;
      console.log(`  note  MCP version read differs from facts.json ${facts.versions.mcp} (live ${liveInfo.version}, card ${(card.serverInfo || {}).version}); reading again in 5 s (read ${tryN + 2} of 3)`);
      await new Promise((r) => setTimeout(r, 5000));
    }
    // K11 (P1): the version below is read from cardBytes, and no read of the card in this loop is the request the signature
    // check above made. So the signature of exactly these bytes is checked here, on the first read and on a re-read alike, with
    // the signatures and the keys read fresh as well, because a deploy that moved the card moved its signature with it.
    {
      try {
        const fresh = async (p: string) => JSON.parse(Buffer.from(await (await fetch(base + p, { cache: 'no-store' })).arrayBuffer()).toString());
        const sigsNow = await fresh('/.well-known/signatures.json');
        const why = signedBytesProblem(cardBytes, sigsNow && sigsNow.signatures ? sigsNow.signatures['/.well-known/mcp/server-card.json'] : undefined, await fresh('/.well-known/jwks.json'));
        check(why === null, `signature valid: /.well-known/mcp/server-card.json, the bytes the MCP version is read from${why ? ' (' + why + ')' : ''}`);
      } catch (e) { bad('signature of the MCP server card bytes the version is read from: ' + errWhy(e)); }
    }

    // The same card at the address the accepted proposal reserves, the endpoint URL plus /server-card (audit round 38, P3). The AI Catalog
    // names that address, and the signature checked above covers its bytes only while they are the signed ones. The CORS headers are the
    // four the card's specification requires.
    {
      const at = MCP + '/server-card';
      const type = 'application/mcp-server-card+json';
      const r = await fetch(at, { headers: { origin: 'https://example.com', accept: type } });
      const served = Buffer.from(await r.arrayBuffer());
      check(r.status === 200 && served.equals(cardBytes),
        `GET ${at} serves the signed card byte for byte (saw ${r.status}, ${served.length} bytes, signed card ${cardBytes.length})`);
      check(r.headers.get('content-type') === type && r.headers.get('cache-control') === 'public, max-age=3600',
        `GET ${at} is served as ${type} and may be kept for an hour (saw ${r.headers.get('content-type')} / ${r.headers.get('cache-control')})`);
      const cors = ['allow-origin', 'allow-methods', 'allow-headers', 'expose-headers'].map((k) => r.headers.get('access-control-' + k)).join(' / ');
      check(cors === '* / GET / Content-Type, If-None-Match / ETag', `GET ${at} carries the four CORS headers of its specification (saw ${cors})`);
      const tag = r.headers.get('etag');
      const again = tag === null ? null : await fetch(at, { headers: { 'if-none-match': tag } });
      check(again !== null && again.status === 304, `GET ${at} answers 304 to its own ETag (saw ${again === null ? 'no ETag' : again.status})`);
      const catalog = JSON.parse(await (await fetch(base + '/.well-known/ai-catalog.json', { redirect: 'follow' })).text());
      const named = (catalog.entries || []).filter((e: { type?: string }) => e.type === type).map((e: { url?: string }) => e.url);
      check(named.length === 1 && named[0] === at, `ai-catalog.json names one MCP server card, at ${at} (saw ${named.join(', ') || 'none'})`);
    }

    check(Array.isArray(result.supportedVersions) && result.supportedVersions.includes(REV),
      `server/discover advertises ${REV} (saw ${JSON.stringify(result.supportedVersions)})`);
    check(result.resultType === 'complete',
      `server/discover resultType == complete (saw ${result.resultType})`);
    check(Number.isFinite(result.ttlMs) && (result.cacheScope === 'public' || result.cacheScope === 'private'),
      `server/discover carries the required cache hints (ttlMs ${result.ttlMs}, cacheScope ${result.cacheScope})`);
    check(liveInfo.version === facts.versions.mcp,
      `MCP live version == facts.json ${facts.versions.mcp} (saw ${liveInfo.version})`);
    check(card.serverInfo.version === facts.versions.mcp,
      `server-card version == facts.json ${facts.versions.mcp} (saw ${card.serverInfo.version})`);
    check(card.serverInfo.name === liveInfo.name,
      `server-card name == live name (${card.serverInfo.name})`);

    const cardCaps = Object.keys(card.capabilities || {}).sort();
    const liveCaps = Object.keys(result.capabilities || {}).sort();
    check(cardCaps.join(',') === liveCaps.join(','),
      `capabilities parity: card [${cardCaps}] == live [${liveCaps}]`);
    // Comparing the keys alone let a false value through. @modelcontextprotocol/server sets
    // tools.listChanged to true for a server that never sends the notification, and the card
    // copied it, so card and server agreed on a promise neither kept. Round 20 found this as
    // A1-1 on 2026-09-23. This check compares the whole object and refuses a listChanged
    // true, because this server sends no notifications/tools/list_changed.
    const canon = (v: unknown) => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : x));
    check(canon(card.capabilities || {}) === canon(result.capabilities || {}),
      `capabilities equal field by field: card ${canon(card.capabilities || {})} == live ${canon(result.capabilities || {})}`);
    check(!(result.capabilities && result.capabilities.tools && result.capabilities.tools.listChanged === true),
      `server/discover does not declare tools.listChanged true (saw ${canon(result.capabilities || {})})`);

    // Every capability the card declares must answer its list method. A declared
    // capability that returns -32601 is a declared surface that does not resolve.
    const listMethod: Record<string, string> = { tools: 'tools/list', resources: 'resources/list', prompts: 'prompts/list' };
    for (const cap of cardCaps) {
      const m = listMethod[cap];
      if (!m) { bad(`server-card declares unknown capability "${cap}"`); continue; }
      const r = await rpc(m, {});
      const err = r.body.error;
      check(!err, `declared capability "${cap}" answers ${m}${err ? ' -> ' + err.code + ' ' + err.message : ''}`);
    }
    // And the reverse: a method the card does not declare must NOT quietly work,
    // otherwise the card understates the server and agents never find the surface.
    for (const [cap, m] of Object.entries(listMethod)) {
      if (cardCaps.includes(cap)) continue;
      const r = await rpc(m, {});
      check(!!r.body.error || r.res.status >= 400, `undeclared "${cap}" correctly does not answer ${m}`);
    }

    // The card lists no tools, resources or prompts since site 3.319.0, because the accepted proposal leaves them to the running server. The
    // live tool list used to be compared with the card's; it is compared with the tools this block calls, at the end of the block.
    const listed = ['tools', 'resources', 'prompts'].filter((k) => k in card);
    check(listed.length === 0, `server-card lists no tools, resources or prompts (saw ${listed.join(', ') || 'none'})`);
    const liveList = await rpc('tools/list', {});
    const liveTools = ((liveList.body.result && liveList.body.result.tools) || []).map((t: { name: string }) => t.name).sort();
    // Since turva-mcp 1.5.0 every tool describes its output, and each names the arguments it allows and refuses any other (get_page names path since 1.14.0).
    for (const t of (liveList.body.result && liveList.body.result.tools) || []) {
      check(!!t.outputSchema && t.outputSchema.type === 'object',
        `tools/list ${t.name} declares an outputSchema`);
      check(!!t.inputSchema && t.inputSchema.additionalProperties === false,
        `tools/list ${t.name} inputSchema allows no unknown argument`);
    }

    // A JSON-RPC batch carried many tool calls past a limiter that counts one request, which
    // round 20 found as I-1. This one uses the 2025-era shape, the lane that used to answer it.
    const batchRes = await fetch(MCP, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify([{ jsonrpc: '2.0', id: 1, method: 'tools/list' }, { jsonrpc: '2.0', id: 2, method: 'tools/list' }]),
    });
    const batchBody: any = await batchRes.json().catch(() => ({}));
    check(batchRes.status === 400 && batchBody.error && batchBody.error.code === -32600,
      `a JSON-RPC batch is refused with 400 and -32600 (saw ${batchRes.status} / ${batchBody.error && batchBody.error.code})`);

    // The revision requires MCP-Protocol-Version on a request, and @modelcontextprotocol/server
    // reads the version from the body alone, so a request without the header was served until
    // the Worker began to refuse it. Round 20 found this as D-2.
    const noVerRes = await fetch(MCP, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-method': 'server/discover' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'server/discover', params: { _meta: {
        'io.modelcontextprotocol/protocolVersion': REV,
        'io.modelcontextprotocol/clientCapabilities': {},
      } } }),
    });
    const noVerBody: any = await noVerRes.json().catch(() => ({}));
    check(noVerRes.status === 400 && noVerBody.error && noVerBody.error.code === -32020,
      `a ${REV} request without MCP-Protocol-Version is refused with 400 and -32020 (saw ${noVerRes.status} / ${noVerBody.error && noVerBody.error.code})`);

    // The header/body agreement rule, proven rather than assumed: a POST whose
    // Mcp-Method header contradicts the body must be refused, not served.
    const mismatch = await rpc('tools/list', {}, { 'mcp-method': 'server/discover' });
    check(mismatch.res.status === 400 && mismatch.body.error && mismatch.body.error.code === -32020,
      `header/body mismatch refused with 400 and -32020 (saw ${mismatch.res.status} / ${mismatch.body.error && mismatch.body.error.code})`);

    // GET and DELETE were session operations and no longer exist. They must be
    // refused, not answered with an empty body, which is what the old transport did.
    const getRes = await fetch(MCP, { method: 'GET', headers: { accept: 'application/json, text/event-stream' } });
    check(getRes.status === 405, `GET ${MCP} answers 405 (saw ${getRes.status})`);
    check(getRes.headers.get('allow') === 'POST, OPTIONS',
      `GET ${MCP} names what is allowed (Allow: ${getRes.headers.get('allow')})`);
    const delRes = await fetch(MCP, { method: 'DELETE', headers: { accept: 'application/json, text/event-stream' } });
    check(delRes.status === 405, `DELETE ${MCP} answers 405 (saw ${delRes.status})`);

    // Names are not data. Everything above proves the card and the server agree on
    // WHICH tools exist. Nothing proved what those tools SERVE, and that gap shipped
    // three times: a two-scanner sentence, a commerce sub-score beside the wrong
    // measured date, and a category key that existed on no other surface. Each was caught
    // by a person reading, which is not a gate. So call every data tool and diff the
    // answer against facts.json, which is where these numbers are canonical.
    //
    // Every answer must carry resultType. That field is the lane discriminator, not a
    // formality: measured 2026-08-01, a get_services call sent without the revision
    // envelope lands on the SDK compatibility lane and returns the same 2486 bytes with a
    // 200 and no resultType. A gate that only read the payload would pass while measuring
    // the SDK compatibility lane. That lane is not gone: the legacy lane at the same endpoint still serves
    // 2025-era clients, so the gate has to read the discriminator to know which lane it measured (R4/n32 of the
    // 2026-12-07 outside read).
    // get_page and search_pages are the two tools with an argument: get_page is called with the path of the site's own
    // index and search_pages with a fixed query.
    const TOOL_ARGUMENTS: Record<string, object> = { get_page: { path: '/llms.txt' }, search_pages: { query: 'llms.txt validator' } };
    const called = new Set<string>();
    const callTool = async (name: string) => {
      called.add(name);
      const r = await rpc('tools/call', { name, arguments: TOOL_ARGUMENTS[name] ?? {} }, { 'mcp-name': name });
      const result = r.body.result || {};
      const first = (result.content || [])[0] || {};
      if (r.body.error || first.type !== 'text') {
        bad(`tools/call ${name} -> ${r.res.status} ${JSON.stringify(r.body.error || first)}`);
        return null;
      }
      check(result.resultType === 'complete',
        `tools/call ${name} answers on revision ${REV} (resultType ${JSON.stringify(result.resultType)})`);
      try { return JSON.parse(first.text); } catch { bad(`tools/call ${name} answer is not JSON`); return null; }
    };
    const ints = (v: unknown) => (String(v).match(/\d+/g) || []).map(Number);

    const svc = await callTool('get_services');
    if (svc) {
      check(svc.currency === facts.prices.currency,
        `get_services currency == facts.json ${facts.prices.currency} (saw ${svc.currency})`);
      // Since K10 of round 20 every service names the turva.dev page that describes it, and two
      // name a published sample. A url that does not answer 200 is a declared surface that
      // does not resolve. A fragment names an anchor on the page, so the page itself is read.
      const svcList = svc.services || [];
      check(svcList.length > 0 && svcList.every((s: { url?: unknown }) => typeof s.url === 'string' && s.url.startsWith('https://turva.dev/')),
        `get_services names a turva.dev page for every service`);
      const svcPages = [...new Set<string>(svcList.flatMap((s: { url?: unknown; sample_url?: unknown }) => [s.url, s.sample_url])
        .filter((u: unknown): u is string => typeof u === 'string').map((u: string) => u.split('#')[0]))];
      for (const u of svcPages) {
        const r = await fetch(u, { redirect: 'manual' });
        check(r.status === 200, `get_services page ${u} answers 200 (saw ${r.status})`);
        await r.arrayBuffer().catch(() => null);
      }
      const byId = Object.fromEntries((svc.services || []).map((s: { id: string }) => [s.id, s]));
      // The id list is derived from facts.json rather than written out here. It was a
      // literal ['audit', 'advisory', 'implementation'] until 2026-08-09, so a fourth
      // priced service was invisible to this gate: the loop asked only about the three
      // it already knew, and the count below was a hardcoded 3. Same defect as
      // /blog/my-gate-could-not-see-a-sixth, in a gate that post did not read. priceKey
      // doubles as the MCP service id; the reverse check below keeps the unpriced ones honest.
      for (const s of PRICED) {
        const id = s.priceKey;
        const got = byId[id] && byId[id].price;
        check(got === facts.prices[id],
          `get_services ${id} price == facts.json ${facts.prices[id]} (saw ${JSON.stringify(got)})`);
      }
      // Quote-on-request is a claim in its own right, so the reverse is a check too: a
      // number on either of these two is a price this business never agreed to.
      //
      // B2-11 (round 12, batch E16). These two ids were written out by hand, so a third
      // quote-on-request service would have been unchecked, and facts.json carried no id to
      // derive them from. It does now, and the set comes from there.
      const UNPRICED = SERVICES.filter((x) => !x.priceKey);
      check(UNPRICED.length > 0, `facts.json names at least one quote-on-request service (${UNPRICED.length})`);
      for (const s of UNPRICED) {
        const got = byId[s.id] && byId[s.id].price;
        check(got === 'on request', `get_services ${s.id} stays on request (saw ${JSON.stringify(got)})`);
      }
      const priced = (svc.services || []).filter((s: { price?: unknown }) => typeof s.price === 'number').length;
      check(priced === PRICED.length,
        `get_services prices exactly ${PRICED.length} of ${(svc.services || []).length} services (saw ${priced})`);
      // And the total, which this block printed without comparing it to anything: a seventh
      // service in the answer changed the message and no check.
      check(nonEmpty && (svc.services || []).length === SERVICES.length,
        `get_services answers with exactly the facts.json service set (${SERVICES.length} services, saw ${(svc.services || []).length})`);
      const gotIds = (svc.services || []).map((s: { id: string }) => s.id).sort().join(',');
      const wantIds = SERVICES.map((s) => s.id).sort().join(',');
      check(nonEmpty && gotIds === wantIds,
        `get_services names the facts.json service ids (want [${wantIds}], saw [${gotIds}])`);
      // The bundled add-ons (Tek-317). turva-mcp is a separate repo, so no static check in
      // this file can read it, and an independent reviewer named that gap: the two amounts
      // lived there watched by nothing. They are watched HERE, live, which is the only place
      // this repo can see that server at all. Absent field, wrong price or a missing
      // requires all fail, and so does an add-on the MCP sells without its diagnosis.
      // Same rule for the service catalogue: the advisory deliverable is a monthly
      // measurement shown beside the previous one, not a promise that every cycle reads
      // higher, because /services says in as many words that a higher score is not
      // guaranteed. Measured contradiction, 2026-09-09.
      {
        const svcTxt = JSON.stringify(svc);
        check(!/[Ee]ach scanner cycle reads higher/.test(svcTxt),
          'get_services does not promise that each scanner cycle reads higher than the last');
      }
      // Prices were watched here and the deliverables were not, and they are the same
      // promises /services makes in prose, written by hand in two repos. An outside reader measured the
      // drift 2026-09-10: the audit deliverable had lost the re-scan within 30 days of the
      // report that seven places on the site promise, the advisory deliverable had lost the
      // monthly written summary, and the Shopify retest gave 14 days without naming the day
      // it counts from. A promise carrying a DATE is the kind an agent acts on, so those are
      // the ones read back. This is the only place this repo can see that server at all.
      {
        const PROMISES: [string, RegExp, string][] = [
          ['audit', /re-scan within 30 days of the report/i, 'the re-scan within 30 days of the report'],
          ['audit', /round of written follow-up questions/i, 'the round of written follow-up questions'],
          ['advisory', /monthly re-scan/i, 'the monthly re-scan'],
          ['advisory', /monthly written summary/i, 'the monthly written summary'],
          ['advisory', /quarterly summary/i, 'the quarterly summary'],
          // Tek-481 added the correction add-on exception to both retest windows; Tek-482 reads it back.
          ['audit', /or within 30 days of the delivered corrections when the correction add-on is bought/i, 'the re-scan window of the correction add-on'],
        ];
        for (const [id, re, what] of PROMISES) {
          const one = (svc.services || []).find((x: { id: string; deliverable?: unknown }) => x.id === id);
          check(!!one && re.test(String(one.deliverable || '')),
            `get_services deliverable for ${id} still carries ${what}`);
        }
      }
      const BUN = Array.isArray(facts.bundledImplementation) ? facts.bundledImplementation : [];
      const mb = Array.isArray(svc.bundled_implementation) ? svc.bundled_implementation : [];
      check(BUN.length > 0 && mb.length === BUN.length,
        `get_services lists all ${BUN.length} bundled add-ons (saw ${mb.length})`);
      for (const x of BUN) {
        const got = mb.find((m: { id: string; price?: unknown }) => m.id === x.id);
        check(!!got && got.price === x.price,
          `get_services bundled ${x.id} priced ${x.price} (saw ${JSON.stringify(got && got.price)})`);
        check(!!got && got.requires === x.requires,
          `get_services bundled ${x.id} requires ${x.requires} (saw ${JSON.stringify(got && got.requires)})`);
        check(!!got && got.sold_separately === false,
          `get_services bundled ${x.id} is not sold separately (saw ${JSON.stringify(got && got.sold_separately)})`);
      }
      // Tek-784: the quoted add-ons travel in their own list, with the string on request and never a number.
      const QUO = Array.isArray(facts.quotedAddOns) ? facts.quotedAddOns : [];
      const mq = Array.isArray(svc.quoted_add_ons) ? svc.quoted_add_ons : [];
      check(QUO.length > 0 && mq.length === QUO.length,
        `get_services lists all ${QUO.length} quoted add-ons (saw ${mq.length})`);
      for (const x of QUO) {
        const got = mq.find((m: { id: string }) => m.id === x.id);
        check(!!got && got.name === x.name && got.price === 'on request',
          `get_services quoted ${x.id} named ${x.name}, price on request (saw ${JSON.stringify(got && got.name)}, ${JSON.stringify(got && got.price)})`);
        check(!!got && got.requires === x.requires,
          `get_services quoted ${x.id} requires ${x.requires} (saw ${JSON.stringify(got && got.requires)})`);
        check(!!got && got.sold_separately === false,
          `get_services quoted ${x.id} is not sold separately (saw ${JSON.stringify(got && got.sold_separately)})`);
        check(!!got && got.url === x.url,
          `get_services quoted ${x.id} url ${x.url} (saw ${JSON.stringify(got && got.url)})`);
      }
    }

    // R2b14-3 (round 14). Both blocks below read a scans array with .find(), which
    // returns only the FIRST member whose provider matches and says nothing about the
    // rest: a duplicated or malformed second entry for the same provider would sit right
    // after the one .find() returns and nothing here would see it. Checked once per array
    // (this function covers all four .find() call sites that follow, since each reads the
    // same rdy.scans or secEv.scans snapshot), before any of them run.
    const scansSane = (arr: unknown, label: string) => {
      const list = Array.isArray(arr) ? arr : [];
      const providers = list.map((s) => s && s.provider);
      const seen = new Set(), dupes = [];
      for (const p of providers) { if (seen.has(p)) dupes.push(p); else seen.add(p); }
      check(list.length > 0 && dupes.length === 0 && providers.every((p) => typeof p === 'string' && p.trim()),
        `${label} scans: ${list.length} entries, each names a provider exactly once${dupes.length ? ' :: duplicated ' + dupes.join(', ') : ''}`);
      return list;
    };

    const rdy = await callTool('get_agent_readiness');
    if (rdy) {
      const scanner = facts.agentReadiness.isitagentready;
      check(rdy.measured_at === facts.agentReadiness.measuredAt,
        `get_agent_readiness measured_at == facts.json ${facts.agentReadiness.measuredAt} (saw ${rdy.measured_at})`);
      scansSane(rdy.scans, 'get_agent_readiness');
      const scan = (rdy.scans || []).find((s: { provider?: string }) => s.provider === 'isitagentready.com') || {};
      check(((m) => !!m && m[1] === scanner.score && m[2] === scanner.level)(String(scan.result || '').match(/^(\d+\/\d+), (Level \d+)(?: \([^)]*\))?$/)),
        `get_agent_readiness states ${scanner.score} and ${scanner.level} (saw ${JSON.stringify(scan.result)})`);
      // Read the category set defensively: if facts.json ever loses it, the failure
      // should name that and let the other checks still run, not throw out of the
      // whole MCP block and take thirty passes with it.
      const cats = Array.isArray(scanner.categories) ? scanner.categories : [];
      check(cats.length > 0, 'facts.json records the isitagentready category set');
      const gotCats = scan.categories || {};
      check(cats.length > 0 && Object.keys(gotCats).sort().join(',') === cats.map((c: { id: string }) => c.id).sort().join(','),
        `get_agent_readiness category keys == facts.json [${cats.map((c: { id: string }) => c.id)}] (saw [${Object.keys(gotCats)}])`);
      for (const c of cats) {
        // Shaped, not scraped. Pulling loose integers accepted "100 (4/4 checks failed)"
        // as a pass, and it broke on any added word. The expected value is this category's
        // own score string, not the site total, which is a different number that happens to
        // agree while everything passes. Nothing here computes a score from check counts.
        // Fixed 2026-08-30. The expected value was written here as a literal (100), so the
        // gate held its own copy of a published number: if the number moves, the gate would
        // watch the old value. It is now read from facts.json's per-category field.
        // The form is still checked, because picking out bare integers once accepted a word
        // that reverses the meaning (trap found on 2026-08-01):
        // the comparison is against the whole string and not against numbers found inside it.
        const want = typeof c.score === 'string' ? c.score.trim() : '';
        if (!want) { check(false, `facts.json category ${c.id} carries a score for the MCP comparison`); continue; }
        check(String(gotCats[c.id]) === want,
          `get_agent_readiness ${c.id} == facts.json ${JSON.stringify(want)} (saw ${JSON.stringify(gotCats[c.id])})`);
      }
    }

    const secEv = await callTool('get_security_evidence');
    if (secEv) {
      check(secEv.measured_at === facts.security.measuredAt,
        `get_security_evidence measured_at == facts.json ${facts.security.measuredAt} (saw ${secEv.measured_at})`);
      // The two records state the same measurement in different words on purpose
      // ("all N categories passed" against "N/N categories passed", "98/100" against
      // a score beside a scale), so the numbers are compared and the prose is not.
      scansSane(secEv.scans, 'get_security_evidence');
      const hz = (secEv.scans || []).find((s: { provider?: string }) => s.provider === 'Hardenize') || {};
      const wantHz = ints(facts.security.hardenize.result)[0];
      // The word carries as much of the claim as the number does: reading loose integers
      // passed "N/N categories failed" without complaint.
      const hzM = String(hz.result).match(/^(\d+)\/(\d+) categories passed$/);
      check(Number.isFinite(wantHz) && !!hzM && Number(hzM[1]) === wantHz && Number(hzM[2]) === wantHz,
        `get_security_evidence Hardenize reads ${wantHz}/${wantHz} categories passed (saw ${JSON.stringify(hz.result)})`);
      check(hz.url === facts.security.hardenize.url,
        `get_security_evidence Hardenize url == facts.json (saw ${hz.url})`);
      check(hz.measured_at === facts.security.hardenize.measuredAt,
        `get_security_evidence Hardenize measured_at == facts.json ${facts.security.hardenize.measuredAt} (saw ${hz.measured_at})`);
      const inl = (secEv.scans || []).find((s: { provider?: string }) => s.provider === 'Internet.nl') || {};
      const wantInl = ints(facts.security.internetnl.score);
      check(Number.isFinite(wantInl[0]) && inl.score === wantInl[0],
        `get_security_evidence Internet.nl score == facts.json ${wantInl[0]} (saw ${JSON.stringify(inl.score)})`);
      // Both sides can go missing at once, and then undefined equals undefined: facts
      // losing the "/100" and the served scale disappearing together read as a pass.
      check(Number.isFinite(wantInl[1]) && ints(inl.scale).slice(-1)[0] === wantInl[1],
        `get_security_evidence Internet.nl scale tops out at ${wantInl[1]} (saw ${JSON.stringify(inl.scale)})`);
      check(inl.url === facts.security.internetnl.url,
        `get_security_evidence Internet.nl url == facts.json (saw ${inl.url})`);
      const inlM = (secEv.scans || []).find((s: { provider?: string }) => s.provider === 'Internet.nl (email)') || {};
      const wantInlM = ints(facts.security.internetnlMail.score);
      check(Number.isFinite(wantInlM[0]) && inlM.score === wantInlM[0],
        `get_security_evidence Internet.nl mail score == facts.json ${wantInlM[0]} (saw ${JSON.stringify(inlM.score)})`);
      check(Number.isFinite(wantInlM[1]) && ints(inlM.scale).slice(-1)[0] === wantInlM[1],
        `get_security_evidence Internet.nl mail scale tops out at ${wantInlM[1]} (saw ${JSON.stringify(inlM.scale)})`);
      check(inlM.url === facts.security.internetnlMail.url,
        `get_security_evidence Internet.nl mail url == facts.json (saw ${inlM.url})`);
    }

    const pri = await callTool('get_principles');
    if (pri) {
      // Anchored to the phrase that makes it a claim. A bare includes() would also be
      // satisfied by the digits inside a YTJ register URL, which is the same defect
      // that was measured and fixed in the agent-skills block above on 2026-08-01;
      // nothing in get_principles carries that URL today, so this is closing the door
      // before it opens.
      const priTxt = JSON.stringify(pri);
      check(priTxt.includes(`Business ID ${facts.businessId}`),
        `get_principles states "Business ID ${facts.businessId}" as a claim, not as a URL fragment`);
      // The service promise an agent is told has to be the one a person is told. The
      // /services page says a higher score is not guaranteed, and the audit report
      // template has carried the conditional form since 2026-08-16, but turva-mcp was
      // not in that sweep and kept the unconditional sentence until 2026-09-09. It is
      // checked here because this is the only place this repo can see that server.
      // K11 of round 20 rewrote the rationale in the site's own words, and the anchors the check had
      // read no longer occurred, so it passed whatever the text said (VC-1 of that round). It now reads
      // every sentence of every string the tool returns and fails on a listed promise, below.
      const priStrings: string[] = [];
      const walkPri = (v: unknown) => {
        if (typeof v === 'string') priStrings.push(v);
        else if (v && typeof v === 'object') Object.values(v).forEach(walkPri);
      };
      walkPri(pri);
      // Negative form since the sentence that promised a higher reading was removed: the tool
      // may not carry one of the promises the pattern below lists, and it must have returned the rule strings at all.
      // The pattern is narrow on purpose (K19, 2026-12-12): it does not read other wordings of the same promise.
      // The old form (each such sentence carries the tradeoff clause) passed on an empty list
      // and on any other wording.
      const sentences = priStrings.flatMap((s) => s.split(/(?<=[.!?])\s+/));
      const promises = sentences.filter((s) => /\b(?:reads?|scores?|scored)\s+higher\b|\b(?:score|reading|level)\s+(?:rises|goes up|improves|increases)\b/i.test(s));
      check(priStrings.length >= 12 && promises.length === 0,
        `get_principles has none of the listed higher-reading promises ("reads higher", "scores higher", or a score, reading or level that rises, goes up, improves or increases) (${promises.length} promise(s) in ${sentences.length} sentence(s) from ${priStrings.length} strings, at least 12 strings expected)`);
    }

    // get_contact carries the channels facts.json owns, so the gate compares them there
    // rather than to a second copy. Only the three the tool actually returns are compared:
    // the channels block also holds mastodon, gravatar and github, which are profiles and
    // not ways to start an engagement, and comparing those would fail the tool for not
    // repeating something it never claimed.
    const con = await callTool('get_contact');
    if (con) {
      const conTxt = JSON.stringify(con);
      for (const k of ['email', 'signal', 'linkedin']) {
        check(conTxt.includes(facts.channels[k]),
          `get_contact ${k} == facts.json channels.${k} (${facts.channels[k]})`);
      }
      check(conTxt.includes(facts.businessId),
        `get_contact states business ID ${facts.businessId}`);
      // Since turva-mcp 1.6.0 get_contact also says who runs turva.dev. Its business_id and
      // vat_id are the two identifiers facts.json owns, so they are compared there, and its
      // company_page must be the turva.dev page that states the same business details.
      const op = con.operator || {};
      check(op.business_id === facts.businessId && op.vat_id === facts.vatId,
        `get_contact operator carries business ID ${facts.businessId} and VAT ID ${facts.vatId} (saw ${JSON.stringify([op.business_id, op.vat_id])})`);
      check(op.company_page === 'https://turva.dev/company' && typeof op.run_by === 'string' && op.run_by.length > 0,
        `get_contact operator names who runs turva.dev and links https://turva.dev/company (saw ${JSON.stringify([op.run_by, op.company_page])})`);
      // Since turva-mcp 1.11.0 (Tek-827) get_contact also links the legal page, the home of the imprint and the terms.
      check(op.legal_page === 'https://turva.dev/legal',
        `get_contact operator links https://turva.dev/legal (saw ${JSON.stringify(op.legal_page)})`);
    }

    // Since turva-mcp 1.14.0 (Tek-908) get_page reads one page of turva.dev through a service binding to
    // this Worker. Its answer for /llms.txt is the site's own index, so the gate proves the binding is wired
    // (a missing one answers a tool error), that the status and the byte count are the ones the tool states,
    // and that a path outside turva.dev is refused as a tool error and not read.
    const pg = await callTool('get_page');
    if (pg) {
      check(pg.path === '/llms.txt' && pg.status === 200 && typeof pg.markdown === 'string' && pg.markdown.startsWith('# turva.dev') && pg.bytes === Buffer.byteLength(pg.markdown),
        `get_page /llms.txt answers 200 with the index and its byte count (saw ${JSON.stringify([pg.path, pg.status, pg.bytes])})`);
      check(pg.markdown.includes('https://turva.dev/services.md'), 'get_page /llms.txt carries the markdown address of the services page');
    }
    const pgRefused = await rpc('tools/call', { name: 'get_page', arguments: { path: '//evil.example/x' } }, { 'mcp-name': 'get_page' });
    check(!!pgRefused.body.result && pgRefused.body.result.isError === true,
      `get_page refuses //evil.example/x as a tool error (saw ${JSON.stringify(pgRefused.body.result ? pgRefused.body.result.isError : pgRefused.body.error)})`);

    // Since turva-mcp 1.15.0 (Tek-915) get_page_index reads the same /llms.txt through the same binding and returns it
    // parsed into sections. The gate proves the count is the sum of the listed pages, that every listed path is a path
    // on this site that the index above links as an https://turva.dev address, and that the services page is among them.
    const pgi = await callTool('get_page_index');
    if (pgi) {
      const listed: string[] = Array.isArray(pgi.sections)
        ? pgi.sections.flatMap((s: { pages?: { path?: unknown }[] }) => (s.pages || []).map((p) => String(p.path)))
        : [];
      check(pgi.source === '/llms.txt' && listed.length > 0 && pgi.count === listed.length && typeof pgi.skipped_links === 'number',
        `get_page_index answers the parsed /llms.txt with a count equal to its listed pages (saw ${JSON.stringify([pgi.source, pgi.count, listed.length, pgi.skipped_links])})`);
      check(listed.includes('/services.md'), 'get_page_index lists the markdown address of the services page');
      const unlinked = pg ? listed.filter((p) => !p.startsWith('/') || !pg.markdown.includes('https://turva.dev' + p)) : [];
      check(unlinked.length === 0, `every path get_page_index lists is a turva.dev address of the index (not found: ${unlinked.slice(0, 3).join(', ') || 'none'})`);
    }

    // Since turva-mcp 1.16.0 (Tek-1083) search_pages asks the site's own search through the same binding. The search
    // covers the sitemap pages that have a markdown body. The index lists each of them except the home page, whose
    // twin /index.md is therefore allowed by name (/auth.md has no body here and is not searched).
    const sp = await callTool('search_pages');
    if (sp) {
      const results: { path?: unknown }[] = Array.isArray(sp.results) ? sp.results : [];
      const found = results.map((r) => String(r.path));
      check((sp.answered_by === 'ai_search' || sp.answered_by === 'keyword') && sp.count === results.length && results.length >= 1 && results.length <= 10,
        `search_pages answers 1 to 10 results with their count and the search that answered (saw ${JSON.stringify([sp.answered_by, sp.count, results.length])})`);
      check(found.length > 0 && found.every((p) => p.startsWith('/') && p.endsWith('.md')) && new Set(found).size === found.length,
        `every search_pages path starts with /, ends in .md and is listed once (saw ${found.join(', ') || 'none'})`);
      const indexed = new Set(pgi && Array.isArray(pgi.sections)
        ? pgi.sections.flatMap((s: { pages?: { path?: unknown }[] }) => (s.pages || []).map((p) => String(p.path)))
        : []);
      const unindexed = found.filter((p) => p !== '/index.md' && !indexed.has(p));
      check(found.length > 0 && unindexed.length === 0, `every search_pages path is listed by get_page_index or is /index.md (not listed: ${unindexed.join(', ') || 'none'})`);
    }

    check(liveTools.length > 0 && [...called].sort().join(',') === liveTools.join(','),
      `every tool the live server lists is called above, and no other: called [${[...called].sort()}] == live [${liveTools}]`);

    // The name-agreement rule, proven rather than assumed. Without this a server that
    // ignored Mcp-Name would answer get_services to a header asking for get_principles,
    // and every check above would still pass because the body asked for the right tool.
    const nameMismatch = await rpc('tools/call', { name: 'get_services', arguments: {} }, { 'mcp-name': 'get_principles' });
    check(nameMismatch.res.status === 400 && nameMismatch.body.error && nameMismatch.body.error.code === -32020,
      `Mcp-Name/body mismatch refused with 400 and -32020 (saw ${nameMismatch.res.status} / ${nameMismatch.body.error && nameMismatch.body.error.code})`);
  } catch (e) { bad('MCP parity: ' + (errWhy(e))); }
  console.log('\nMTA-STS and mail DNS, live');

  // --- MTA-STS. The policy is mode: enforce, so a wrong MX list here does not produce an
  // error message, it stops inbound mail: a sender that cannot match the receiving MX against
  // this file refuses to deliver. The four names lived only in MTA_STS_POLICY and nothing
  // compared them to the zone (round 12, B1-17). Three sources are compared here because they
  // can disagree in three ways: DNS is the authority, the constant is the claim in the repo,
  // and the served file is what a sending MTA actually reads.
  try {
    // A dedicated resolver with a short budget, not the default one. c-ares defaults to 5 s per
    // try and several tries per server, so on a machine whose configured server never answers the
    // three attempts below took minutes before the DoH fallback got its turn. 2 s and one try
    // each: three attempts cost six seconds, and a resolver that has not answered in two seconds
    // is not the one this run should wait for.
    const dnsMod = await import('node:dns');
    const dns = new dnsMod.promises.Resolver({ timeout: 2000, tries: 1 });
    const mailDomain = 'turva.dev';
    const polSrc = (src.worker.text.match(/const MTA_STS_POLICY = `([\s\S]*?)`;/) || [])[1] || '';
    // The source is CRLF and a JS template literal is LF at runtime, so the served bytes are
    // LF. RFC 8461 allows either (sts-policy-term = LF / CRLF), so this normalises and
    // everything else has to match exactly.
    const pol = polSrc.replace(/\r\n/g, '\n');
    // \s spans the line break, so ':\s*(.+)' read a value off the NEXT line and passed a policy
    // the receiving end rejects (sts-policy-field-delim is ":" *WSP, and WSP is SP/HTAB only).
    // The trailing [ \t]* is the other half: RFC 8461 allows *WSP after a field, so a stray space
    // must not fail. Both measured 2026-08-10.
    const field = (k: string) => (pol.match(new RegExp('^' + k + ':[ \\t]*(.+?)[ \\t]*$', 'm')) || [])[1];
    const polMx = [...pol.matchAll(/^mx:[ \t]*(\S+)[ \t]*$/gm)].map((m) => m[1].toLowerCase().replace(/\.$/, ''));
    check(field('version') === 'STSv1', `MTA_STS_POLICY version: STSv1 (saw ${JSON.stringify(field('version'))})`);
    check(field('mode') === 'enforce', `MTA_STS_POLICY mode: enforce (saw ${JSON.stringify(field('mode'))})`);
    // RFC 8461 sets no floor for max_age (the text only says implementers SHOULD prefer values
    // as long as is practical), but it does set a ceiling: section 3.2 defines the value as a
    // non-negative integer with a maximum of 31557600. The floor here is the site's own claim,
    // not the RFC's: a policy of 0 seconds would be legal and would mean nothing is cached.
    const maxAge = Number(field('max_age'));
    check(/^\d{1,10}$/.test(field('max_age') || '') && maxAge > 0 && maxAge <= 31557600,
      `MTA_STS_POLICY max_age is a positive integer no greater than the RFC 8461 maximum of 31557600 (saw ${JSON.stringify(field('max_age'))})`);
    check(polMx.length > 0, `MTA_STS_POLICY names at least one mx (saw ${polMx.length})`);

    const zoneMx = (await readRecord('MX', () => dohQuery(mailDomain, 'MX'), () => dns.resolveMx(mailDomain))).map((r: { exchange: string }) => r.exchange.toLowerCase().replace(/\.$/, ''));
    // An mx: entry may be a wildcard covering exactly one label (RFC 8461 section 4.1), so
    // membership is covered-by rather than string equality, and it is read in both directions:
    // every host the zone hands a sender must be allowed by the policy, and every line in the
    // policy must still match something. A one-way check passes a policy with a dead name in it.
    const covers = (pat: string, host: string) => pat.startsWith('*.')
      ? host.endsWith(pat.slice(1)) && host.split('.').length === pat.split('.').length
      : pat === host;
    const uncovered = zoneMx.filter((h: string) => !polMx.some((p) => covers(p, h)));
    const unused = polMx.filter((p) => !zoneMx.some((h: string) => covers(p, h)));
    check(zoneMx.length > 0 && uncovered.length === 0 && unused.length === 0,
      `MTA-STS policy allows exactly the ${mailDomain} MX set, and no line of it is dead (zone: [${zoneMx.join(', ')}], policy: [${polMx.join(', ')}]`
      + `${uncovered.length ? ', MX the policy does not allow: ' + uncovered.join(', ') : ''}`
      + `${unused.length ? ', policy lines matching no MX: ' + unused.join(', ') : ''})`);

    const stsUrl = `https://mta-sts.${mailDomain}/.well-known/mta-sts.txt`;
    // RFC 8461 section 3.3: "Policies fetched via HTTPS are only valid if the HTTP response code
    // is 200 (OK). HTTP 3xx redirects MUST NOT be followed." node fetch follows them by default,
    // so the gate has to refuse them the way a conforming sender does; otherwise it would read a
    // policy through a redirect and report green on a host no sender can fetch from.
    const stsRes = await retryTransient(() => fetch(stsUrl, { redirect: 'manual', headers: { 'cache-control': 'no-cache' } }));
    const stsBody = await stsRes.text();
    check(stsRes.status === 200, `${stsUrl} -> ${stsRes.status} (RFC 8461 accepts 200 only, and no redirect)`);
    check(String(stsRes.headers.get('content-type') || '').startsWith('text/plain'),
      `policy content-type is text/plain (saw ${JSON.stringify(stsRes.headers.get('content-type'))})`);
    const stsNorm = stsBody.replace(/\r\n/g, '\n');
    check(pol.length > 0 && stsNorm === pol,
      `served policy is identical to MTA_STS_POLICY after CRLF normalisation (${stsNorm.length} served vs ${pol.length} in source)`);

    // The TXT id is the cache key. In enforce mode a sender keeps its cached policy until the
    // id changes, so a policy edited without a new id reaches nobody for up to max_age. This
    // proves the record is there and well formed; it cannot prove the id was bumped.
    const txt = (await readRecord('TXT', () => dohQuery(`_mta-sts.${mailDomain}`, 'TXT'), () => dns.resolveTxt(`_mta-sts.${mailDomain}`))).map((r: string[]) => r.join(''));
    const sts = txt.filter((r: string) => r.startsWith('v=STSv1'));
    // RFC 8461 section 3.1: sts-field-delim = *WSP ";" *WSP, extension fields are allowed and
    // field order is not significant. The first regex here was turva's own exact spelling while
    // the message claimed RFC well-formedness, which is a narrower thing wearing a wider name.
    const stsOk = /^v=STSv1(?:[ \t]*;[ \t]*[A-Za-z0-9_.-]+=[^;\s]+)+[ \t]*;?[ \t]*$/.test(sts[0] || '')
      && /(?:^|;)[ \t]*id=[A-Za-z0-9]{1,32}[ \t]*(?:;|$)/.test(sts[0] || '');
    check(sts.length === 1 && stsOk,
      `_mta-sts.${mailDomain} has exactly one STSv1 record carrying an id, per RFC 8461 section 3.1 (saw ${JSON.stringify(txt)})`);

    // And the half the record alone cannot prove. The id is the cache key: a sender keeps its
    // cached policy until the id changes, so a policy edited without a new id reaches nobody
    // for up to max_age, and in enforce mode that is mail that does not arrive. facts.json
    // owns both halves on one line. Editing the policy turns the hash red, and updating the hash
    // to clear it puts the id to bump in Cloudflare DNS under the same cursor. That is a prompt
    // to a person and NOT a check: whoever updates the hash can still leave the id alone, and
    // all four checks here would be green with a changed policy behind an unchanged cache key.
    // Measured 2026-08-10. Deriving the id from the policy would make it a check, and that is a
    // DNS format change and the site owner's decision.
    const ms = facts.mtaSts || {};
    const polSha = createHash('sha256').update(Buffer.from(pol, 'utf8')).digest('hex');
    check(ms.policySha256 === polSha,
      `facts.json mtaSts.policySha256 == the policy in worker.ts (facts ${String(ms.policySha256).slice(0, 16)}..., worker.ts ${polSha.slice(0, 16)}...)`);
    const liveId = ((sts[0] || '').match(/id=([A-Za-z0-9]+)/) || [])[1];
    console.log(`  note  ${dnsSourceLine(dnsSources, DOH)}`);
    check(!!ms.txtId && ms.txtId === liveId,
      `facts.json mtaSts.txtId == the id served in DNS (facts ${JSON.stringify(ms.txtId)}, DNS ${JSON.stringify(liveId)})`);
  } catch (e) {
    const t = transientCode(e);
    if (t) unmet('MTA-STS not measured from this machine: ' + t + '. '
      + (t === 'ESERVFAIL' || t === 'EDOHRCODE' || t === 'EDOHHTTP'
        ? 'A resolver answered with an error code instead of the record, and the retries did not change that, '
        : 'The DNS or HTTPS call timed out after three attempts, ')
      + 'which says nothing about the record. Run this again on a network that '
      + 'resolves, and treat it as a finding only if it fails again there.');
    // fetch() keeps its reason in e.cause (a socket or TLS code), so a failed read printed only
    // "fetch failed" and a red run could not tell this machine's network from the domain.
    else {
      const c = (e as { cause?: { code?: string; message?: string } } | null | undefined) && (e as { cause?: { code?: string; message?: string } }).cause;
      const why = c && (c.code || c.message) ? ' (cause: ' + [c.code, c.message].filter(Boolean).join(': ') + ')' : '';
      bad('MTA-STS: ' + ((e as NodeJS.ErrnoException).code || (e as Error).message) + why);
    }
  }
}
if (LIVE) {
  console.log(`\n  note  requests to the site's own hosts: ${ownRequestsSent} sent (${[...sentByHost].map(([h, n]) => h + ' ' + n).join(', ')}), ${ownRequestsReused} answered from this run's cache (${ownRequestsSent + ownRequestsReused} asked), ${rateWaits} rate-limit waits, ${Math.round(throttledMs / 1000)} s paused by the sliding window of ${REQUEST_WINDOW_MAX} per ${REQUEST_WINDOW_MS / 1000} s`);
  const often = [...askedByRequest].filter(([, n]) => n >= 3).sort((a, b) => b[1] - a[1]).slice(0, 8);
  if (often.length) console.log(`  note  most often asked of the site: ${often.map(([w, n]) => w + ' x' + n).join(', ')}`);
}
if (!LIVE) {
  console.log('\n(static run - add --live on a networked machine to GET the fixed list of declared surfaces in the live block and verify signatures; --twins adds every canonical page)');
}

// The unmeasured count rides on the same line so it cannot be read past, and the exit code
// stays keyed to failures alone: a measurement this machine could not take is not the site's
// problem, and calling it one is the defect this line was written to stop.
console.log(`\n${fails ? 'RESULT: FAIL' : 'RESULT: OK'}  -  ${passes} passed, ${fails} failed`
  + (unmeasured ? `, ${unmeasured} NOT MEASURED (see the SKIP lines above)` : ''));
process.exit(fails ? 1 : 0);
