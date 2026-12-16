'use strict';
/**
 * Thin HTTP client for the x402 Router (catalog + SSRF-guarded probes) and the
 * CellDC futures scanner (free samples).
 *
 * Every call to the router carries the MCP attribution:
 *   ?source=mcp-<client>   +   X-X402-Source: mcp-<client>   (+ X-Source alias)
 * so /api/stats can separate MCP traffic from web, bazaar and internal tests.
 */
const { config } = require('./config');

class RouterError extends Error {
  constructor(message, { status = 0, code = 'router_error', detail = null } = {}) {
    super(message);
    this.name = 'RouterError';
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}

async function fetchJson(url, { method = 'GET', body = null, headers = {}, timeoutMs } = {}) {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs || config.timeoutMs);
  try {
    const res = await fetch(url, {
      method,
      headers: {
        accept: 'application/json',
        'user-agent': config.userAgent,
        'x-x402-source': config.source,
        'x-source': config.source,
        ...(config.testMode ? { 'x-test': '1' } : {}),
        ...(body ? { 'content-type': 'application/json' } : {}),
        ...headers,
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
      redirect: 'error',
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON error page */ }
    if (!res.ok) {
      throw new RouterError(
        (json && (json.message || json.error)) || `HTTP ${res.status}`,
        { status: res.status, code: (json && json.error) || 'http_error', detail: json || text.slice(0, 300) },
      );
    }
    return { json, status: res.status, latencyMs: Date.now() - started, url };
  } catch (error) {
    if (error instanceof RouterError) throw error;
    if (error && error.name === 'AbortError') {
      throw new RouterError(`Request timed out after ${timeoutMs || config.timeoutMs} ms`, { code: 'timeout' });
    }
    const cause = error && (error.cause && (error.cause.code || error.cause.message)) || error.message;
    throw new RouterError(`Cannot reach ${url}: ${cause}`, { code: 'network_error' });
  } finally {
    clearTimeout(timer);
  }
}

function withSource(url) {
  const u = new URL(url);
  if (!u.searchParams.get('source')) u.searchParams.set('source', config.source);
  return u.toString();
}

/** GET /api/services — the router's natural-language search (Korean or English). */
async function searchServices({ query, maxPriceUsd, limit, category } = {}) {
  const params = new URLSearchParams();
  if (query) params.set('q', String(query));
  if (Number.isFinite(maxPriceUsd)) params.set('maxPrice', String(maxPriceUsd));
  if (Number.isFinite(limit)) params.set('limit', String(limit));
  if (category) params.set('category', String(category));
  const url = withSource(`${config.routerUrl}/api/services?${params.toString()}`);
  const { json, latencyMs } = await fetchJson(url);
  return { ...json, routerLatencyMs: latencyMs };
}

/** GET /api/services/<id> — one catalog record with probe checks and history. */
async function getServiceById(id) {
  const url = withSource(`${config.routerUrl}/api/services/${encodeURIComponent(id)}`);
  const { json } = await fetchJson(url);
  return json.service;
}

function normalizeEndpoint(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (!/^https?:$/.test(u.protocol)) return null;
    const pathname = u.pathname.replace(/\/+$/, '');
    return `${u.origin}${pathname}${u.search}`;
  } catch {
    return null;
  }
}

/** Find a catalog record by service id (svc_…) or by its exact endpoint URL. */
async function findService(idOrEndpoint) {
  const raw = String(idOrEndpoint || '').trim();
  if (!raw) return { service: null, kind: 'empty' };
  if (/^svc_[A-Za-z0-9_]+$/.test(raw)) {
    try {
      return { service: await getServiceById(raw), kind: 'id' };
    } catch (error) {
      if (error.status === 404) return { service: null, kind: 'id' };
      throw error;
    }
  }
  const endpoint = normalizeEndpoint(raw);
  if (!endpoint) return { service: null, kind: 'invalid' };
  const bare = endpoint.replace(/\/+$/, '');
  // The catalog is small (tens of records); one page is enough to match exactly.
  const page = await searchServices({ query: '', limit: 100 });
  const items = page.items || [];
  const hit = items.find((item) => {
    const candidate = String(item.url || '').replace(/\/+$/, '');
    return candidate === bare || normalizeEndpoint(item.url) === endpoint;
  });
  return { service: hit || null, kind: hit ? 'url' : 'url-miss', endpoint };
}

/** POST /api/register — registers a new endpoint (or refreshes it) through the router's guarded prober. */
async function registerEndpoint(endpoint) {
  const { json } = await fetchJson(`${config.routerUrl}/api/register`, {
    method: 'POST',
    body: { url: endpoint },
  });
  return { service: (json.services || [])[0] || null, probe: (json.probe || [])[0] || null };
}

/** POST /api/services/<id>/check — re-probes an existing record now (router rate limit 15/min). */
async function recheckService(id) {
  const { json } = await fetchJson(`${config.routerUrl}/api/services/${encodeURIComponent(id)}/check`, {
    method: 'POST',
  });
  return json;
}

/** Free sample from the CellDC futures scanner (no payment, no key). */
async function scannerSample(type) {
  const kind = type === 'funding' ? 'funding' : 'squeeze';
  const url = `${config.scannerUrl}/v1/${kind}/sample`;
  const { json, latencyMs, status } = await fetchJson(url, {
    headers: { 'x-x402-source': config.source },
  });
  return { type: kind, status, latencyMs, sample: json };
}

module.exports = {
  RouterError,
  fetchJson,
  searchServices,
  getServiceById,
  findService,
  registerEndpoint,
  recheckService,
  scannerSample,
  normalizeEndpoint,
};
