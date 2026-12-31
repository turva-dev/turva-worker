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

The Worker needs Node.js `^22.19.0 || >=24.11.0`, the range in the `engines` field of [turva-worker/package.json](turva-worker/package.json). Wrangler sets the 22.19.0 floor. Node runs the TypeScript tests and `tools/verify.mts` by stripping types.

There is no build step. Wrangler bundles `src/worker.ts` when you run or deploy it, and the compiler is used only to check types.

The repository root holds the docs, `tools/` and `SECURITY.md`. The Worker project is the nested folder `turva-worker/`, with `src/worker.ts`, `test/`, `wrangler.jsonc` and `public/`.

The routes `/nav.js`, `/blog-filter.js`, `/llms-txt-validator.js` and `/markdown-parity-check.js` serve JavaScript on purpose. Pages link them with a `?v=` value computed from the script's text, so a browser does not reuse its cached copy of a script that has changed. Those browser scripts are kept as strings inside `src/worker.ts` and served from the Worker under `script-src 'self'`. They therefore need no inline script and no change to the content security policy.

## Develop

Run these from the repository root. Type checking needs the full install, so use `npm ci` without `--omit=dev`:

```sh
npm --prefix turva-worker ci --ignore-scripts
npm --prefix turva-worker run typecheck
npm --prefix turva-worker test
node tools/verify.mts
npm --prefix turva-worker run dev -- --local
```

- `ci --ignore-scripts` installs the locked versions without running the install scripts of any dependency, as the workflow does. Bundling, the tests and the type check work without those scripts. The `allowScripts` list in `turva-worker/package.json` is not enough on its own, because npm 11 only warns about a script outside the list and still runs it.
- `typecheck` runs `tsc` three times: once for `src` under [tsconfig.json](turva-worker/tsconfig.json) with `strict` on, once for the tests under `tsconfig.test.json` and once for `tools/verify.mts` under `tsconfig.tools.json`.
- `test` runs `node --experimental-strip-types --test` over the files in `turva-worker/test/`.
- [tools/verify.mts](tools/verify.mts) compares source and documentation with [tools/facts.json](tools/facts.json). It checks published claims and file integrity, including the use of Markdown content sources. These checks are tailored to turva.dev, so update the facts and checks for your own site.
- `dev` starts Wrangler locally and keeps running until you stop it, so it is the last command. Open the local URL it prints. Local storage starts without the separately managed client briefs, and links in the content still point to turva.dev until you adapt them. Review the [configuration](turva-worker/wrangler.jsonc) before testing features that use bindings.

`tools/verify.mts`, the Worker's tests and the Worker itself import markdown-parity-check and css-what. Two test files also import four Markdown parsing packages, and the tests' stand-in for a browser, `test-support/browser.ts`, imports htmlparser2 and css-select. All six are listed as development dependencies. Use the full install for the tests. If you only run `verify.mts`, `npm --prefix turva-worker ci --omit=dev --ignore-scripts` installs enough.

The live variant contacts a fixed list of declared public endpoints and the separate MCP server. It also fetches three third-party pages (the Hardenize and Internet.nl website reports and the isitagentready.com home page). For these three it follows redirects one at a time and fetches each address only when it is https on the default port with no credentials, and its host is not an IP address, a single label or a name under .localhost, .local, .localdomain, .internal, .lan or .home.arpa. It checks only that the last answer has a success status, and it does not read the result the page shows. A path or address that a served file or an MCP answer names is fetched only when it is on the expected origin. For the site's mail domain records it asks the DNS-over-HTTPS resolver at 1.1.1.2 (with the machine's own resolver as a fallback). It sends POST requests to the Worker's A2A message route and to the MCP server, and verifies the four signed manifests against the published JWKS. The site publishes that key itself, so the check shows that each manifest matches its signature. It does not show who holds the key.

Adding `--twins` to the live run fetches every canonical page and its Markdown twin. Without `--live` the flag does nothing, and the closing hint of a static run names it. The live checks do not deploy changes:

```sh
node tools/verify.mts --live
```

### Continuous integration

[The workflow](.github/workflows/ci.yml) runs on every push to main and on every pull request, and it can also be started by hand with `workflow_dispatch`. It has read-only permissions and two jobs, and it does not deploy the site.

- `test` runs on Node.js 22.19.0, 22, 24.11.0, 24 and 26, so both lower bounds of the `engines` range are tested. It installs with `npm ci --ignore-scripts` in `turva-worker` and runs `npm audit --omit=dev --audit-level=moderate` there, which fails the build on a runtime dependency with a moderate or worse advisory. It then runs `node --test` followed by `node tools/verify.mts` from the repository root.
- `typecheck` runs on Node.js 24, installs with `npm ci --ignore-scripts` and runs `npm run typecheck`. It is a separate job so that the compiler runs once and not once per Node.js version.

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

The comparison requests both formats from the same URL. See the [validator](https://github.com/turva-dev/llms-txt-validator) and [parity checker](https://github.com/turva-dev/markdown-parity-check) READMEs for exit codes and limits.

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

That example returned a fail on 2026-09-11, described in [HTML and Markdown can disagree](https://turva.dev/blog/html-and-markdown-can-disagree). The mismatch was fixed, and on 2026-09-29 the example returned a pass with markdown-parity-check 0.2.17. It matched 26 of 26 HTML and Markdown blocks, with 0 errors, 0 warnings and 0 infos.

A newer release of the package reaches the hosted page only through a site release.

## Endpoints

The Worker serves the page routes with their Markdown twins, the discovery documents for agents and APIs, the signed manifests and their keys, the payment-required routes, the two hosted checks and the small scripts those pages use. [docs/endpoints.md](docs/endpoints.md) lists the public routes with their purpose, including A2A, checkout, OAuth and the OpenPGP key. It leaves out the unlisted brief addresses, the legacy redirects and the static files in `public/` other than the badge image `/badge.svg`.

## Scanner results

The published turva.dev reference build recorded 100/100, Level 5 Agent-Native on [isitagentready.com](https://isitagentready.com/) on 2026-12-08. This is a dated measurement of this domain. A fork needs its own checks.

<details>
<summary>Category results and measurement limits</summary>

### isitagentready.com category breakdown

isitagentready.com groups its checks into five categories. In the recorded snapshot turva.dev passes every check the scanner's default run includes, optional rows and commerce included. Four of the five categories count toward the score. Commerce is optional on the scanner's page and does not count. Several checks across the Content Accessibility and API / Auth / MCP categories also appear on the page as optional rows that stay out of the score.

| Category | Result |
| --- | --- |
| Discoverability | 100/100 |
| Content Accessibility | 100/100 |
| Bot Access Control | 100/100 |
| API / Auth / MCP | 100/100 |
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
3. Use your own `RATE_LIMITER`, `PARITY_LIMITER`, `VALIDATOR_LIMITER`, `VALIDATOR_HOST_LIMITER`, `SITE_SEARCH_LIMITER`, `SITE_SEARCH` and `BRIEFIT` bindings. The Markdown parity check and the hosted llms.txt validator fail closed. Without `PARITY_LIMITER` the parity route answers 503 to every check, turva.dev's own pages included. The validator answers 503 when `VALIDATOR_LIMITER` or `VALIDATOR_HOST_LIMITER` is missing. The validator is not limited for `turva.dev` and `www.turva.dev`, which it reads from the Worker's own constants and never fetches, so those two hosts bypass the limiter. The `SITE_SEARCH` binding points to a Cloudflare AI Search instance that the site search asks before its own keyword search. Create an instance for your own site and put its name in `instance_name` in [wrangler.jsonc](turva-worker/wrangler.jsonc). The instance must exist when you deploy. If you do not want AI Search, remove the `ai_search` block and the `SITE_SEARCH_LIMITER` entry from `wrangler.jsonc`. The keyword search then answers every query. The configuration test in `turva-worker/test/site-search-ai.test.ts` expects turva.dev's instance name and limit, so change that test as well. `BRIEFIT` is a KV namespace that stores separately managed client briefs, and those records are not included in this repository. Remove the corresponding functionality if your site does not need it.
4. Replace the IndexNow key and scheduled submission configuration, or remove the scheduled task if you do not use it.
5. Publish your own verification key and regenerate the detached signatures for your response bytes. This repository has no signing tool, because `tools/verify.mts` only checks signatures, so you need a script of your own to create them. Modified manifests need new signatures. Keep the private signing key outside the repository and publish only the public key and signatures.
6. The hosted llms.txt validator signs the requests it sends with Web Bot Auth. Set the Worker secret `WBA_SIGNING_KEY`, the only one this Worker uses, to your own Ed25519 private key, as a JWK in JSON. `WBA_AGENT_URL` and `WBA_PUBLIC_JWK` in [the Worker source](turva-worker/src/worker.ts) name turva.dev, so replace both. Without a usable key the validator sends unsigned requests, and the key directory route answers 503.
7. `WEBMCP_SCRIPT` in the Worker source is an inline script, and the content security policy in `CSP_HTML` pins its SHA-256 hash. If you edit the script, update the hash in `CSP_HTML` as well. A browser does not run the script when the hash no longer matches, and `tools/verify.mts` fails on the mismatch.
8. Host names and own-host checks across the Worker source name turva.dev. Examples are the validator's branch for its own host, the IndexNow host and the example address on the parity page. The parity check also accepts only the site's own pages, and `searchChunkPath` drops an AI Search result from any other host. Replace every such host with your own. The live variant of `tools/verify.mts` is hard-coded to turva.dev, mcp.turva.dev, mta-sts.turva.dev and the mail records of turva.dev, so change its hosts before you run it against your own site.

The manifest signatures need no runtime secret. They are prepared ahead of deployment and stored with the public content. The signing key of the validator is optional. You still need your own Cloudflare bindings and deployment credentials.

After adapting the configuration and passing the checks under Develop, the tests included, run from the repository root:

```sh
npm --prefix turva-worker ci --ignore-scripts
npm --prefix turva-worker run deploy
```

## From JavaScript to TypeScript

The Worker, its tests and `tools/verify.mts` are TypeScript, and `tools/verify.mts` fails if a JavaScript file appears in the repository. The dated history of the move is in [docs/history.md](docs/history.md).

## Guides and contact

[The guides](https://turva.dev/guides) explain the surfaces implemented here. [The blog](https://turva.dev/blog) contains implementation notes and research.

Maintained by [Erik Rekola](https://github.com/erekola) in Tampere, Finland. Contact [info@turva.dev](mailto:info@turva.dev). I work in writing.

## Security

For supported versions and private vulnerability reporting, see [SECURITY.md](SECURITY.md).

## License

The Worker source is [MIT licensed](LICENSE). [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) gives the license of the two third-party materials copied into the Worker source. It also summarizes the licenses of the runtime npm packages that Wrangler bundles, which the lockfile lists one by one. The live turva.dev Agent API and its data are proprietary. See the [service terms](https://turva.dev/legal#intellectual-property).
