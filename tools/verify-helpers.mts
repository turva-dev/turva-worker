// tools/verify-helpers.mts - the small pure comparison functions of tools/verify.mts.
// They live here, with no side effects and no top-level code, so the tests under test/ can
// import them without running the whole checker. verify.mts imports fifteen of the sixteen exports;
// parseScopeList is used inside scopeListsAgree and is exported for the tests.
// MIT, same license as the repo.
import { createPublicKey, verify as edVerify } from 'node:crypto';
import type { KeyObject } from 'node:crypto';

// WL-24. A scopes_supported array body, e.g. `"a", "b"`, parsed to its values. Counting quoted
// strings let two lists with the same length and different values agree, and a repeated value
// counted twice. The unique set is what the prose count has to match.
export function parseScopeList(body: string): { values: string[]; unique: string[]; duplicates: string[] } {
  const values = (body.match(/"[^"]+"/g) || []).map((s) => s.slice(1, -1));
  const seen = new Set<string>();
  const duplicates: string[] = [];
  for (const v of values) {
    if (seen.has(v)) duplicates.push(v); else seen.add(v);
  }
  return { values, unique: [...seen], duplicates };
}

// WL-24. True only when there are exactly two lists, neither has a duplicate, both are
// non-empty and their value sets are equal. The unique count is the number the prose must state.
export function scopeListsAgree(bodies: string[]): { ok: boolean; count: number; detail: string } {
  const parsed = bodies.map(parseScopeList);
  const sets = parsed.map((p) => [...p.unique].sort());
  const ok = parsed.length === 2
    && parsed.every((p) => p.duplicates.length === 0 && p.unique.length > 0)
    && JSON.stringify(sets[0]) === JSON.stringify(sets[1]);
  const detail = JSON.stringify(parsed.map((p) => ({ values: p.unique, duplicates: p.duplicates })));
  return { ok, count: ok ? parsed[0].unique.length : 0, detail };
}

// WL-25. The two measurement dates the README states, each read from its own sentence so one
// claim cannot borrow the date of the other. The scanner sentence is the one that names
// isitagentready.com as a link and gives its date; the security sentence is the line that
// starts "Measured on <date>: all ". The score and the level of the scanner sentence are read from it too: the file
// carries the same score in its table, so a search of the whole file passed with a wrong score in the sentence.
export function readmeMeasurementDates(readme: string): { scannerResult: string | null; scannerDate: string | null; securityDate: string | null; securityLine: string } {
  const sc = readme.match(/\brecorded ([^\n]+?) on \[isitagentready\.com\]\([^)]*\) on (\d{4}-\d{2}-\d{2})\./);
  const se = readme.match(/^(Measured on (\d{4}-\d{2}-\d{2}): all .*)$/m);
  return { scannerResult: sc ? sc[1] : null, scannerDate: sc ? sc[2] : null, securityDate: se ? se[2] : null, securityLine: se ? se[1] : '' };
}

// WL-26, changed by K16 (2026-12-07, R9/n9 and R9/n10). HOME_JSON used to name the required service by its
// name ("Audit") while facts.json, OpenAPI, the WebMCP tool and turva-mcp all use the id ("audit"), so one
// machine-readable surface spelled the same field a second way. HOME_JSON now carries the id and the id is
// compared exactly: the id must name an existing service, and the display name or any other service no longer
// passes as "a non-empty string".
export function requiredServiceName(services: { id: string; name: string }[], requiresId: string): string | undefined {
  return (services.find((s) => s.id === requiresId) || { name: undefined }).name;
}
export function homeRequiresMatches(services: { id: string; name: string }[], requiresId: string, got: unknown): boolean {
  const want = requiredServiceName(services, requiresId);
  return typeof want === 'string' && got === requiresId;
}

// WL-27. A canonical twin must answer 200 for the Markdown and 200 with an HTML content type
// for the HTML before the two h1 lines are compared. A 206 Markdown or a 404 HTML error page
// that carries an h1 used to pass. The caller handles the 429 case of either twin before this runs: a 429 on the
// Markdown twin and a 429 on the HTML twin both go to its rate-limited list, not to the broken list (K20, R24).
export function markdownTwinProblem(pth: string, status: number): string | null {
  return status === 200 ? null : `${pth}: HTTP ${status}`;
}
export function htmlTwinProblem(pth: string, status: number, contentType: string | null): string | null {
  if (status !== 200) return `${pth}: HTML HTTP ${status}`;
  const ct = (contentType || '').toLowerCase();
  if (!ct.includes('text/html')) return `${pth}: HTML content-type ${ct || 'none'}`;
  return null;
}

// K18 (ChatGPT deep read of 2026-12-12, R21). The evidence JSON must carry every optional row that facts.json
// pageShape names, each with the status pass. The old gate read only the rows that were present, so a recording
// that left one of the five out stayed green. Returns one `name=state` entry per optional row that is absent
// (`name=missing`) or not passing (`name=<status>`).
export function optionalRowProblems(rows: { n: string; s: unknown }[], optional: string[]): string[] {
  const problems: string[] = [];
  for (const name of optional) {
    const found = rows.filter((r) => r.n === name);
    if (found.length === 0) problems.push(`${name}=missing`);
    else if (!found.every((r) => r.s === 'pass')) problems.push(`${name}=${String(found.find((r) => r.s !== 'pass')!.s)}`);
  }
  return problems;
}

// K20 (R25). The MX and TXT reads of the MTA-STS check each come from DNS-over-HTTPS or from the machine's own
// resolver, and one can fall back while the other does not. The summary line names the source of each read when they
// differ, and one source for both when they agree. `sources` maps a record label to 'doh' or 'system'.
export function dnsSourceLine(sources: Record<string, 'doh' | 'system'>, dohName: string): string {
  const name = (s: 'doh' | 'system') => (s === 'doh' ? `${dohName} over DNS-over-HTTPS` : "this machine's own resolver");
  const labels = Object.keys(sources);
  if (labels.length === 0) return 'no DNS read was made';
  const kinds = new Set(labels.map((l) => sources[l]));
  if (kinds.size === 1) return `the ${labels.join(' and ')} reads above came from ${name(sources[labels[0]])}`;
  return labels.map((l) => `the ${l} read came from ${name(sources[l])}`).join(', and ') + ' (the fallback is printed above)';
}

// WL-28. Builds the Ed25519 verification key from a published JWK, after checking the key type
// the JWK itself declares. The old code took only x and built the SPKI by hand, so a JWKS that
// declared another key type or curve was still read as Ed25519. alg must be published and be
// EdDSA, as the served JWKS publishes it. createPublicKey with format 'jwk' rejects a mismatching x as well.
export function jwkToEd25519Key(jwk: { kty?: string; crv?: string; alg?: string; x: string }): KeyObject {
  if (jwk.kty !== 'OKP') throw new Error(`JWK kty is ${JSON.stringify(jwk.kty)}, expected "OKP"`);
  if (jwk.crv !== 'Ed25519') throw new Error(`JWK crv is ${JSON.stringify(jwk.crv)}, expected "Ed25519"`);
  if (jwk.alg !== 'EdDSA') throw new Error(`JWK alg is ${JSON.stringify(jwk.alg)}, expected "EdDSA"`);
  return createPublicKey({ key: jwk as never, format: 'jwk' });
}

// WL-29. A real calendar day in ISO form. Matching the digits alone let 2026-02-31 and
// 2026-13-45 through, and the string compare against today then read them as ordinary dates.
export function isRealIsoDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

// Round 24 (D1-5). public/_headers is a second copy of the security header values that
// applySecurityHeaders sets in worker.ts, and nothing compared the two copies. This reads the
// `/*` block of the headers file and every headers.set("Name", value) call of the function,
// resolves a value written as a constant (PERMISSIONS_POLICY is an array joined with ", "), and
// reports every header both sides set whose values differ, plus every header the file sets that
// the function never does. A header only the Worker sets (RateLimit-Policy, the CSP) is not a
// difference. `compared` is returned so the caller can fail a read that found nothing.
export function headersFileProblems(headersFile: string, workerSource: string): { compared: string[]; problems: string[] } {
  const problems: string[] = [];
  const shown = (v: string) => (v.length > 70 ? v.slice(0, 70) + '...' : v);
  const lines = headersFile.split(/\r?\n/);
  const start = lines.findIndex((l) => l.trim() === '/*');
  const fileHeaders = new Map<string, { name: string; value: string }>();
  if (start < 0) problems.push('public/_headers has no /* block');
  else {
    for (let i = start + 1; i < lines.length; i++) {
      if (!/^\s+\S/.test(lines[i])) break;
      const m = lines[i].trim().match(/^([A-Za-z0-9-]+):\s*(.*)$/);
      if (m) fileHeaders.set(m[1].toLowerCase(), { name: m[1], value: m[2].trim() });
    }
  }
  const fnAt = workerSource.indexOf('function applySecurityHeaders(');
  const fnEnd = fnAt < 0 ? -1 : workerSource.indexOf('\n}', fnAt);
  if (fnAt < 0 || fnEnd < 0) problems.push('applySecurityHeaders was not found in worker.ts');
  const body = fnAt < 0 || fnEnd < 0 ? '' : workerSource.slice(fnAt, fnEnd);
  const resolveConst = (id: string): string | null => {
    const m = workerSource.match(new RegExp('const ' + id + ' = \\[([\\s\\S]*?)\\]\\.join\\(([^)]*)\\);'));
    if (!m) return null;
    const sep = (m[2].match(/^\s*"([^"]*)"\s*$/) || [])[1];
    if (sep === undefined) return null;
    return [...m[1].matchAll(/"([^"]*)"/g)].map((x) => x[1]).join(sep);
  };
  const workerValues = new Map<string, Set<string>>();
  for (const m of body.matchAll(/headers\.set\(\s*"([^"]+)"\s*,\s*("[^"]*"|'[^']*'|[A-Z_][A-Z0-9_]*)\s*\);/g)) {
    const expr = m[2].trim();
    const lit = expr.match(/^"([^"]*)"$/) || expr.match(/^'([^']*)'$/);
    const value = lit ? lit[1] : (/^[A-Z_][A-Z0-9_]*$/.test(expr) ? resolveConst(expr) : null);
    if (value === null) continue;
    const key = m[1].toLowerCase();
    if (!workerValues.has(key)) workerValues.set(key, new Set());
    workerValues.get(key)!.add(value);
  }
  if (fnAt >= 0 && workerValues.size === 0) problems.push('no header value could be read from applySecurityHeaders');
  const compared: string[] = [];
  for (const [key, { name, value }] of fileHeaders) {
    const set = workerValues.get(key);
    if (!set) { problems.push(`${name}: set in public/_headers but never by applySecurityHeaders`); continue; }
    compared.push(name);
    if (!set.has(value)) problems.push(`${name}: public/_headers says "${shown(value)}", worker.ts says ${[...set].map((v) => '"' + shown(v) + '"').join(' or ')}`);
  }
  return { compared, problems };
}

// K20 (OpenAI December 4 outside read, R9/n1 and R9/n2). facts.json `services` lists what an agent can buy on
// its own, and an add-on with a `requires` field is the only thing that may be tied to another service. A page
// sentence that makes one standalone service a hard prerequisite of another contradicts that list, and no gate
// compared the two: the services page said "The audit comes first" and "I need the audit baseline" while the
// catalog sold Implementation and Advisory on their own.
// VOCABULARY, named so the limits are visible. Prose cannot be measured completely; this reads five forms, each
// built from a facts.json service name N (case-insensitive, an optional article and the word turva before it):
//   "N comes first", "I need the N", "requires the N", "only after the N", "sold|bought|available|started only
//   with|after the N".
// A sentence that carries a softener (recommend, usually, typically, normally, generally, often, suggest, can
// start, may start) is a recommendation and passes. A line that mentions an add-on is exempt, because the add-on
// is where the prerequisite is meant (the 499 euro fix list is "sold only with the audit"). A prerequisite said in
// other words, for example "you must first buy an audit", is NOT read. Second half: every add-on with `requires`
// must be named on the page, by one of its aliases, in a line that also names the required service in a
// prerequisite form (only with, add-on to, requires, together with, after the report). The aliases are passed in
// because a page may name an add-on in running text. Since 2026-12-14 the add-on audit-fixes is named
// "Correction add-on" on every surface, and the alias stays as the lowercase form the pages use.
export function servicePrerequisiteProblems(
  twin: string,
  services: { id: string; name: string }[],
  addOns: { id: string; name: string; requires: string }[],
  aliases: Record<string, string[]>,
  requireAddOnStatements: boolean,
): { sentencesRead: number; problems: string[] } {
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const art = '(?:the |an? |your |our )?(?:turva )?';
  const forms = (n: string) => [
    new RegExp(`\\b${art}${esc(n)} comes first\\b`, 'i'),
    new RegExp(`\\bI need (?:the|an?) (?:turva )?${esc(n)}\\b`, 'i'),
    new RegExp(`\\brequires? (?:the|an?|your) (?:turva )?${esc(n)}\\b`, 'i'),
    new RegExp(`\\bonly after (?:the|an?|your) (?:turva )?${esc(n)}\\b`, 'i'),
    new RegExp(`\\b(?:sold|bought|available|started) only (?:with|after) ${art}${esc(n)}\\b`, 'i'),
  ];
  const standalone = services.map((s) => s.name.toLowerCase());
  const softener = /\b(?:recommend\w*|usually|typically|normally|generally|often|suggest\w*|can start|may start)\b/i;
  const problems: string[] = [];
  let sentencesRead = 0;
  for (const line of twin.split(/\r?\n/)) {
    if (!line.trim() || /add-on/i.test(line)) continue;
    for (const sentence of line.split(/(?<=[.!?])\s+/)) {
      sentencesRead++;
      if (softener.test(sentence)) continue;
      for (const n of standalone) {
        if (forms(n).some((re) => re.test(sentence))) problems.push(`"${sentence.trim().slice(0, 110)}" makes the ${n} a hard prerequisite, but facts.json sells it on its own`);
      }
    }
  }
  if (requireAddOnStatements) {
    for (const a of addOns) {
      const required = (services.find((s) => s.id === a.requires) || { name: a.requires }).name.toLowerCase();
      const names = [a.name, ...(aliases[a.id] || [])].map((x) => x.toLowerCase());
      const prereq = new RegExp(`(?:only with|add-on to|requires?|together with|after the report|follows).{0,60}\\b${esc(required)}\\b|\\b${esc(required)}\\b.{0,60}(?:only with|requires?)`, 'i');
      const hit = twin.split(/\r?\n/).some((l) => names.some((n) => l.toLowerCase().includes(n)) && prereq.test(l));
      if (!hit) problems.push(`add-on ${a.id} requires ${a.requires} in facts.json, but no page line names it with that prerequisite`);
    }
  }
  return { sentencesRead, problems };
}

// K16 (R9/n8 and R9/n11). Two machine-readable facts that the surfaces must say the same way: the "P1D" response
// time always travels with its business-day note (AP2 and MPP did, the registration record did not), and every
// Audit price item that lists a unit also lists the two-week delivery counted from the agreed written kickoff
// (AP2, MPP and the server card did, the UCP profile did not). It reads object literals written on one line as
// `{ "name": "Audit", "price": N, "unit": "fixed"` and `"typical_response_time": "P1D"` followed by the note on
// the next line; a surface written in another shape is not read, and `read` lets the caller fail a read that
// found nothing.
export function machineSurfaceProblems(workerSource: string): { auditItems: number; p1d: number; problems: string[] } {
  const problems: string[] = [];
  let auditItems = 0;
  let p1d = 0;
  const lines = workerSource.split(/\r?\n/);
  lines.forEach((line, i) => {
    if (/\{ "name": "Audit", "price": \d+, "unit": "fixed"/.test(line)) {
      auditItems++;
      if (!/"duration": "2 weeks", "duration_from": "agreed written kickoff"/.test(line)) problems.push(`worker.ts:${i + 1}: an Audit price item without the two-week delivery from the agreed written kickoff`);
    }
    if (/^\s*"typical_response_time": "P1D"/.test(line)) {
      p1d++;
      // Outside read 2026-12-07, N1: the note carries the /legal definition of a business day, holidays included.
      const own = /"typical_response_time_note": "One business day, Monday to Friday excluding Finnish public holidays, and not calendar days\."/;
      if (!own.test(line) && !own.test(lines[i + 1] || '')) problems.push(`worker.ts:${i + 1}: typical_response_time P1D without its business-day note`);
    }
  });
  return { auditItems, p1d, problems };
}

// K1 and K16 (same read). Every line that states the Advisory price must also carry the first-month exit, because
// a payment link or an agent offer that names 3,000 euros and the three month minimum alone hides the term the
// services page gives. A line counts as an Advisory price line when it holds the monthly price (3,000 or 3000,
// at the facts.json value) and the word advisory or retainer. The check reads one line at a time, so a price in
// a heading whose next paragraph carries the exit is not read (the services page heading is such a line and has
// no word advisory). Pass the price from facts.json; `read` is returned so the caller can fail a read that
// found nothing. Outside read 2026-12-08, S52: the line must state the exit itself, an ending verb within one
// sentence of "first month" and the condition "not satisfied", and not only the words "first month" (a line that
// says the first month is billed up front would otherwise pass).
const ADVISORY_END = '(?:end|ends|ended|ending|cancel\\w*|terminat\\w*)';
const ADVISORY_EXIT = new RegExp(`\\b${ADVISORY_END}\\b[^.\\n]{0,120}\\bfirst month\\b|\\bfirst month\\b[^.\\n]{0,120}\\b${ADVISORY_END}\\b`, 'i');
const ADVISORY_CONDITION = /\b(?:not satisfied|unsatisfied|dissatisfied)\b/i;
// K11 (P1). The signature of a signed surface is checked on the bytes the caller reads its other facts from. The MCP server
// card is read again with a fresh request when its version lags a deploy, and the re-read bytes are the ones whose version is
// compared, so those are the bytes whose signature has to hold. Returns null when it holds, otherwise the reason it does not.
export function signedBytesProblem(
  bytes: Buffer,
  entry: { kid?: string; signature?: string } | undefined,
  jwks: { keys?: Array<{ kid: string; x: string; kty?: string; crv?: string; alg?: string }> } | undefined,
): string | null {
  if (!entry || !entry.kid || !entry.signature) return 'signatures.json has no entry for this path';
  const jwk = ((jwks && jwks.keys) || []).find((k) => k.kid === entry.kid);
  if (!jwk) return `no published key has the kid ${entry.kid}`;
  let ok = false;
  try { ok = edVerify(null, bytes, jwkToEd25519Key(jwk), Buffer.from(entry.signature, 'base64url')); } catch (e) { return 'the signature could not be checked: ' + (e instanceof Error ? e.message : String(e)); }
  return ok ? null : 'the signature does not match these bytes';
}

// Tek-1032 K13: the USDC amounts of the x402 offers rest on one EUR/USDC rate read by hand. From 90 days on the run prints a
// note and from 180 days on it fails, so a stale rate cannot stand behind a served amount unseen. A date later than tomorrow
// fails too, because it would keep the bound from ever being met. The age is counted in whole UTC days from the measured date.
export const RATE_NOTE_DAYS = 90;
export const RATE_FAIL_DAYS = 180;
export function rateAge(measuredAt: string, now: Date): { days: number; state: 'ok' | 'note' | 'fail' } {
  if (!isRealIsoDate(measuredAt)) return { days: NaN, state: 'fail' };
  const days = Math.floor((now.getTime() - Date.parse(measuredAt + 'T00:00:00Z')) / 86400000);
  if (!Number.isFinite(days) || days < -1 || days >= RATE_FAIL_DAYS) return { days, state: 'fail' };
  return { days, state: days >= RATE_NOTE_DAYS ? 'note' : 'ok' };
}

// Tek-1032 K13: the six machine surfaces below repeat the fixed price list, and until 2026-12-22 only the live block, which runs
// after a deploy, compared them with facts.json. This reads the same lists from the source. The MCP server card repeats the list
// too, and its fixed prices are still compared only by the live block. Each surface below has to state exactly
// the priced services, each once and at its facts.json price, so a wrong, missing, extra or repeated row is a problem.
// `key` surfaces name a service by its price key, the others by its display name. The amounts of the list are counted too
// where they follow a price key, a euro sign or the word EUR and a space: one that is not a row of the list has to be in
// `others`, the add-on prices of facts.json. An amount in another form, such as 900 EUR or unitPrice, is not read here.
const PRICE_LISTS: { label: string; start: string; end: string; row: RegExp; by: 'name' | 'key' }[] = [
  { label: '/.well-known/ap2', start: 'const AP2_MANIFEST = ', end: 'const A2A_AGENT_CARD', row: /"name": "([^"]+)", "price": ([\d.]+)(?=[\s,}])/g, by: 'name' },
  { label: '/.well-known/mpp', start: 'const MPP_MANIFEST = ', end: 'const UCP_PROFILE', row: /"name": "([^"]+)", "price": ([\d.]+)(?=[\s,}])/g, by: 'name' },
  { label: '/.well-known/ucp', start: 'const UCP_PROFILE = ', end: 'function buildAgentAuthInstruction', row: /"name": "([^"]+)", "price": ([\d.]+)(?=[\s,}])/g, by: 'name' },
  { label: 'agent.json and ai-plugin.json', start: 'const AGENT_JSON = ', end: 'const JWKS_JSON', row: /([A-Z][a-z]+(?: [a-z]+)*) \u20ac(\d{1,3}(?:,\d{3})+|\d+)(?![,\d]*\d)/g, by: 'name' },
  { label: 'services skill', start: 'const SKILL_SERVICES = ', end: 'const SKILL_COMPANY', row: /^- \*\*([^*]+)\.\*\* \u20ac(\d{1,3}(?:,\d{3})+|\d+)(?![,\d]*\d)/gm, by: 'name' },
  { label: 'WebMCP get_services', start: "name: 'get_services'", end: "name: 'get_company'", row: /([a-z]+): \{ price: ([\d.]+)(?=[\s,}])/g, by: 'key' },
];
const ANY_AMOUNT = /(?:\bprice["']?\s*:\s*["']?|\u20ac\s?|\bEUR\s)(\d(?:[\d,.]*\d)?)/g;
export function pricedSurfaceProblems(
  workerSource: string,
  services: { name: string; priceKey: string }[],
  prices: Record<string, unknown>,
  others: number[],
): { label: string; rows: string[]; problems: string[] }[] {
  return PRICE_LISTS.map(({ label, start, end, row, by }) => {
    const i = workerSource.indexOf(start);
    const j = i < 0 ? -1 : workerSource.indexOf(end, i + start.length);
    if (i < 0 || j < 0) return { label, rows: [], problems: [`the ${i < 0 ? 'start' : 'end'} anchor was not found`] };
    const found = [...workerSource.slice(i, j).matchAll(row)].map((m) => ({ id: m[1], price: Number(m[2].replace(/,/g, '')) }));
    const problems: string[] = [];
    if (!services.length) problems.push('facts.json names no priced service');
    for (const s of services) {
      const id = by === 'key' ? s.priceKey : s.name;
      const hits = found.filter((f) => f.id === id);
      if (hits.length !== 1) problems.push(`${id} is stated ${hits.length} times, not once`);
      for (const h of hits) if (h.price !== prices[s.priceKey]) problems.push(`${id} is ${h.price}, not ${String(prices[s.priceKey])}`);
    }
    for (const f of found) if (!services.some((s) => (by === 'key' ? s.priceKey : s.name) === f.id)) problems.push(`${f.id} at ${f.price} is not a priced service`);
    const inRows = found.map((f) => f.price);
    for (const m of workerSource.slice(i, j).matchAll(ANY_AMOUNT)) {
      const amount = Number(m[1].replace(/,/g, ''));
      const at = inRows.indexOf(amount);
      if (at >= 0) inRows.splice(at, 1);
      else if (!others.includes(amount)) problems.push(`the amount ${m[1]} is in no row of the price list and is no add-on price of facts.json`);
    }
    return { label, rows: found.map((f) => `${f.id} ${f.price}`), problems };
  });
}

export function advisoryExitProblems(workerSource: string, price: number): { read: number; problems: string[] } {
  const figure = new RegExp(`(?<![\\d,.])(?:${Math.floor(price / 1000)},${String(price % 1000).padStart(3, '0')}|${price})(?![\\d])`);
  const problems: string[] = [];
  let read = 0;
  workerSource.split(/\r?\n/).forEach((line, i) => {
    if (!figure.test(line) || !/advisory|retainer/i.test(line)) return;
    read++;
    if (!(ADVISORY_EXIT.test(line) && ADVISORY_CONDITION.test(line))) problems.push(`worker.ts:${i + 1}: ${line.trim().slice(0, 90)}`);
  });
  return { read, problems };
}

// The script elements of a page, with each tag read as the tokenizer of the HTML standard reads it: names are matched in any ASCII
// case only (toLowerCase() would turn one U+0130 into two characters and move every index after it), an attribute is read through its
// own states, so a quote inside a name opens nothing, and comments, the raw text elements and the escaped script data are read past.
// It is not a tree builder, so where a browser would need one it counts too much rather than too little. After the first <svg>,
// <math>, <select> or <frameset> tag it skips nothing any more: every later "<script" is counted, one in a comment or in a string
// too, and reading goes on inside it. There CDATA, the integration points and the tags that leave foreign content decide what is
// markup. A script in a <template> is counted although it never runs.
export interface ScriptElement { attrs: string; body: string; names: string[] }

const HTML_SPACE = '\t\n\f\r ';
const isSpace = (c: string) => c !== '' && HTML_SPACE.includes(c);
const isAlpha = (c: string) => /^[A-Za-z]$/.test(c);
const RAW_TEXT = new Set(['style', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes', 'noscript', 'plaintext']);
const NEEDS_TREE = new Set(['svg', 'math', 'select', 'frameset']);
const asciiLower = (s: string) => s.replace(/[A-Z]+/g, (m) => m.toLowerCase());

// Reads a tag from its name, at start, to its ">". Returns null when the page ends inside the tag, which makes no element.
function readTag(html: string, start: number) {
  let i = start;
  const at = () => html[i] || '';
  const skip = () => { while (isSpace(at())) i++; };
  while (at() !== '' && !isSpace(at()) && at() !== '/' && at() !== '>') i++;
  const name = asciiLower(html.slice(start, i));
  const nameEnd = i;
  const names: string[] = [];
  let selfClosing = false;
  for (;;) {
    skip();
    if (at() === '') return null;
    if (at() === '>') break;
    if (at() === '/') {
      i++;
      if (at() === '>') { selfClosing = true; break; }
      continue;
    }
    const from = i;
    i++; // the first character belongs to the name, "=" and a quote included
    while (at() !== '' && !isSpace(at()) && at() !== '/' && at() !== '>' && at() !== '=') i++;
    names.push(asciiLower(html.slice(from, i)));
    skip();
    if (at() !== '=') continue;
    i++;
    skip();
    const quote = at();
    if (quote === '"' || quote === "'") {
      const close = html.indexOf(quote, i + 1);
      if (close === -1) return null;
      i = close + 1;
    } else {
      while (at() !== '' && !isSpace(at()) && at() !== '>') i++;
    }
  }
  return { name, names, attrs: html.slice(nameEnd, i - (selfClosing ? 1 : 0)), end: i + 1, selfClosing };
}

// The index of the end tag that closes a raw text element whose content starts at from, or -1.
function rawTextEnd(html: string, lower: string, name: string, from: number) {
  let i = from;
  while ((i = lower.indexOf('</' + name, i)) !== -1) {
    const next = html[i + name.length + 2] || '';
    if (isSpace(next) || next === '/' || next === '>') return i;
    i += 2;
  }
  return -1;
}

// The same for a script: "<!--" starts the escaped state, a "<script" inside it the double escaped one, where "</script" only goes back.
function scriptDataEnd(html: string, lower: string, from: number) {
  let state = 0;
  const tagAt = (i: number, open: string) => {
    if (!lower.startsWith(open, i)) return false;
    const next = html[i + open.length] || '';
    return isSpace(next) || next === '/' || next === '>';
  };
  for (let i = from; i < html.length; i++) {
    if (state === 0 && lower.startsWith('<!--', i)) { state = 1; i += 1; continue; }
    if (state > 0 && lower.startsWith('-->', i)) { state = 0; i += 2; continue; }
    if (state === 1 && tagAt(i, '<script')) { state = 2; i += 6; continue; }
    if (tagAt(i, '</script')) {
      if (state !== 2) return i;
      state = 1;
      i += 7;
    }
  }
  return -1;
}

// Every "<script" from here on, whatever it stands in. A browser creates no script element without that text.
function readEveryScript(html: string, lower: string, from: number, out: ScriptElement[]) {
  let i = from;
  while ((i = lower.indexOf('<script', i)) !== -1) {
    const next = html[i + 7] || '';
    const tag = isSpace(next) || next === '/' || next === '>' ? readTag(html, i + 1) : null;
    if (tag) {
      const close = scriptDataEnd(html, lower, tag.end);
      out.push({ attrs: tag.attrs, body: close === -1 ? '' : html.slice(tag.end, close), names: tag.names });
    }
    i += 7;
  }
}

export function scriptElements(html: string): ScriptElement[] {
  const lower = asciiLower(html);
  const out: ScriptElement[] = [];
  let i = 0;
  while ((i = html.indexOf('<', i)) !== -1) {
    const next = html[i + 1] || '';
    if (lower.startsWith('<!--', i)) {
      // "<!-->" and "<!--->" are whole comments. Every other one ends at "-->" or "--!>".
      const abrupt = /^<!---?>/.exec(html.slice(i, i + 5));
      if (abrupt) { i += abrupt[0].length; continue; }
      const close = /--!?>/g;
      close.lastIndex = i + 4;
      if (!close.exec(html)) break;
      i = close.lastIndex;
      continue;
    }
    const endTag = next === '/' && isAlpha(html[i + 2] || '');
    if (next === '!' || next === '?' || (next === '/' && !endTag)) {
      // A doctype or a bogus comment ends at the first ">".
      const close = html.indexOf('>', i + 2);
      if (close === -1) break;
      i = close + 1;
      continue;
    }
    if (!endTag && !isAlpha(next)) { i++; continue; }
    const tag = readTag(html, i + (endTag ? 2 : 1));
    if (!tag) break;
    i = tag.end;
    if (endTag) continue;
    if (NEEDS_TREE.has(tag.name)) {
      readEveryScript(html, lower, tag.end, out);
      break;
    }
    if (tag.name === 'script') {
      const close = scriptDataEnd(html, lower, tag.end);
      if (close === -1) break;
      out.push({ attrs: tag.attrs, body: html.slice(tag.end, close), names: tag.names });
      i = close;
    } else if (RAW_TEXT.has(tag.name)) {
      if (tag.name === 'plaintext') break;
      const close = rawTextEnd(html, lower, tag.name, tag.end);
      if (close === -1) break;
      i = close;
    }
  }
  return out;
}

// A --live run fetches an address that a served file or an MCP answer names only when it is on the expected origin, so a changed
// answer cannot send the operator's machine to another host. ownPath() is for a path that is joined to the origin: without its
// leading slash "@other.example/x" would make turva.dev the user name of another host.
export function ownUrl(value: unknown, origin = 'https://turva.dev'): string | null {
  if (typeof value !== 'string' || !URL.canParse(value)) return null;
  const u = new URL(value);
  return u.origin === origin && !u.username && !u.password ? u.href : null;
}
export function ownPath(value: unknown, origin = 'https://turva.dev'): string | null {
  return typeof value === 'string' && value.startsWith('/') ? ownUrl(origin + value, origin) : null;
}

// Why a third-party link check does not fetch an address: only https on the default port, with no credentials, to a name outside the
// local and private endings listed below. The name is not resolved, so a public name that points at a private address still passes.
export function linkHopProblem(address: string): string | null {
  if (!URL.canParse(address)) return 'not an address';
  const u = new URL(address);
  if (u.protocol !== 'https:') return 'not https';
  if (u.username || u.password) return 'carries credentials';
  if (u.port) return 'another port';
  const host = u.hostname.replace(/\.+$/, '');
  // URL writes every IPv4 form as four decimal numbers and an IPv6 address in brackets.
  if (host.startsWith('[') || /^\d+\.\d+\.\d+\.\d+$/.test(host)) return 'an IP literal';
  if (!host.includes('.') || /\.(?:localhost|local|localdomain|internal|lan|home\.arpa)$/.test(host)) return 'a local or private name';
  return null;
}

// The origins a --live run may be redirected to on its own reads.
export const LIVE_ORIGINS = new Set(['https://turva.dev', 'https://www.turva.dev', 'https://mcp.turva.dev']);
type AnyFetch = (input: string | URL | Request, init: any) => Promise<Response>;

// fetch for the live run. A call that asks for redirect "manual" or "error" passes as it is. Otherwise a GET or HEAD is redirected
// one hop at a time, and a hop to another origin throws before it is fetched, so its check is red. Any other method, or a Request
// object, gets the redirect itself back.
export async function followOwn(input: string | URL | Request, init: any, get: AnyFetch): Promise<Response> {
  if (init.redirect === 'manual' || init.redirect === 'error') return get(input, init);
  const manual = { ...init, redirect: 'manual' };
  if (typeof input !== 'string' && !(input instanceof URL)) return get(input, manual);
  const method = String(init.method || 'GET').toUpperCase();
  let url = String(input);
  for (let hop = 0; ; hop++) {
    const r = await get(url, manual);
    const location = [301, 302, 303, 307, 308].includes(r.status) ? r.headers.get('location') : null;
    if (!location || (method !== 'GET' && method !== 'HEAD')) return r;
    const next = new URL(location, url);
    try { await r.body?.cancel(); } catch { /* the redirect is the answer */ }
    if (!LIVE_ORIGINS.has(next.origin)) throw new Error(`redirect from ${url} to ${next.origin} not followed, it is not an own origin`);
    if (hop >= LINK_MAX_HOPS) throw new Error(`more than ${LINK_MAX_HOPS} redirects from ${String(input)}`);
    url = next.href;
  }
}

export const LINK_MAX_HOPS = 5;
type LinkFetch = (url: string, init: { redirect: 'manual' }) => Promise<{ status: number; ok: boolean; headers: { get(name: string): string | null }; body?: { cancel(): Promise<void> } | null }>;

// Follows a third-party link one hop at a time, checking each address before it is fetched, and reports the last answer.
export async function followLink(start: string, get: LinkFetch): Promise<{ ok: boolean; status: number; url: string; problem: string | null }> {
  let url = start;
  let status = 0;
  for (let hop = 0; ; hop++) {
    const problem = linkHopProblem(url);
    if (problem) return { ok: false, status, url, problem };
    const r = await get(url, { redirect: 'manual' });
    status = r.status;
    try { await r.body?.cancel(); } catch { /* the status is the answer */ }
    const location = status >= 300 && status < 400 ? r.headers.get('location') : null;
    if (!location) return { ok: r.ok, status, url, problem: null };
    if (hop >= LINK_MAX_HOPS) return { ok: false, status, url, problem: 'more than ' + LINK_MAX_HOPS + ' redirects' };
    if (!URL.canParse(location, url)) return { ok: false, status, url, problem: 'a redirect to something that is not an address' };
    url = new URL(location, url).href;
  }
}
