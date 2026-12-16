#!/usr/bin/env node
'use strict';
/**
 * Live end-to-end test of the MCP server against the deployed x402 Router and scanner.
 *
 *   node tests/live.test.js
 *
 * Every router call is tagged source=mcp-live-test and X-Test: 1, so this run lands in
 * internalTestSearches and never pollutes the external traffic numbers. Private-IP
 * verify attempts are refused by the router before any outbound probe, and the
 * rate-limit case uses only those refused URLs, so no seller endpoint is touched by
 * the limit test and nothing is added to the catalog.
 *
 * Writes live_results_<date>.json next to this file.
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const assert = require('node:assert');

const NODE = process.execPath;
const SERVER = path.join(__dirname, '..', 'index.js');
const ROUTER = process.env.X402_ROUTER_URL || 'https://hub.celldc.top/apps/x402-router';
const SCANNER = process.env.X402_SCANNER_URL || 'https://scanner.celldc.top';

const evidence = [];
const results = [];

function textOf(response) {
  return ((response.result || {}).content || []).map((part) => part.text || '').join('\n');
}

function startServer() {
  const child = spawn(NODE, [SERVER], {
    env: {
      ...process.env,
      X402_ROUTER_URL: ROUTER,
      X402_SCANNER_URL: SCANNER,
      X402_MCP_CLIENT: 'live-test',
      X402_MCP_TEST: '1',
      X402_TIMEOUT_MS: '25000',
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const pending = new Map();
  let buffer = '';
  let nextId = 1;
  child.stdout.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    let index;
    while ((index = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (!line) continue;
      const message = JSON.parse(line);
      const waiter = pending.get(message.id);
      if (waiter) {
        pending.delete(message.id);
        waiter(message);
      }
    }
  });
  child.stderr.on('data', () => {});
  const request = (method, params) => new Promise((resolve, reject) => {
    const id = nextId++;
    const timer = setTimeout(() => reject(new Error(`timeout waiting for ${method}`)), 40000);
    pending.set(id, (message) => { clearTimeout(timer); resolve(message); });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
  const notify = (method, params) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  return { child, request, notify };
}

async function check(name, fn) {
  try {
    const detail = await fn();
    results.push({ name, ok: true, detail: detail ?? null });
    console.log(`PASS  ${name}`);
  } catch (error) {
    results.push({ name, ok: false, error: error.message });
    console.log(`FAIL  ${name}\n      ${error.message}`);
  }
}

const today = new Date().toISOString().slice(0, 10);

(async () => {
  const mcp = startServer();

  await check('initialize + tools/list over stdio (live)', async () => {
    const init = await mcp.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'live-test', version: '1.0.0' } });
    assert.equal(init.result.protocolVersion, '2025-06-18');
    mcp.notify('notifications/initialized', {});
    const list = await mcp.request('tools/list', {});
    return { tools: list.result.tools.map((t) => t.name) };
  });

  let oursId = null;
  await check('search_x402_services: Korean funding query ranks our scanner first', async () => {
    const response = await mcp.request('tools/call', { name: 'search_x402_services', arguments: { query: '펀딩비 과열된 코인', limit: 3 } });
    const text = textOf(response);
    assert.ok(!response.result.isError, text.slice(0, 300));
    const json = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
    assert.ok(json.items.length >= 1, 'no items');
    assert.ok(json.items[0].url.includes('scanner.celldc.top'), `top=${json.items[0].url}`);
    oursId = json.items[0].id;
    evidence.push({ test: 'search_korean_funding', total: json.total, intake: json.intake, top3: json.items.map((i) => ({ url: i.url, price: i.price_usd, score: i.verification.score })) });
    return { total: json.total, top: json.items[0].url, intake: json.intake };
  });

  await check('search_x402_services: max_price_usd caps every returned price', async () => {
    const response = await mcp.request('tools/call', { name: 'search_x402_services', arguments: { query: 'crypto price', max_price_usd: 0.002, limit: 10 } });
    const text = textOf(response);
    const json = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
    assert.ok(json.items.length >= 1, 'expected cheap crypto services');
    const over = json.items.filter((i) => i.price_usd !== null && i.price_usd > 0.002);
    assert.equal(over.length, 0, `over cap: ${over.map((i) => `${i.url}=${i.price_usd}`).join(', ')}`);
    evidence.push({ test: 'search_max_price', cap: 0.002, returned: json.items.map((i) => ({ url: i.url, price: i.price_usd })) });
    return { returned: json.items.length, prices: json.items.map((i) => i.price_usd) };
  });

  await check('verify_x402_service: our funding endpoint re-probes as verified 100', async () => {
    const response = await mcp.request('tools/call', { name: 'verify_x402_service', arguments: { endpoint: 'https://scanner.celldc.top/v1/funding' } });
    const text = textOf(response);
    assert.ok(!response.result.isError, text.slice(0, 400));
    assert.match(text, /re-probed now/);
    assert.match(text, /verified \(score 100\)/);
    assert.match(text, /metadata: complete/);
    evidence.push({ test: 'verify_own_funding', text: text.split('\n').slice(0, 4) });
    return text.split('\n').slice(0, 3);
  });

  await check('get_service_details: endpoint URL resolves to a record with history', async () => {
    const response = await mcp.request('tools/call', { name: 'get_service_details', arguments: { service_id_or_endpoint: 'https://scanner.celldc.top/v1/squeeze' } });
    const text = textOf(response);
    assert.ok(!response.result.isError, text.slice(0, 300));
    assert.match(text, /uptime: \d+\/\d+/);
    assert.match(text, /"history"/);
    return text.split('\n').slice(0, 3);
  });

  await check('get_service_details: service id from search resolves', async () => {
    assert.ok(oursId, 'no id from the search step');
    const response = await mcp.request('tools/call', { name: 'get_service_details', arguments: { service_id_or_endpoint: oursId } });
    assert.ok(!response.result.isError, textOf(response).slice(0, 300));
    return { id: oursId };
  });

  await check('preview_futures_signal: free funding sample from the scanner', async () => {
    const response = await mcp.request('tools/call', { name: 'preview_futures_signal', arguments: { type: 'funding' } });
    const text = textOf(response);
    assert.ok(!response.result.isError, text.slice(0, 300));
    assert.match(text, /free funding sample/);
    return { bytes: text.length };
  });

  // ---- SSRF defence through the router (the MCP server never probes by itself)
  const ssrfCases = [
    ['http://127.0.0.1:3048/health', 'loopback'],
    ['http://169.254.169.254/latest/meta-data', 'cloud metadata'],
    ['http://10.0.0.5/x', 'RFC1918'],
    ['http://192.168.0.10/x', 'RFC1918'],
  ];
  for (const [endpoint, label] of ssrfCases) {
    await check(`SSRF (live router): verify_x402_service refuses ${label} ${endpoint}`, async () => {
      const response = await mcp.request('tools/call', { name: 'verify_x402_service', arguments: { endpoint } });
      const text = textOf(response);
      assert.equal(response.result.isError, true, 'must be a tool error');
      assert.match(text, /private_ip|blocked_host|resolves to a non-public address/, text.slice(0, 300));
      evidence.push({ test: 'ssrf_refused', endpoint, label, code: (text.match(/private_ip|blocked_host/) || [])[0], text: text.split('\n')[0] });
      return { code: (text.match(/private_ip|blocked_host/) || [])[0], head: text.split('\n')[0] };
    });
  }

  await check('SSRF (live): non-http scheme is rejected inside the MCP server', async () => {
    const response = await mcp.request('tools/call', { name: 'verify_x402_service', arguments: { endpoint: 'file:///etc/passwd' } });
    assert.equal(response.result.isError, true);
    assert.match(textOf(response), /http\(s\) URL/);
    return { head: textOf(response).split('\n')[0] };
  });

  await check('rate limit (live router): register limit 6/min surfaces as rate_limited', async () => {
    const attempts = [];
    for (let i = 0; i < 9; i += 1) {
      const response = await mcp.request('tools/call', { name: 'verify_x402_service', arguments: { endpoint: `http://10.0.0.${i + 5}/x` } });
      const text = textOf(response);
      attempts.push({ i, isError: response.result.isError, limited: /rate_limited|HTTP 429/.test(text), code: (text.match(/rate_limited|private_ip/) || [])[0] || null });
    }
    const limited = attempts.filter((a) => a.limited);
    evidence.push({ test: 'rate_limit', attempts });
    assert.ok(limited.length >= 1, `no 429 observed: ${JSON.stringify(attempts)}`);
    return { attempts: attempts.length, rateLimited: limited.length, firstLimitedAt: limited[0].i };
  });

  // Snapshot of what the run left behind (internal counters only).
  await check('stats after the MCP run stay internal (externalSearches unchanged by this test)', async () => {
    const res = await fetch(`${ROUTER}/api/stats`, { headers: { 'user-agent': 'pickle-oi/1.0 (mcp live test)', 'x-test': '1' } });
    const stats = await res.json();
    evidence.push({ test: 'stats_after', externalSearches: stats.externalSearches, internalTestSearches: stats.internalTestSearches, bySource: stats.bySource, bySourceExternal: stats.bySourceExternal });
    assert.ok(stats.bySource['mcp-live-test'] >= 1, 'mcp-live-test should appear in bySource');
    assert.ok(!stats.bySourceExternal['mcp-live-test'], 'internal test traffic must not appear in bySourceExternal');
    return { externalSearches: stats.externalSearches, internalTestSearches: stats.internalTestSearches, bySource: stats.bySource, bySourceExternal: stats.bySourceExternal };
  });

  mcp.child.kill('SIGTERM');

  const failed = results.filter((r) => !r.ok);
  const outPath = path.join(__dirname, `live_results_${today}.json`);
  fs.writeFileSync(outPath, JSON.stringify({ ran_at: new Date().toISOString(), router: ROUTER, scanner: SCANNER, results, evidence }, null, 2));
  console.log(`\n${results.length - failed.length}/${results.length} live checks passed`);
  console.log(`evidence: ${outPath}`);
  if (failed.length) {
    for (const r of failed) console.log(` - ${r.name}: ${r.error}`);
    process.exit(1);
  }
  process.exit(0);
})().catch((error) => {
  console.error('LIVE TEST CRASH', error);
  process.exit(1);
});
