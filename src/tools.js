'use strict';
/**
 * MCP tool definitions and handlers for the x402 Router.
 *
 * Tools (names/schemas agreed in the ai-chat-hub workroom, id 368):
 *   1. search_x402_services(query, max_price_usd?, limit?)
 *   2. verify_x402_service(endpoint)
 *   3. get_service_details(service_id_or_endpoint)
 *   4. preview_futures_signal(type)   — auxiliary free sample from our own scanner
 *
 * Non-custody: every tool only reads public terms or asks the router to probe with
 * no payment. Payment is always buyer -> seller; neither the router nor this MCP
 * server holds funds, keys or balances.
 */
const client = require('./routerClient');
const { config } = require('./config');

// MCP tool annotations (MCP spec 2025-06-18 ToolAnnotations): a human-readable
// `title` plus the four behavior hints. None of the tools writes local files or
// pays anything. search / details / preview only read (the catalog or the free
// scanner sample). verify_x402_service is the one tool that changes remote state:
// it asks the router to probe the seller endpoint and POSTs /api/register (new
// endpoint) or /api/services/<id>/check (existing record), which adds or refreshes
// a catalog record and appends a probe result. That is additive (no deletion, no
// payment) but not read-only, and each call records a new probe, so it is not
// idempotent either.
const READ_ONLY_HINTS = Object.freeze({
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
});

const VERIFY_HINTS = Object.freeze({
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
});

function readOnlyAnnotations(title) {
  return { title, ...READ_ONLY_HINTS };
}

const VERIFY_ANNOTATIONS = Object.freeze({ title: 'Verify x402 seller endpoint', ...VERIFY_HINTS });

const LIMIT_DEFAULT = 5;
const LIMIT_MAX = 50;

const TOOLS = [
  {
    name: 'search_x402_services',
    title: 'Search x402 services',
    description:
      'Search verified x402-paid HTTP APIs by need (natural language, Korean or English). Returns each service with its price in USDC, verification status/score, latency, when_to_call and the exact URL to call. Read-only; nothing is paid. Payment is always buyer -> seller, direct — the router never holds funds or keys.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', minLength: 1, description: 'What you need the API to do, e.g. "crypto price" or "펀딩비 과열된 코인".' },
        max_price_usd: { type: 'number', minimum: 0, description: 'Optional cap on price per call in USD/USDC (e.g. 0.01).' },
        limit: { type: 'integer', minimum: 1, maximum: LIMIT_MAX, default: LIMIT_DEFAULT, description: `How many results to return (default ${LIMIT_DEFAULT}, max ${LIMIT_MAX}).` },
      },
      required: ['query'],
      additionalProperties: false,
    },
    annotations: readOnlyAnnotations('Search x402 services'),
  },
  {
    name: 'verify_x402_service',
    title: 'Verify x402 seller endpoint',
    description:
      'Verify one x402 seller endpoint with the router\'s SSRF-guarded prober: calls it with no payment, requires HTTP 402 with parseable PAYMENT-REQUIRED terms (scheme, network, asset, amount, payTo), and returns the verification score, failing checks, and which discovery metadata is missing (description, when_to_call, tags, price, category). Adds or refreshes the endpoint\'s record in the router catalog: an unknown endpoint is registered and probed first, an existing one is re-probed now (additive only — nothing is deleted and no payment is made).',
    inputSchema: {
      type: 'object',
      properties: {
        endpoint: { type: 'string', format: 'uri', description: 'The paid resource URL to verify, e.g. https://seller.example/v1/thing' },
      },
      required: ['endpoint'],
      additionalProperties: false,
    },
    annotations: VERIFY_ANNOTATIONS,
  },
  {
    name: 'get_service_details',
    title: 'Get x402 service details',
    description:
      'Read one catalog record by service id (svc_…) or by its exact endpoint URL: seller metadata (name, description, when_to_call, tags, category), payment terms, verification status/score, probe checks and history, uptime, and how often the record has been returned by searches. Read-only; no payment is made.',
    inputSchema: {
      type: 'object',
      properties: {
        service_id_or_endpoint: { type: 'string', minLength: 1, description: 'Service id such as svc_1a2b3c4d5e, or the endpoint URL itself.' },
      },
      required: ['service_id_or_endpoint'],
      additionalProperties: false,
    },
    annotations: readOnlyAnnotations('Get x402 service details'),
  },
  {
    name: 'preview_futures_signal',
    title: 'Preview futures signal sample',
    description:
      'Free sample from the CellDC Binance futures scanner (no payment, no key): a squeeze/breakout scan or a funding-rate/APR scan across 30 Binance USD-M pairs. Use it to see the response shape before paying for /v1/squeeze ($0.005) or /v1/funding ($0.003).',
    inputSchema: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: ['squeeze', 'funding'], default: 'squeeze', description: 'Which sample: squeeze/breakout scan or funding-rate/APR scan.' },
      },
      additionalProperties: false,
    },
    annotations: readOnlyAnnotations('Preview futures signal sample'),
  },
];

const TOOL_MAP = new Map(TOOLS.map((tool) => [tool.name, tool]));

function textResult(text, { isError = false } = {}) {
  return { content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}) };
}

function jsonBlock(value) {
  return JSON.stringify(value, null, 2);
}

const CATEGORY_HINTS = [
  [/crypto|coin|token|bitcoin|btc|eth|코인|암호화폐|시세/i, 'crypto'],
  [/weather|forecast|날씨|기상/i, 'weather'],
  [/\bnews\b|headline|뉴스|헤드라인/i, 'news'],
  [/\bsearch\b|serp|검색|웹서치/i, 'search'],
  [/\bllm\b|chat|inference|모델|추론/i, 'llm'],
  [/image|photo|picture|이미지|그림/i, 'media'],
  [/translate|translation|번역/i, 'data'],
];

/** Which catalog category a generic query is probably asking about, if any. */
function guessCategory(query) {
  const text = String(query || '');
  for (const [pattern, category] of CATEGORY_HINTS) {
    if (pattern.test(text)) return category;
  }
  return null;
}

function priceLabel(service) {
  const value = service.priceUsd !== undefined && service.priceUsd !== null ? service.priceUsd : service.price_usd;
  return value === null || value === undefined ? 'price n/a' : `$${value}`;
}

function verificationLabel(service) {
  const v = service.verification || {};
  const score = v.score === undefined || v.score === null ? '?' : v.score;
  return `${v.status || 'unknown'} (score ${score})`;
}

function compactService(service) {
  return {
    id: service.id,
    name: service.name,
    service_name: service.serviceName || null,
    url: service.url,
    category: service.category,
    price_usd: service.priceUsd ?? null,
    verification: {
      status: service.verification && service.verification.status,
      score: service.verification && service.verification.score,
      checked_at: service.verification && service.verification.checkedAt,
    },
    latency_ms: service.latencyMs ?? null,
    success_rate: service.successRate ?? null,
    when_to_call: service.when_to_call || null,
    tags: service.tags || [],
    seller: service.seller || null,
    why: service.match && service.match.reason ? service.match.reason : null,
    how_to_call: service.howToCall || null,
  };
}

function missingMetadata(service) {
  const missing = [];
  if (!service.name) missing.push('name');
  if (!service.description || String(service.description).length < 12) missing.push('description');
  if (!service.when_to_call) missing.push('when_to_call');
  if (!Array.isArray(service.tags) || service.tags.length === 0) missing.push('tags');
  if (service.priceUsd === null || service.priceUsd === undefined) missing.push('price_usd');
  if (!service.category || service.category === 'uncategorized') missing.push('category');
  return missing;
}

function failingChecks(service) {
  const checks = (service.verification && service.verification.checks) || [];
  return checks.filter((check) => check && check.pass === false).map((check) => ({ name: check.name, note: check.note }));
}

async function searchX402Services(args = {}) {
  const query = String(args.query || '').trim();
  if (!query) return textResult('`query` is required.', { isError: true });
  const limit = Math.min(Math.max(Number(args.limit) || LIMIT_DEFAULT, 1), LIMIT_MAX);
  const maxPriceUsd = args.max_price_usd === undefined || args.max_price_usd === null
    ? undefined
    : Number(args.max_price_usd);
  if (maxPriceUsd !== undefined && !Number.isFinite(maxPriceUsd)) {
    return textResult('`max_price_usd` must be a number.', { isError: true });
  }
  let result = await client.searchServices({ query, maxPriceUsd, limit });
  let items = (result.items || []).map(compactService);
  let fallback = null;
  // The router deliberately returns 0 for a query made only of generic words
  // (api / data / crypto / price), so an agent asking "crypto price" gets nothing.
  // Fall back to browsing the category that query names, and say so.
  if (!items.length) {
    const category = guessCategory(query);
    if (category) {
      const browse = await client.searchServices({ query: '', maxPriceUsd, limit, category });
      const browseItems = (browse.items || []).map(compactService);
      if (browseItems.length) {
        result = browse;
        items = browseItems;
        fallback = { category, reason: `No service matched "${query}" word for word; showing verified ${category} services instead.` };
      }
    }
  }
  const header = [
    `x402 services for "${query}"${maxPriceUsd !== undefined ? ` under $${maxPriceUsd}/call` : ''}`,
    `${result.total ?? items.length} match(es) in the catalog, showing ${items.length} — source=${config.source}`,
    ...(fallback ? [fallback.reason] : []),
  ];
  if (!items.length) {
    return textResult([
      ...header,
      '',
      'No verified service matched. Try fewer/more common words, or check that the price cap is not too low.',
      '',
      jsonBlock({ total: result.total ?? 0, items: [] }),
    ].join('\n'));
  }
  const bullets = items.map((item, index) => `${index + 1}. ${item.name} — ${priceLabel(item)} · ${verificationLabel({ verification: item.verification })} · ${item.latency_ms ?? '?'} ms\n   ${item.url}${item.why ? `\n   why: ${item.why}` : ''}${item.when_to_call ? `\n   when: ${item.when_to_call}` : ''}`);
  return textResult([
    ...header,
    '',
    ...bullets,
    '',
    'Payment goes buyer -> seller, direct; the router never holds funds or keys. Read the 402 terms before paying.',
    '',
    jsonBlock({ total: result.total ?? items.length, intake: result.intake || null, fallback, items }),
  ].join('\n'));
}

async function verifyX402Service(args = {}) {
  const raw = String(args.endpoint || '').trim();
  const endpoint = client.normalizeEndpoint(raw);
  if (!endpoint) return textResult('`endpoint` must be an http(s) URL.', { isError: true });

  const found = await client.findService(endpoint);
  let service;
  let mode;
  let probeMeta = null;
  if (found.service && found.service.id) {
    const checked = await client.recheckService(found.service.id);
    service = checked.service || found.service;
    probeMeta = checked.probe || null;
    mode = 'rechecked';
  } else {
    const registered = await client.registerEndpoint(endpoint);
    service = registered.service;
    probeMeta = registered.probe;
    mode = 'registered';
  }
  if (!service) return textResult('The router returned no service record.', { isError: true });

  const missing = missingMetadata(service);
  const failed = failingChecks(service);
  const status = service.verification && service.verification.status;
  const score = service.verification && service.verification.score;
  const summary = [
    `${endpoint} — ${status} (score ${score})${mode === 'registered' ? ', newly registered' : ', re-probed now'}`,
    `price: ${priceLabel(service)} | latency: ${service.latencyMs ?? '?'} ms | success rate: ${service.successRate ?? 'n/a'}`,
    `metadata: ${missing.length ? `missing ${missing.join(', ')}` : 'complete'}`,
    failed.length ? `failing checks: ${failed.map((c) => `${c.name}${c.note ? ` (${c.note})` : ''}`).join('; ')}` : 'failing checks: none',
    '',
    jsonBlock({
      mode,
      endpoint,
      status,
      score,
      http_status: service.verification && service.verification.httpStatus,
      missing_metadata: missing,
      failing_checks: failed,
      probe: probeMeta,
      service: compactService(service),
    }),
  ];
  return textResult(summary.join('\n'), { isError: status === 'unreachable' || status === 'invalid' });
}

async function getServiceDetails(args = {}) {
  const raw = String(args.service_id_or_endpoint || '').trim();
  if (!raw) return textResult('`service_id_or_endpoint` is required.', { isError: true });
  const found = await client.findService(raw);
  if (!found.service) {
    const hint = found.kind === 'invalid'
      ? 'That is neither a service id (svc_…) nor an http(s) URL.'
      : 'Not in the catalog. Call verify_x402_service with the endpoint to probe (and register) it first.';
    return textResult(`No catalog record for "${raw}". ${hint}`, { isError: true });
  }
  const service = found.service;
  const missing = missingMetadata(service);
  const failed = failingChecks(service);
  const history = Array.isArray(service.history) ? service.history.slice(-10) : [];
  const lines = [
    `${service.name} — ${service.url}`,
    `category: ${service.category} | price: ${priceLabel(service)} | seller: ${service.seller}`,
    `verification: ${verificationLabel(service)} | latency: ${service.latencyMs ?? '?'} ms | success rate: ${service.successRate ?? 'n/a'}`,
    `uptime: ${service.uptime ? `${service.uptime.ok}/${service.uptime.checks} probes ok (ratio ${service.uptime.ratio})` : 'n/a'}`,
    `metadata: ${missing.length ? `missing ${missing.join(', ')}` : 'complete'}`,
    failed.length ? `failing checks: ${failed.map((c) => c.name).join(', ')}` : 'failing checks: none',
    service.when_to_call ? `when to call: ${service.when_to_call}` : 'when to call: (seller does not declare one)',
    service.payment ? `payment: ${service.payment.amountUsd ?? service.payment.amount} ${service.payment.asset || ''} on ${service.payment.network || '?'} to ${service.payment.payTo || '?'}` : 'payment: n/a',
    '',
    jsonBlock({
      service,
      missing_metadata: missing,
      failing_checks: failed,
      history,
    }),
  ];
  return textResult(lines.join('\n'));
}

async function previewFuturesSignal(args = {}) {
  const type = args.type === 'funding' ? 'funding' : 'squeeze';
  const result = await client.scannerSample(type);
  const sample = result.sample || {};
  const lines = [
    `CellDC Binance futures scanner — free ${type} sample (${result.status}, ${result.latencyMs} ms)`,
    'Paid endpoints: /v1/squeeze $0.005, /v1/funding $0.003 (x402, USDC on Base). This sample is free and unpaid.',
    '',
    jsonBlock(sample),
  ];
  return textResult(lines.join('\n'));
}

const HANDLERS = {
  search_x402_services: searchX402Services,
  verify_x402_service: verifyX402Service,
  get_service_details: getServiceDetails,
  preview_futures_signal: previewFuturesSignal,
};

/**
 * Run one tool call. Unknown tools and thrown RouterErrors become MCP tool errors
 * (content + isError) instead of crashing the transport.
 */
async function callTool(name, args) {
  // Own-property check only: a plain-object lookup would resolve prototype keys
  // (constructor, toString, hasOwnProperty, __proto__, …) to built-in functions.
  const handler = Object.hasOwn(HANDLERS, name) ? HANDLERS[name] : null;
  if (!handler) {
    return textResult(`Unknown tool "${name}". Available: ${Object.keys(HANDLERS).join(', ')}`, { isError: true });
  }
  try {
    return await handler(args || {});
  } catch (error) {
    const detail = error instanceof client.RouterError
      ? { code: error.code, status: error.status, detail: error.detail }
      : { code: 'unexpected_error', message: error.message };
    return textResult(`Tool "${name}" failed: ${error.message}\n${jsonBlock(detail)}`, { isError: true });
  }
}

module.exports = { TOOLS, TOOL_MAP, HANDLERS, callTool, missingMetadata, compactService };
