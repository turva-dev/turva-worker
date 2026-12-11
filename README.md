# turva-worker

The Cloudflare Worker behind [turva.dev](https://turva.dev), written in TypeScript. It serves HTML for people and Markdown for automated clients from shared content sources, with discovery metadata for agents and APIs.

I use this site as a working reference. You can inspect the code or adapt it for your own domain.

[Live site](https://turva.dev) · [Endpoint inventory](docs/endpoints.md) · [Technical reference](docs/agent-readiness.md)

## Try the two representations

Request the same page as HTML and as Markdown:

```sh
curl -H "Accept: text/html" https://turva.dev/
curl -H "Accept: text/markdown" https://turva.dev/
```

In Windows PowerShell, use `curl.exe` if `curl` resolves to `Invoke-WebRequest`. You can also open [index.md](https://turva.dev/index.md) directly.

## Requirements and layout

The Worker needs Node.js `^22.18.0 || >=24.11.0`, the range in the `engines` field of [turva-worker/package.json](turva-worker/package.json). Node runs the TypeScript tests and `tools/verify.mts` by stripping types.

There is no build step. Wrangler bundles `src/worker.ts` when you run or deploy it, and the compiler is used only to check types.

The repository root holds the docs, `tools/` and `SECURITY.md`. The Worker project is the nested folder `turva-worker/`, with `src/worker.ts`, `test/`, `wrangler.jsonc` and `public/`.

The routes `/nav.js`, `/blog-filter.js` and `/markdown-parity-check.js` serve JavaScript on purpose. Those browser scripts are kept as strings inside `src/worker.ts` and served from the Worker under `script-src 'self'`. They therefore need no inline script and no change to the content security policy. The third one only adds the busy state, the example button and the copy and save of the JSON report to the hosted Markdown parity check. The form works without it.

## Develop

Run these from the repository root. Type checking needs the full install, so use `npm ci` without `--omit=dev`:

```sh
npm --prefix turva-worker ci
npm --prefix turva-worker run dev -- --local
npm --prefix turva-worker run typecheck
npm --prefix turva-worker test
node tools/verify.mts
```

- `dev` starts Wrangler locally. Open the local URL it prints. Local storage starts without the separately managed client briefs, and links in the content still point to turva.dev until you adapt them. Review the [configuration](turva-worker/wrangler.jsonc) before testing features that use bindings.
- `typecheck` runs `tsc` three times: once for `src` under [tsconfig.json](turva-worker/tsconfig.json) with `strict` on, once for the tests under `tsconfig.test.json` and once for `tools/verify.mts` under `tsconfig.tools.json`.
- `test` runs `node --experimental-strip-types --test` over the files in `turva-worker/test/`.
- [tools/verify.mts](tools/verify.mts) compares source and documentation with [tools/facts.json](tools/facts.json). It checks published claims and file integrity, including the use of Markdown content sources. These checks are tailored to turva.dev, so update the facts and checks for your own site.

`tools/verify.mts`, the Worker's tests and the Worker itself import markdown-parity-check and css-what. If you only run the tests and `verify.mts`, `npm --prefix turva-worker ci --omit=dev --ignore-scripts` installs enough.

The live variant contacts a fixed list of declared public endpoints and the separate MCP server. It also fetches three third-party pages (the Hardenize and Internet.nl website reports and the isitagentready.com home page). For these three it checks only that each page answers with a success status, and it does not read the result the page shows. For the site's mail domain records it asks the DNS-over-HTTPS resolver at 1.1.1.2 (with the machine's own resolver as a fallback). It sends POST requests to the Worker's A2A message route and to the MCP server, and it verifies the four signed manifests against the published JWKS.

Adding `--twins` fetches every canonical page and its Markdown twin. The live checks do not deploy changes:

```sh
node tools/verify.mts --live
```

### Continuous integration

[The workflow](.github/workflows/ci.yml) runs on every push and pull request, can also be started by hand (`workflow_dispatch`), and has read-only permissions. It has two jobs and does not deploy the site.

- `test` runs on Node.js 22, 24 and 26. It installs with `npm ci --omit=dev --ignore-scripts` in `turva-worker`, runs `node --test` there and then runs `node tools/verify.mts` from the repository root.
- `typecheck` runs on Node.js 24. It installs with `npm ci --ignore-scripts` and runs `npm run typecheck`. It is a separate job because it needs the development dependencies, which the `test` job leaves out.

## Command-line tools

Two npm packages cover checks you can run against your own site:

| Package | Checks |
| --- | --- |
| [turva-llms-txt-validator](https://www.npmjs.com/package/turva-llms-txt-validator) | llms.txt structure and home-page discovery declarations. |
| [markdown-parity-check](https://www.npmjs.com/package/markdown-parity-check) | Differences between the main content of a page's HTML and Markdown representations. |

With Node.js 22 or newer installed, replace the example addresses with your own:

```sh
npx --yes turva-llms-txt-validator example.com --json
npx --yes markdown-parity-check --url https://example.com/page --format json
```

The comparison requests both formats from the same URL. Add `--markdown-url https://example.com/page.md` if your Markdown has a separate address. See the [validator](https://github.com/turva-dev/llms-txt-validator) and [parity checker](https://github.com/turva-dev/markdown-parity-check) READMEs for exit codes and limits.

This Worker also hosts both checks in the browser. The [llms.txt validator](https://turva.dev/llms-txt-validator) accepts any public domain. The [Markdown parity check](https://turva.dev/markdown-parity-check) checks turva.dev's own published pages only, so use the command above for another site.

## How it works

Page prose lives in `PAGE_MARKDOWN` in [the Worker source](turva-worker/src/worker.ts) and is rendered into HTML at the edge. The Worker code implements layout and interactive elements. Shared metadata supplies canonical URLs, Open Graph tags and JSON-LD.

The public site runs without a separate CMS or origin server. Static assets are served through Cloudflare Workers Assets. Sharing content sources reduces drift between HTML and Markdown, while the repository's checks test for inconsistencies.

The Worker also serves the hosted llms.txt validator, the hosted Markdown parity check and a public sample report. It publishes an Ed25519 public key and signatures for four discovery resources so readers can verify their response bytes.

The [MCP server](https://github.com/turva-dev/turva-mcp#connect) runs separately. This repository publishes its discovery card and links to it. The [standalone validator](https://github.com/turva-dev/llms-txt-validator) provides a CLI and Node package.

Three mechanisms let someone outside turva.dev check a claim against evidence instead of taking it on trust:

- A signature lets a reader confirm that a fetched manifest still matches the bytes that were signed. The four signed paths are `/llms.txt`, `/.well-known/agent.json`, `/.well-known/ai-plugin.json` and `/.well-known/mcp/server-card.json`, and `/.well-known/signatures.json` carries their signatures.
- A public-site brief stays at its unlisted address until it is removed on request or expires, no later than 400 days after its latest publication. It stays there so the company it named can reread what was sent. [The legal page](https://turva.dev/legal) states the rule.
- An npm package's provenance attestation lets an installer trace a published version back to the repository and workflow run that built it. Each package's SECURITY.md states its publishing provenance: [turva-llms-txt-validator](https://github.com/turva-dev/llms-txt-validator/blob/main/SECURITY.md) and [markdown-parity-check](https://github.com/turva-dev/markdown-parity-check/blob/main/SECURITY.md).

## Hosted Markdown parity check

`/markdown-parity-check` runs the comparison from the npm package [markdown-parity-check](https://github.com/turva-dev/markdown-parity-check). The Worker imports the package's library entry, which Wrangler bundles at deploy time. [turva-worker/package.json](turva-worker/package.json) and its lockfile pin the version, and the command-line tool runs the same comparison code. Fetching and limits belong to this route:

- It checks turva.dev's own published pages only. The Worker renders the page and its Markdown version through its own request handler, so a check sends no request over the network. The two tool pages are not accepted as targets.
- A well-formed public address on another host is refused with HTTP 403 and a pointer to `npx --yes markdown-parity-check`. An address that is not https, carries a user name, a password or a port, or puts a turva.dev Markdown address in the url field answers 400. Localhost, an IP address or a Markdown address on another site answers 422. Forwarding other hosts to a separate Worker is switched off in [wrangler.jsonc](turva-worker/wrangler.jsonc).
- Its limits are lower than the command-line defaults: HTML up to 512 KiB, Markdown up to 128 KiB and at most 250 000 block pairs.
- The `PARITY_LIMITER` binding allows about 10 checks per minute per client IP at each Cloudflare location, where an IPv6 client is counted by its /64 prefix. Without the binding the route answers 503 and runs nothing.
- Every response to a check carries `Cache-Control: no-store`, and the route does not write the target address or the report to its logs.

The page states the turva.dev limit in its introduction and again in the address field's own hint, so a reader sees it before typing an address. The Fill in an example button writes turva.dev's tools page into the Page URL field and resets the other options. The Check parity button is the separate step that runs the comparison.

That example returned a fail on 2026-09-11, described in [HTML and Markdown can disagree](https://turva.dev/blog/html-and-markdown-can-disagree). In that run the Related heading and its four links were in the Markdown and not in the HTML. The same four targets were links inside the HTML page's tool cards. The mismatch was fixed, and on 2026-09-29 the example returned a pass with markdown-parity-check 0.2.17. It matched 26 of 26 HTML and Markdown blocks, with 0 errors, 0 warnings and 0 infos. The current pin is in package.json.

The pinned release can be older than the latest npm release, and the report's `toolVersion` field names the one that ran. A newer package reaches the hosted page only through a site release.

## Endpoints

| Path | Purpose |
| --- | --- |
| `/` and public page routes | HTML rendered by the Worker |
| `/index.md`, `/<page>.md` | Direct Markdown representations |
| `/llms.txt`, `/llms-full.txt` | Site guide and consolidated text |
| `/robots.txt`, `/sitemap.xml` | Crawler directives and URL inventory |
| `/.well-known/search?q={query}` | Keyword search over the site's own pages, answered as Markdown (Search for Agents) |
| `/.well-known/poppy.json` | Poppy discovery document (Personal Agent Protocol 0.1), website only: protocol version, organization and an empty web object |
| `/openapi.json`, `/api/v1` | API description and endpoint index |
| `/.well-known/*` | Agent, API, authentication and commerce discovery |
| `/.well-known/mcp/server-card.json` | Discovery card for the separate MCP server |
| `/.well-known/signatures.json`, `/.well-known/jwks.json` | Detached signatures and public verification keys |
| `/api`, `/x402`, `/api/agent/*` | Payment-required responses and quote-on-request service routes |
| `/llms-txt-validator` | Structure checker with HTML and JSON responses |
| `/markdown-parity-check` | HTML and Markdown comparison of this site's pages, as a form and a JSON POST |
| `/markdown-parity-check.js` | Busy state, example button and the copy and save of the JSON report for the parity check. The form works without it |
| `/agent-readiness-audit` | Product page, with the service comparison at `/services` |
| `/samples/audit-report` | Sample report using an invented site |
| `/blog-filter.js` | Search and kind filter for the blog index. Every post remains listed without it |
| `/nav.js` | Closes the mobile menu on Escape and when focus leaves it. The menu works without it |

See [docs/endpoints.md](docs/endpoints.md) for the other endpoints, including A2A, checkout, OAuth and the OpenPGP key.

## Scanner results

The published turva.dev reference build recorded 100/100, Level 5 Agent-Native on [isitagentready.com](https://isitagentready.com/) on 2026-12-08. This is a dated measurement of this domain. A fork needs its own checks.

<details>
<summary>Category results and measurement limits</summary>

### isitagentready.com category breakdown

isitagentready.com groups its checks into five categories. In the recorded snapshot turva.dev passes every check the scanner's default run includes, optional rows and commerce included. Four of the five categories count toward the score. Commerce is optional on the scanner's page and does not count. Several checks across the Content and API categories also appear on the page as optional rows that stay out of the score.

| Category | Result |
| --- | --- |
| Discoverability | 100/100 |
| Content | 100/100 |
| Bot Access Control | 100/100 |
| API, Auth, MCP & Skill Discovery | 100/100 |
| Commerce (optional) | 100/100 |

Commerce is shown for information and passes. Individual check counts are omitted because the scanner's public page and MCP interface report different check sets.

</details>

A Commerce pass means the scanner detected the payment discovery surfaces. The payment routes return x402 challenges, and the OpenAPI description carries the Stripe card checkout links in the `x-payment-info` field of the three service routes. x402 settlement is quote-on-request and confirmed out of band. This Worker does not verify an incoming x402 payment and automatically release a paid service. Scope is agreed in writing before payment.

## Web security

Measured on 2026-12-08: all 24 categories passed on [Hardenize](https://www.hardenize.com/report/turva.dev). Measured on 2026-12-08: 98/100 on the [Internet.nl website test](https://internet.nl/site/turva.dev/) and 90/100 on the [Internet.nl email test](https://internet.nl/mail/turva.dev/).

The website deduction concerned the key-exchange hash function in one HTTPS sub-test. Its IPv6, DNSSEC and RPKI checks passed in full. The email deduction concerned IPv6, because the receiving mail servers, operated by the mail provider, publish no IPv6 address. Its DNSSEC and RPKI checks passed in full. DMARC with DKIM and SPF, and STARTTLS with DANE, also passed.

Use the linked reports for current results. [tools/facts.json](tools/facts.json) holds the recorded values and dates.

## Adapt and deploy your own site

Requires Node.js, npm and a Cloudflare account. Wrangler is a development dependency in the nested project. The repository contains turva.dev's production configuration. Before deploying a fork:

1. Replace the page content, business identity, canonical URLs, service data, payment links and discovery metadata in [the Worker source](turva-worker/src/worker.ts) with your own. Replace the x402 wallet `X402_PAY_TO` first. Every x402 challenge and the x402 manifest name it as the address that receives payment, so a fork that keeps it advertises turva.dev's wallet. The MTA-STS policy `MTA_STS_POLICY` also belongs to turva.dev. So do the OpenPGP keys and the Web Key Directory hash, which are `PGP_PUBLIC_KEY`, `PGP_PUBLIC_KEY_V6` and `PGP_WKD_HASH`, and the MCP registry key `MCP_REGISTRY_AUTH`.
2. Set your Worker name, domain routes and `zone_name` in [wrangler.jsonc](turva-worker/wrangler.jsonc). Both `workers_dev` and preview URLs are disabled, so configure routes and proxied DNS for the hostnames you intend to serve.
3. Use your own `RATE_LIMITER`, `PARITY_LIMITER`, `VALIDATOR_LIMITER`, `VALIDATOR_HOST_LIMITER` and `BRIEFIT` bindings. The Markdown parity check and the hosted llms.txt validator fail closed: they answer 503 when their limiter bindings (`PARITY_LIMITER`, or `VALIDATOR_LIMITER` and `VALIDATOR_HOST_LIMITER`) are missing. `BRIEFIT` is a KV namespace that stores separately managed client briefs, and those records are not included in this repository. Remove the corresponding functionality if your site does not need it.
4. Replace the IndexNow key and scheduled submission configuration, or remove the scheduled task if you do not use it.
5. Publish your own verification key and regenerate the detached signatures for your response bytes. This repository has no signing tool, because `tools/verify.mts` only checks signatures, so you need a script of your own to create them. Modified manifests need new signatures. Keep the private signing key outside the repository and publish only the public key and signatures.
6. The hosted llms.txt validator signs the requests it sends with Web Bot Auth. Set the Worker secret `WBA_SIGNING_KEY` to your own Ed25519 private key, as a JWK in JSON. `WBA_AGENT_URL` and `WBA_PUBLIC_JWK` in [the Worker source](turva-worker/src/worker.ts) name turva.dev, so replace both. Without a usable key the validator sends unsigned requests, and the key directory route answers 503.

The manifest signatures need no runtime secret. They are prepared ahead of deployment and stored with the public content. The validator's signing key is the only Worker secret, and it is optional. You still need your own Cloudflare bindings and deployment credentials.

After adapting the configuration and passing the checks under Develop, run from the repository root:

```sh
npm --prefix turva-worker ci
npm --prefix turva-worker run deploy
```

## From JavaScript to TypeScript

Until 20 October 2026 the Worker was one JavaScript file, `src/worker.js`, with 15 798 lines. That day it was renamed to `src/worker.ts` as a byte-identical copy, in site release 3.211.2. Types were then added in steps until `tsc` passed with `strict` on 21 October 2026, in site release 3.211.3. The tests and `tools/verify.mts` moved to TypeScript in the same work. `tools/verify.mts` now fails if a JavaScript file appears in the repository.

Renaming alone did not change what the site serves. Wrangler bundled the TypeScript source to the same bytes as the JavaScript source apart from one header comment line, so the signed manifests kept their signatures. Before the move, a strict type check of the JavaScript reported 644 errors. Typing the hosted llms.txt validator found two inputs on which it could leave `undefined` in a check's detail. A real fetch never produces them. Release 3.211.3 fixed both.

## Guides and contact

[The guides](https://turva.dev/guides) explain the surfaces implemented here. [The blog](https://turva.dev/blog) contains implementation notes and research.

Maintained by [Erik Rekola](https://github.com/erekola) in Tampere, Finland. Contact [info@turva.dev](mailto:info@turva.dev). I work in writing.

## Security

For supported versions and private vulnerability reporting, see [SECURITY.md](SECURITY.md).

## License

The Worker source is [MIT licensed](LICENSE). Third-party components bundled into the Worker, with their licenses, are listed in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md). The live turva.dev Agent API and its data are proprietary, see the [service terms](https://turva.dev/legal).
