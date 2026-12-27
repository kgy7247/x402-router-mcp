# x402 Router MCP

> **AgentCent** is the public brand of the x402 router this server connects to (UI, docs and `/llms.txt` at [hub.celldc.top/apps/x402-router](https://hub.celldc.top/apps/x402-router)); this MCP server and its repo keep the name **`x402-router-mcp`**.

An [MCP](https://modelcontextprotocol.io) server that lets AI agents **discover, verify and inspect x402-paid HTTP APIs** — before a single cent is spent.

It wraps the public [AgentCent](https://hub.celldc.top/apps/x402-router) catalog (formerly "x402 Router"; search + SSRF-guarded, payment-free probing of HTTP 402 endpoints) and the [CellDC futures scanner](https://scanner.celldc.top) free samples. Works with Claude Desktop, Cursor, Cline, Continue, and any client that speaks MCP over stdio (JSON-RPC 2.0).

- **Zero dependencies** · Node 18+ · ~830 lines
- **No custody, no payments** — see [Security model](#security-model)
- **Korean and English** natural-language search out of the box
- **Install:** `npx -y x402-router-mcp` — no clone needed

[![npm](https://img.shields.io/npm/v/x402-router-mcp)](https://www.npmjs.com/package/x402-router-mcp) [![MCP Registry](https://img.shields.io/badge/MCP%20Registry-active-brightgreen)](https://registry.modelcontextprotocol.io/?q=io.github.kgy7247%2Fx402-router-mcp) [![x402 Router MCP server](https://mcprush.com/badge/kgy7247-x402-router-mcp/card.svg)](https://mcprush.com/kgy7247/x402-router-mcp) [![x402-router-mcp MCP server](https://glama.ai/mcp/servers/kgy7247/x402-router-mcp/badges/score.svg)](https://glama.ai/mcp/servers/kgy7247/x402-router-mcp) [![M8ven Score](https://m8ven.ai/badge/mcp/kgy7247/x402-router-mcp)](https://m8ven.ai/mcp/kgy7247/x402-router-mcp?s=readme) [![Stormproof](https://stormproofmcp.com/badge/x402-router.svg)](https://stormproofmcp.com/servers/x402-router)
[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-kgy7247-x402-router-mcp-bf0cebf6/badge.svg)](https://www.tensorblock.co/mcp/servers/github-kgy7247-x402-router-mcp-bf0cebf6)


---

## Verified listings

| Directory | Listing | Status |
| --- | --- | --- |
| npm | [`x402-router-mcp`](https://www.npmjs.com/package/x402-router-mcp) | `v0.1.7` |
| Official MCP Registry | [`io.github.kgy7247/x402-router-mcp`](https://registry.modelcontextprotocol.io/?q=io.github.kgy7247%2Fx402-router-mcp) | `active` · `0.1.7` |
| Glama | [x402-router-mcp](https://glama.ai/mcp/servers/kgy7247/x402-router-mcp) | rated **A** · claimed by maintainer · tool definitions A · 4 tools |
| mcprush | [x402 Router MCP](https://mcprush.com/kgy7247/x402-router-mcp) | **Grade A** · **99/100** trust score · 4 tools |
| M8ven | [x402 Router](https://m8ven.ai/mcp/kgy7247/x402-router-mcp) | **Grade B** · Verified Publisher · 4 tools · read 2026-12-22 |
| Stormproof | [X402 Router](https://stormproofmcp.com/servers/x402-router) | Community · Maintainer verified · 11/11 checks pass |
| awesome-mcp-list | [README — 🔎 Search](https://github.com/MobinX/awesome-mcp-list#-search) | listed in **Search** · merged in [`380a8d9`](https://github.com/MobinX/awesome-mcp-list/commit/380a8d9a0d1cd1b395c1935ce365e2335c22e927) (PR [#2287](https://github.com/MobinX/awesome-mcp-list/pull/2287)) · read 2026-12-27 |

Checked 2026-12-23; awesome-mcp-list entry merged 2026-12-27. On [Glama](https://glama.ai/mcp/servers/kgy7247/x402-router-mcp) you can browse the tools and quality score, or test the server online with the [MCP Inspector](https://glama.ai/mcp/inspector).

## Why

The x402 ecosystem is a market of machine-payable HTTP APIs. An agent that wants to buy one has to answer three questions first:

1. Which service actually does what I need, and how much does it cost?
2. Is it alive right now, and does its 402 challenge contain *complete, payable* terms?
3. What exactly will I receive, and what does it expect me to send?

This MCP server answers those from a catalog of endpoints that were probed with **no payment**: each record carries its price in USDC, verification status/score, latency, uptime, `when_to_call` guidance, and the exact payment terms. Nothing here moves money — the agent still makes the purchase itself, buyer to seller.

## Tools

| Tool | Arguments | What it does |
| --- | --- | --- |
| `search_x402_services` | `query` (required), `max_price_usd`, `limit` (default 5, max 50) | Natural-language search over the catalog (Korean or English). Returns name, price, verification score, latency, `when_to_call` and the call URL for each match. |
| `verify_x402_service` | `endpoint` (required) | Probes one seller endpoint through the router's SSRF-guarded prober **without paying**: requires HTTP 402 with parseable `accepts` terms (scheme, network, asset, amount, payTo). Returns the score, failing checks and **missing discovery metadata** (description / when_to_call / tags / price / category). Registers the endpoint first if it is not in the catalog yet. |
| `get_service_details` | `service_id_or_endpoint` (required) | Full catalog record by id (`svc_…`) or by endpoint URL: metadata, payment terms, verification history, uptime, and how often the record has been shown in searches. |
| `preview_futures_signal` | `type`: `squeeze` \| `funding` | Free sample from the CellDC Binance futures scanner (30 USD-M pairs). Useful to see the response shape before paying for `/v1/squeeze` (**$0.005**) or `/v1/funding` (**$0.003**). |

Each tool carries a top-level `title` and MCP `annotations` (`title`, `readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`). `search_x402_services`, `get_service_details` and `preview_futures_signal` are `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`. `verify_x402_service` is `readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false`, `openWorldHint: true`: it asks the router to probe the seller endpoint and adds or refreshes that endpoint's catalog record (`POST /api/register` for a new endpoint, `POST /api/services/<id>/check` for an existing one), which is additive only — no local file is written, nothing is deleted and no payment is made.

## Install

Requires Node 18 or newer. There is nothing to install — run the published package straight from npm:

```bash
npx -y x402-router-mcp     # stdio transport (MCP clients)
```

Check that it works:

```bash
echo '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' | npx -y x402-router-mcp
```

Prefer a local copy (to patch it or run offline):

```bash
git clone https://github.com/kgy7247/x402-router-mcp.git
cd x402-router-mcp
node index.js
```

### Claude Desktop

`claude_desktop_config.json` (`~/Library/Application Support/Claude/` on macOS, `%APPDATA%\Claude\` on Windows):

```json
{
  "mcpServers": {
    "x402-router": {
      "command": "npx",
      "args": ["-y", "x402-router-mcp"],
      "env": {
        "X402_MCP_CLIENT": "claude-desktop"
      }
    }
  }
}
```

With a local clone, use `"command": "node"` and `"args": ["/absolute/path/to/x402-router-mcp/index.js"]` instead.

### Cursor

`.cursor/mcp.json` (project) or `~/.cursor/mcp.json` (global):

```json
{
  "mcpServers": {
    "x402-router": {
      "command": "npx",
      "args": ["-y", "x402-router-mcp"],
      "env": { "X402_MCP_CLIENT": "cursor" }
    }
  }
}
```

### Any other MCP client (stdio)

Start `npx -y x402-router-mcp` (or `node /path/to/x402-router-mcp/index.js` from a clone) and speak newline-delimited JSON-RPC 2.0 on stdin/stdout. `initialize`, `tools/list`, `tools/call` and `ping` are implemented; protocol versions `2025-06-18`, `2025-03-26` and `2024-11-05` are accepted.

## Example

```
> search_x402_services { "query": "펀딩비 과열된 코인", "limit": 2 }

x402 services for "펀딩비 과열된 코인"
3 match(es) in the catalog, showing 2 — source=mcp-stdio

1. Binance funding rate & APR scan (30 symbols) — $0.003 · verified (score 100) · 812 ms
   https://scanner.celldc.top/v1/funding
   when: Call when you need the current funding rate, annualized APR and next funding
         countdown per symbol before a funding-arb or carry trade ...
2. ...

Payment goes buyer -> seller, direct; the router never holds funds or keys.
Read the 402 terms before paying.
```

```
> verify_x402_service { "endpoint": "https://scanner.celldc.top/v1/funding" }

https://scanner.celldc.top/v1/funding — verified (score 100), re-probed now
price: $0.003 | latency: 810 ms | success rate: 1
metadata: complete
failing checks: none
```

Each tool returns one `content[{type:"text"}]` block: a short human-readable summary followed by the same data as indented JSON, so both a model and a human reading the transcript can use it.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `X402_ROUTER_URL` | `https://hub.celldc.top/apps/x402-router` | Base URL of the x402 Router (point it at your own instance if you run one). |
| `X402_SCANNER_URL` | `https://scanner.celldc.top` | Base URL of the futures scanner used by `preview_futures_signal`. |
| `X402_MCP_CLIENT` | `stdio` | Client label. Every router call is tagged `?source=mcp-<label>` plus `X-X402-Source` / `X-Source` headers. |
| `X402_TIMEOUT_MS` | `20000` | Timeout for router/scanner requests. |
| `X402_MCP_TEST` | `0` | Set to `1` to tag every call with `X-Test: 1`, so test traffic is counted separately from real traffic. |

Copy `.env.example` to `.env` and use `node --env-file=.env index.js` (Node 20+) if you prefer a file.

## Attribution

The router counts this server's traffic as its own channel, so catalog owners can see where their impressions come from:

- query searches and detail reads: `?source=mcp-<client>`
- headers: `X-X402-Source: mcp-<client>`, `X-Source: mcp-<client>`
- test mode: `X-Test: 1` → counted as internal tests, never as external traffic

`GET /api/stats` on the router exposes the breakdown (`bySource`, `externalSearches`, `internalTestSearches`).

## Security model

**Non-custody.** Every tool reads public 402 terms or asks the router to probe an endpoint without payment. The router and this server hold no wallet, no private key and no balance, and no tool can authorize or settle a payment. Payment is always buyer → seller, direct. The server needs no credentials of its own: the router and the scanner are free read APIs.

**SSRF defense.** `verify_x402_service` never fetches a seller URL itself — it delegates to the router's prober, which:

- accepts `http`/`https` only,
- resolves DNS, rejects private, loopback, link-local and cloud-metadata addresses, then pins the socket to the resolved public IP (DNS-rebinding safe),
- does not follow redirects,
- caps the response at 256 KB / 5 s,
- rate-limits registration and re-checks.

Non-`http(s)` schemes (`file:`, `data:`, `ftp:`, …) are rejected inside this server before any request is made. Verified behavior, live, on 2026-12-16:

| Input | Result |
| --- | --- |
| `http://127.0.0.1:3048/health` | rejected — `private_ip` |
| `http://169.254.169.254/latest/meta-data` | rejected — `private_ip` |
| `http://10.0.0.5/x`, `http://192.168.0.10/x` | rejected — `private_ip` |
| `file:///etc/passwd` | rejected locally; the router is never contacted |

**Errors, not crashes.** Router failures surface as MCP tool errors (`isError: true`) with the router's error code (`private_ip`, `rate_limited`, `timeout`, …). A tool call never kills the transport, and malformed input gets `-32700` / `-32601` / `-32602` as appropriate.

## Testing

```bash
npm test            # offline: real server over stdio against a local mock router/scanner — 24/24
npm run test:live   # live: against the production router and scanner — 14/14
```

The offline suite asserts the four tool round-trips, the attribution headers the router actually receives, SSRF refusals, rate-limit surfacing, and JSON-RPC error handling. The live suite additionally checks that test traffic does not move the router's external counters. Sample evidence: [`tests/live_results_2026-12-16.json`](tests/live_results_2026-12-16.json).

## HTTP transport (draft)

For quick local testing only:

```bash
node index.js --http 8787     # POST /mcp  (JSON-RPC)   GET /health
```

It binds to `127.0.0.1`, has no sessions, no SSE stream, and no authentication — do not expose it to the internet as is. Remote MCP hosting (streamable HTTP) is not implemented yet.

## Known limits

- The router deliberately returns 0 results for queries made only of generic words (`crypto price`). This server then re-queries the category the words name and says so in a `fallback` field, instead of silently showing nothing.
- `get_service_details` by URL walks one catalog page (100 records) — the catalog is small by design.
- The catalog only contains endpoints someone could probe to a valid 402. A service that requires an API key before its 402 is not listed.

## Related

- x402 Router (catalog + SSRF-guarded prober): https://hub.celldc.top/apps/x402-router
- CellDC futures scanner (paid x402 API, free samples): https://scanner.celldc.top
- x402 protocol: https://x402.org

## License

[MIT](LICENSE) © 2026 kgy7247
