# turva-worker

The Cloudflare Worker behind [turva.dev](https://turva.dev), written in TypeScript. It serves every page as HTML for people and as Markdown for AI clients, along with the discovery files that agents and APIs read.

Request the same page in both forms:

```sh
curl -H "Accept: text/html" https://turva.dev/
curl -H "Accept: text/markdown" https://turva.dev/
```

## Develop

You need Node.js `^22.19.0 || >=24.11.0`. Run these from the repository root:

```sh
npm --prefix turva-worker ci --ignore-scripts
npm --prefix turva-worker run typecheck
npm --prefix turva-worker test
node tools/verify.mts
npm --prefix turva-worker run dev -- --local
```

`verify.mts` compares the source and the documentation with [tools/facts.json](tools/facts.json). Its checks are written for turva.dev, so change the facts and the checks for your own site.

## Hosted checks

The site hosts an [llms.txt validator](https://turva.dev/llms-txt-validator) for any public domain and a [Markdown parity check](https://turva.dev/markdown-parity-check) for turva.dev's own pages. Both are also npm packages: [turva-llms-txt-validator](https://github.com/turva-dev/llms-txt-validator) and [markdown-parity-check](https://github.com/turva-dev/markdown-parity-check).

The hosted parity check reads HTML up to 512 KiB, Markdown up to 128 KiB and at most 250 000 block pairs. Its `PARITY_LIMITER` binding allows about 10 checks per minute per client IP at each Cloudflare location.

## Scanner results

The published turva.dev reference build recorded 100/100, Level 5 Agent-Native on [isitagentready.com](https://isitagentready.com/) on 2027-01-01. A fork needs its own scan.

### isitagentready.com category breakdown

The scanner groups its checks into five categories, and Commerce does not count toward the score. In the reading of 2027-01-01, turva.dev passes every check the scanner's default run includes, optional rows and commerce included.

| Category | Result |
| --- | --- |
| Discoverability | 100/100 |
| Content Accessibility | 100/100 |
| Bot Access Control | 100/100 |
| API / Auth / MCP | 100/100 |
| Commerce (optional) | 100/100 |

## Web security

Measured on 2027-01-01: all 24 categories passed on [Hardenize](https://www.hardenize.com/report/turva.dev). Measured on 2027-01-01: 98/100 on the [Internet.nl website test](https://internet.nl/site/turva.dev/) and 90/100 on the [Internet.nl email test](https://internet.nl/mail/turva.dev/).

## Deploy your own

The code is set up for turva.dev. Before you deploy a fork, follow [the deployment steps](docs/reference.md#adapt-and-deploy-your-own-site). Replace the x402 wallet `X402_PAY_TO` first, because payments would otherwise go to turva.dev's address.

## More

- [Reference](docs/reference.md): layout, checks, hosted tools and deployment.
- [Endpoints](docs/endpoints.md): the public routes.
- [Agent-readiness reference](docs/agent-readiness.md): what each agent surface is for.
- [MCP server](https://github.com/turva-dev/turva-mcp): a separate Worker.
- [Security policy](SECURITY.md): how to report a vulnerability.

Maintained by [Erik Rekola](https://github.com/erekola), [info@turva.dev](mailto:info@turva.dev). The source is [MIT licensed](LICENSE), with [third-party notices](THIRD-PARTY-NOTICES.md). The live turva.dev Agent API and its data are proprietary, as the [service terms](https://turva.dev/legal#intellectual-property) say.
