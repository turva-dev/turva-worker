# Endpoints

The public routes this Worker serves. The [README](../README.md) links here for them. Left out on purpose: the per-recipient brief addresses under `/brief/`, which are unlisted and carry a noindex header, the old paths of the previous site and of retired pages of this one, which redirect to their current pages through `LEGACY_REDIRECTS` in `src/worker.ts`, and the static files in `public/`, such as the OG cards and the dated raw scanner output under `/evidence/`. The Worker is the single source of truth: apart from the badge image `/badge.svg`, which `public/` serves and which is listed next to its criteria page, if a path is listed here it resolves in `src/worker.ts`, and `node tools/verify.mts --live` fetches a fixed list of public discovery surfaces. Adding `--twins` also fetches every canonical page and its Markdown twin, which takes two paced requests per page. Routes outside that list, such as the PGP key and the MCP registry authentication files, are not fetched by `--live`.

| Path | Purpose |
|---|---|
| `/` and all HTML routes | Rendered by the Worker from markdown |
| `/.well-known/ai.txt` | AI agent disclosure |
| `/llms.txt` | LLM consumption guide |
| `/llms-full.txt` | The whole site as one text file |
| `/<page>.md` | The markdown twin of any page at its own address, `/index.md` for the home page (llms.txt v2). Each page that has a twin also answers at `/<page>.html.md`, the second address form llms.txt v2 names |
| `/.well-known/agent.json` | ai-plugin / agent manifest |
| `/.well-known/ai-plugin.json` | ai-plugin manifest, byte-identical to `agent.json` and signed with it |
| `/.well-known/mcp/server-card.json` | MCP server card, signed. The MCP server serves the same bytes at `https://mcp.turva.dev/mcp/server-card` |
| `/.well-known/agent-card.json` | A2A agent card |
| `/.well-known/ard.json` | Agentic Resource Discovery manifest. It lists the same four resources as ai-catalog.json and adds `representativeQueries` to each |
| `/.well-known/ai-catalog.json` | Agentic Resource Discovery catalog at the AI Catalog path, which ARD consumers also read. It lists the same four resources as ard.json, without `representativeQueries` |
| `/.well-known/agent-skills/index.json` | Agent skills index |
| `/openapi.json` | OpenAPI description |
| `/.well-known/api-catalog` | API catalog linkset (RFC 9727) |
| `/.well-known/ap2` | Agent Payments Protocol pointer |
| `/.well-known/acp` | Agentic Commerce Protocol manifest |
| `/.well-known/x402` | x402 payment manifest |
| `/.well-known/ucp` | Universal Commerce Protocol business profile |
| `/.well-known/mpp` | MPP discovery manifest |
| `/.well-known/oauth-authorization-server` | OAuth / auth discovery |
| `/.well-known/oauth-protected-resource` | OAuth protected resource metadata |
| `/auth.md` | Agent authentication guide: the supported identity types and where the agent auth endpoints live |
| `/agent/auth/register`, `/agent/auth/claim`, `/agent/auth/revoke` | Agent identity registration, out-of-band flow |
| `/oauth/authorize`, `/oauth/token` | OAuth endpoints (spec-valid closed errors, see `/auth.md`) |
| `/oauth/revoke` | OAuth revocation endpoint (RFC 7009). A POST answers 200 without a body and changes nothing, because no token is issued. A GET answers 400 |
| `/api` | x402 402 challenge. The free endpoint index moved to `/api/v1` in v3.51.0 |
| `/api/v1` | API index JSON |
| `POST /v1/message:send` | A2A HTTP+JSON transport, revision 0.3.0. Name a skill with `message.metadata.skillId`. The answer is automatic: the message is not stored and nobody reads it |
| `GET /v1/tasks/{id}`, `POST /v1/tasks/{id}:cancel` | A2A task routes. `message:send` answers at once and never creates a task, so a GET on a task id and a cancel on a task id both answer -32001 task not found with status 404 |
| `/api/agent/audit`, `/api/agent/advisory`, `/api/agent/implementation` | x402 payable service routes (HTTP 402, quote-on-request) |
| `/api/acp` | Agentic Commerce Protocol base: lists the checkout session routes and points at the discovery manifest |
| `/api/acp/checkout_sessions` | ACP checkout sessions (stateless, buyer review before payment) |
| `GET /api/acp/checkout_sessions/{id}`, `POST /api/acp/checkout_sessions/{id}/complete`, `POST /api/acp/checkout_sessions/{id}/cancel` | Per-session ACP routes. Sessions are stateless. For an id of the form the create route returns, the GET rebuilds the session in not_ready_for_payment, complete answers 422 intervention_required and cancel returns a canceled session in that response only. Any other id answers 404 |
| `/.well-known/agent-skills/<name>/SKILL.md` | Individual agent skill files |
| `/.well-known/signatures.json` | Ed25519 signatures for the signed manifests |
| `/.well-known/jwks.json` | Public keys for verifying the signatures |
| `/.well-known/http-message-signatures-directory` | Signed key directory for the Web Bot Auth requests of the hosted llms.txt validator (draft-meunier-http-message-signatures-directory). It answers 503 while the signing key is not configured |
| `/.well-known/security.txt` | Security contact (RFC 9116) |
| `/pgp-key.asc`, `/.well-known/pgp-key.asc` | OpenPGP version 4 Ed25519 public key, the key Web Key Directory serves |
| `/pgp-key-v6.asc` | OpenPGP version 6 post-quantum public key: ML-DSA-65+Ed25519 signing key with an ML-KEM-768+X25519 encryption subkey |
| `/.well-known/openpgpkey/policy` | WKD direct method policy for turva.dev |
| `/.well-known/openpgpkey/hu/<hash>` | WKD direct method key lookup for turva.dev |
| `/.well-known/mcp-registry-auth` | Public key that proves this domain to the MCP registry for `dev.turva/turva-mcp` (HTTP domain authentication) |
| `openpgpkey.turva.dev/.well-known/openpgpkey/turva.dev/policy`, `openpgpkey.turva.dev/.well-known/openpgpkey/turva.dev/hu/<hash>` | WKD advanced method on its own subdomain, required for the DNS record to resolve |
| `mta-sts.turva.dev/.well-known/mta-sts.txt` | MTA-STS policy for mail sent to turva.dev, served on its own subdomain |
| `/x402` | HTTP 402 payment-required endpoint |
| `/robots.txt` | Crawler directives |
| `/sitemap.xml` | URL index |
| `/.well-known/search?q={query}` | Search for Agents, over every sitemap page except /auth.md. Cloudflare AI Search answers first, from an index of those pages that is searched by meaning and by keyword. The site's own keyword search answers when AI Search fails, takes over 2,5 seconds or finds no page, and when the site's limit of about 5 AI Search queries a minute at each Cloudflare location is used up. The line under the heading names the search that answered. Their scores are on different scales, so compare scores only within one answer. The result count of an AI Search answer covers only the pages that AI Search returned. The index follows the sitemap once a day, so it can lag behind a changed page, but every title, address and description in an answer comes from the current site. In the keyword search a title hit weighs most, a description hit less and body text least, and body text counts at most 20 occurrences of a word. In the keyword search, only the first 10 distinct search words of a query count. It answers GET and HEAD, and an OPTIONS preflight with 204. The parameter `q` is required and holds at most 200 UTF-16 code units, which is 200 characters for text in the Basic Multilingual Plane and fewer for characters outside it. The limit applies to the cleaned value, with control characters replaced by a space, invisible characters removed, runs of whitespace collapsed to one space and the ends trimmed. The schema's `maxLength` of 200 approximates that limit on the raw value, so a padded query over 200 raw characters can still be accepted. The parameter `limit` is optional, from 1 to 50, and defaults to 10. A 200 answer is `text/markdown` and starts with `# Search results for: ` and the query as a Markdown code span, in which a backtick is replaced by an apostrophe, so a renderer never links it. Next come a result count and one `## [Title](URL)` block per page, best first, with the address of its Markdown twin, its score and a short description. The endpoint still answers 200 with `0 results.` for a query with no hit. It answers 400 in Markdown, with a line on how to call it, when `q` is missing, empty, over 200 UTF-16 code units after cleaning or without a word of at least two UTF-16 code units once the characters that are not letters or numbers are cut from its ends, where a character outside the Basic Multilingual Plane counts as two. Every page head carries four `agent:` meta tags that advertise the endpoint, and `agent:documentation` points to this file. |
| `/.well-known/poppy.json` | Poppy discovery document, Personal Agent Protocol 1.0 in its website-only form: `protocol_version`, `organization` (name and domain), `auth.disabled` set to true, because no sign-in is offered, and an empty `web` object. It has no `apis` or `agent` field, because turva.dev offers personal agents no API or agent interface of its own through this protocol. It answers GET and HEAD, as `application/json; charset=utf-8` with a weak ETag, and does not redirect |
| `/blog/feed.xml` | Blog RSS feed |
| `/site.webmanifest` | Web app manifest (`application/manifest+json`): name, start URL, display `browser`, the site's dark ground as background and theme color, and the SVG and PNG icons. Every page head links it |
| `/<indexnow-key>.txt` | IndexNow key file. A weekly cron resubmits the canonical pages whose sitemap date falls in the last eight days |
| Aliases | `/ai.txt`, `/security.txt`, `/.well-known/mcp.json`, `/.well-known/openid-configuration`, `/.well-known/openapi.json`, `/api-catalog`, `/.well-known/ap2.json`, `/.well-known/acp.json`, `/.well-known/acp/config.json`, `/.well-known/acp/manifest.json`, `/.well-known/a2a/agent-card.json`, `/.well-known/ai-catalog`, `/.well-known/x402.json`, `/.well-known/mpp.json`, `/.well-known/ucp.json`, `/index.html.md`, `/agent/auth/revocation`, favicons and fediverse redirects (`host-meta`, `webfinger`, `nodeinfo`) |
| `/llms-txt-validator` | llms.txt structure checker (HTML form, JSON for agents). `/llms-txt-validator.js` adds the busy state and a note when the address has changed after a check. The form works without it |
| `/markdown-parity-check` | Main-content comparison of this site's pages with the markdown-parity-check package (HTML form, JSON POST for agents). The JSON POST takes `url`, `markdownUrl`, `selector`, `strict` and `frontMatter`, and any other field answers 400. `/markdown-parity-check.js` adds the busy state, the example button and the copy and save buttons for the JSON report. It also adds a note when an entry has changed after a check. When a refused check gives back an empty form, the script fills the fields that are still empty with the entries that it saved in the tab's own storage less than ten minutes earlier. It does not save an address that has user information, a query or a fragment. The form works without it. The form posts to this path with a number in the query, such as `?check=2`, and each answer gives its form the next number, so two answers in a row never have the same address. Opened without a check, such an address shows the form and says that no result is stored there. Once the script has run, it takes the first number of a newly opened form from the clock, so the answers of two such forms are unlikely to share an address |
| `/badge` and `/badge.svg` | Agent-ready badge criteria and embeddable SVG |
| `/samples/audit-report` | Public synthetic sample report for the fixed-scope audit, an invented site, markdown twin at `.md` |
| `/agent-readiness-audit` | Product page of the website and API audit (the guide at `/guides/agent-readiness-audit` stays a guide), with the service comparison at `/services`, markdown twin at `.md` |
| `/blog-filter.js` | Same-origin script for the blog index search and kind filter, allowed by `script-src 'self'`. The index lists every post without it |
| `/nav.js` | Same-origin script that closes the mobile menu on Escape, on a press outside it and when focus leaves it, allowed by `script-src 'self'`. The menu opens and closes without it. A menu that the visitor opened before the script ran stays open in its place until the visitor closes it. After a step back over a same-page link in the page text or the contents list, it returns focus to that link. If the address names a place on the page, such as the answer of a check, Chromium and WebKit can go to that place after the scripts have run, even when a link has already led there. The script prevents that when the visitor has already been taken there, has put the focus or the caret somewhere on the page, has opened the menu or has scrolled more than 40 px past the start of the place. Each page links its scripts with a `?v=` value computed from the script's own text, so a browser does not reuse its cached copy of a script that has changed. The addresses answer without the value too |

Content negotiation on the page routes is simplified on purpose: the path decides when it names a representation (a `.md` address serves markdown), and otherwise the `Accept` header is read as the explicit types the route serves ranked by q-value: `text/html` and `text/markdown` everywhere, and `application/json` only on a route that also serves JSON. A `text/x-markdown` entry is read as `text/markdown`. Markdown wins a tie against HTML, and JSON loses a tie to HTML. A tie between JSON and Markdown is not settled the same way on every route, so ask for one of them with a higher q-value. Wildcards such as `text/*` and `*/*` and media type parameters other than `q` do not count in the ranking, and a listed type the route does not serve is left out of it, so it cannot outrank one the route does serve. HTML is still served when an unserved type ranks above it, which RFC 9110 allows because a server may ignore `Accept`.

Under `/.well-known/` or `/api/`, or below another address that `AGENT_API_PATH_RE` in `src/worker.ts` lists, such as `/x402` or `/openapi.json`, a missing address answers 404 with a short Markdown text that a script on another site can read. A browser, which names `text/html` in its `Accept` header, gets the 404 page instead, except at a `.md` address. A missing address under `/v1/` or `/api/acp/checkout_sessions/` answers with a JSON error of its own.

Back to the [README](../README.md).
