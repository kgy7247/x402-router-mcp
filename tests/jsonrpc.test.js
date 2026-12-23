#!/usr/bin/env node
'use strict';
/**
 * Offline MCP JSON-RPC test.
 *
 * Runs the real MCP server over stdio against a local mock of the x402 Router and
 * the scanner, so every tool round-trip, the SSRF refusals and the rate limit are
 * asserted without touching production or paying anything.
 *
 *   node tests/jsonrpc.test.js        (or: npm test)
 */
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');
const assert = require('node:assert');

const NODE = process.execPath;
const SERVER = path.join(__dirname, '..', 'index.js');
const MOCK_PORT = 3971;
const MOCK = `http://127.0.0.1:${MOCK_PORT}`;

const PAY_TO = '0x000000000000000000000000000000000000dEaD';
const USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';

const service = (overrides = {}) => ({
  id: 'svc_abc1234567',
  name: 'Mock funding scan',
  serviceName: 'Mock Scanner',
  description: 'Live funding rate and next funding countdown per symbol for funding-arb checks.',
  when_to_call: 'Call before a funding-arb trade when you need the current funding rate per symbol.',
  url: 'https://seller.example/v1/funding',
  origin: 'https://seller.example',
  category: 'crypto',
  tags: ['funding', 'apr'],
  seller: 'seller.example',
  priceUsd: 0.003,
  payment: { network: 'eip155:8453', asset: USDC, payTo: PAY_TO, amount: '3000', amountUsd: 0.003, scheme: 'exact' },
  latencyMs: 120,
  successRate: 1,
  verification: { status: 'verified', score: 100, checkedAt: new Date().toISOString(), latencyMs: 120, httpStatus: 402, checks: [{ name: 'http_402', pass: true, note: null }] },
  uptime: { checks: 3, ok: 3, ratio: 1 },
  history: [{ at: new Date().toISOString(), status: 'verified', http: 402, ms: 120, score: 100 }],
  match: { relevance: 9, matchedTokens: ['funding'], fields: ['name'], reason: 'Matched funding in name — verified · score 100 · 120 ms' },
  howToCall: { method: 'GET', url: 'https://seller.example/v1/funding', unpaid: 'GET ...', pay: 'Pay $0.003 USDC on eip155:8453 to 0x0000…dEaD' },
  ...overrides,
});

const captured = [];
let registerCount = 0;

const mock = http.createServer((req, res) => {
  const url = new URL(req.url, MOCK);
  captured.push({ method: req.method, path: url.pathname, search: url.search, headers: req.headers });
  const send = (status, body) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };

  if (req.method === 'GET' && url.pathname === '/api/services') {
    const maxPrice = url.searchParams.get('maxPrice');
    const category = url.searchParams.get('category');
    const q = (url.searchParams.get('q') || '').toLowerCase();
    const words = q.split(/\s+/).filter(Boolean);
    const items = [service(), service({ id: 'svc_def7654321', name: 'Mock weather', url: 'https://weather.example/v1/forecast', category: 'weather', priceUsd: 0.01, when_to_call: null })];
    let filtered = items;
    if (words.length) {
      filtered = filtered.filter((s) => words.some((w) => `${s.name} ${s.description} ${s.category} ${(s.tags || []).join(' ')}`.toLowerCase().includes(w)));
    }
    if (category) filtered = filtered.filter((s) => s.category === category);
    if (maxPrice !== null) filtered = filtered.filter((s) => s.priceUsd !== null && s.priceUsd <= Number(maxPrice));
    const reply = () => send(200, {
      ok: true,
      total: filtered.length,
      q: url.searchParams.get('q') || null,
      tokens: [],
      filters: {},
      intake: { source: url.searchParams.get('source'), channel: url.searchParams.get('source'), internal: req.headers['x-test'] === '1' },
      items: filtered,
    });
    // "slowpipe" keeps the request in flight long enough for a piped stdin to close first.
    if (q.includes('slowpipe')) return setTimeout(reply, 300);
    return reply();
  }

  if (req.method === 'GET' && url.pathname === '/api/services/svc_abc1234567') {
    return send(200, { ok: true, service: service() });
  }

  if (req.method === 'POST' && url.pathname === '/api/services/svc_abc1234567/check') {
    return send(200, {
      ok: true,
      probe: { status: 'verified', score: 100, httpStatus: 402, latencyMs: 131, checks: [{ name: 'http_402', pass: true, note: null }] },
      service: service({ latencyMs: 131 }),
    });
  }

  if (req.method === 'POST' && url.pathname === '/api/register') {
    registerCount += 1;
    if (registerCount > 6) {
      return send(429, { ok: false, error: 'rate_limited', scope: 'register', retryAfterSec: 42 });
    }
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    return req.on('end', () => {
      let parsed = {};
      try { parsed = JSON.parse(body || '{}'); } catch { /* ignore */ }
      const target = String(parsed.url || '');
      if (/^https?:\/\/(127\.|10\.|169\.254\.|192\.168\.|\[::1\])/.test(target)) {
        return send(400, { ok: false, error: 'private_ip', message: `${target} resolves to a non-public address; refused.` });
      }
      if (target.startsWith('file://') || target.startsWith('gopher://')) {
        return send(400, { ok: false, error: 'scheme_not_allowed' });
      }
      return send(200, {
        ok: true,
        count: 1,
        probe: [{ status: 'verified', score: 90, httpStatus: 402, latencyMs: 900 }],
        services: [service({ id: 'svc_new1234567', url: target, when_to_call: null, tags: [], priceUsd: null })],
      });
    });
  }

  if (req.method === 'GET' && (url.pathname === '/v1/squeeze/sample' || url.pathname === '/v1/funding/sample')) {
    return send(200, { sample: true, type: url.pathname.split('/')[2], symbols: 30, at: new Date().toISOString() });
  }

  return send(404, { ok: false, error: 'mock_not_found', path: url.pathname });
});

// ---------------------------------------------------------------- stdio MCP client
function startServer(extraEnv = {}) {
  const child = spawn(NODE, [SERVER], {
    env: {
      ...process.env,
      X402_ROUTER_URL: MOCK,
      X402_SCANNER_URL: MOCK,
      X402_MCP_CLIENT: 'test',
      X402_MCP_TEST: '1',
      X402_TIMEOUT_MS: '8000',
      ...extraEnv,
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
        waiter.resolve(message);
      }
    }
  });
  child.stderr.on('data', () => { /* server logs stay out of the test output */ });
  const request = (method, params) => new Promise((resolve, reject) => {
    const id = nextId++;
    const timer = setTimeout(() => reject(new Error(`timeout waiting for ${method}`)), 15000);
    pending.set(id, { resolve: (msg) => { clearTimeout(timer); resolve(msg); }, reject });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
  const notify = (method, params) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  return { child, request, notify };
}

const results = [];
async function check(name, fn) {
  try {
    await fn();
    results.push([true, name]);
    console.log(`PASS  ${name}`);
  } catch (error) {
    results.push([false, name, error]);
    console.log(`FAIL  ${name}\n      ${error.message}`);
  }
}

function textOf(response) {
  return ((response.result || {}).content || []).map((part) => part.text || '').join('\n');
}

(async () => {
  await new Promise((resolve) => mock.listen(MOCK_PORT, '127.0.0.1', resolve));
  const mcp = startServer();

  let initialized;
  await check('initialize returns protocolVersion and tools capability', async () => {
    initialized = await mcp.request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'test-client', version: '1.0.0' },
    });
    assert.equal(initialized.result.protocolVersion, '2025-06-18');
    assert.ok(initialized.result.capabilities.tools);
    assert.equal(initialized.result.serverInfo.name, 'x402-router-mcp');
    assert.match(initialized.result.instructions, /buyer -> seller/);
    mcp.notify('notifications/initialized', {});
  });

  let tools;
  await check('tools/list exposes the 4 agreed tools with their schemas', async () => {
    const response = await mcp.request('tools/list', {});
    tools = response.result.tools;
    const names = tools.map((t) => t.name).sort();
    assert.deepEqual(names, ['get_service_details', 'preview_futures_signal', 'search_x402_services', 'verify_x402_service']);
    const search = tools.find((t) => t.name === 'search_x402_services');
    assert.deepEqual(Object.keys(search.inputSchema.properties).sort(), ['limit', 'max_price_usd', 'query']);
    assert.deepEqual(search.inputSchema.required, ['query']);
    const verify = tools.find((t) => t.name === 'verify_x402_service');
    assert.deepEqual(verify.inputSchema.required, ['endpoint']);
    const details = tools.find((t) => t.name === 'get_service_details');
    assert.deepEqual(details.inputSchema.required, ['service_id_or_endpoint']);
    const preview = tools.find((t) => t.name === 'preview_futures_signal');
    assert.deepEqual(preview.inputSchema.properties.type.enum, ['squeeze', 'funding']);
  });

  await check('tools/list declares a title and accurate annotations on all 4 tools', async () => {
    const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };
    const expected = {
      search_x402_services: { title: 'Search x402 services', ...readOnly },
      get_service_details: { title: 'Get x402 service details', ...readOnly },
      preview_futures_signal: { title: 'Preview futures signal sample', ...readOnly },
      // verify POSTs /api/register or /api/services/<id>/check: additive, not read-only, new probe per call.
      verify_x402_service: { title: 'Verify x402 seller endpoint', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    };
    assert.equal(tools.length, 4);
    for (const tool of tools) {
      assert.deepEqual(tool.annotations, expected[tool.name], `${tool.name} annotations`);
      assert.equal(tool.title, expected[tool.name].title, `${tool.name} top-level title`);
      assert.equal(typeof tool.annotations.title, 'string');
      assert.ok(tool.annotations.title.length > 0);
    }
    const verify = tools.find((t) => t.name === 'verify_x402_service');
    assert.equal(verify.annotations.readOnlyHint, false, 'verify writes to the router catalog');
  });

  await check('tools/call search_x402_services returns items, price and source=mcp-test', async () => {
    const response = await mcp.request('tools/call', { name: 'search_x402_services', arguments: { query: 'funding', limit: 2 } });
    assert.ok(!response.result.isError, textOf(response));
    const text = textOf(response);
    assert.match(text, /Mock funding scan/);
    assert.match(text, /\$0\.003/, 'summary line must show the price, not "price n/a"');
    assert.ok(!text.includes('price n/a'), 'price must be resolved from price_usd');
    assert.match(text, /buyer -> seller/);
    const call = captured.find((c) => c.path === '/api/services' && c.search.includes('q=funding'));
    assert.ok(call, 'router search was called');
    assert.ok(call.search.includes('source=mcp-test'), `source=mcp-test missing in ${call.search}`);
    assert.equal(call.headers['x-x402-source'], 'mcp-test');
    assert.equal(call.headers['x-source'], 'mcp-test', 'X-Source alias is sent too');
    assert.equal(call.headers['x-test'], '1', 'test mode marks calls as internal');
  });

  await check('search_x402_services honours max_price_usd', async () => {
    const response = await mcp.request('tools/call', { name: 'search_x402_services', arguments: { query: 'mock', max_price_usd: 0.005 } });
    const text = textOf(response);
    assert.ok(!text.includes('Mock weather'), 'a $0.01 service must be filtered out');
    assert.match(text, /Mock funding scan/);
  });

  await check('search_x402_services falls back to the named category for generic-only queries', async () => {
    const response = await mcp.request('tools/call', { name: 'search_x402_services', arguments: { query: 'token price', limit: 5 } });
    const text = textOf(response);
    assert.ok(!response.result.isError, text.slice(0, 300));
    assert.match(text, /No service matched "token price" word for word/);
    assert.match(text, /Mock funding scan/);
    const call = captured.filter((c) => c.path === '/api/services' && c.search.includes('category=crypto')).pop();
    assert.ok(call, 'fallback must query category=crypto');
    assert.ok(call.search.includes('source=mcp-test'));
  });

  await check('search_x402_services rejects a missing query', async () => {
    const response = await mcp.request('tools/call', { name: 'search_x402_services', arguments: {} });
    assert.equal(response.result.isError, true);
    assert.match(textOf(response), /query/);
  });

  await check('verify_x402_service re-probes a catalog endpoint (score + missing metadata)', async () => {
    const response = await mcp.request('tools/call', { name: 'verify_x402_service', arguments: { endpoint: 'https://seller.example/v1/funding' } });
    const text = textOf(response);
    assert.ok(!response.result.isError, text);
    assert.match(text, /re-probed now/);
    assert.match(text, /score 100/);
    assert.match(text, /metadata: complete/);
    assert.ok(captured.some((c) => c.method === 'POST' && c.path === '/api/services/svc_abc1234567/check'));
  });

  await check('verify_x402_service registers an unknown endpoint and lists missing metadata', async () => {
    const response = await mcp.request('tools/call', { name: 'verify_x402_service', arguments: { endpoint: 'https://new-seller.example/v1/thing' } });
    const text = textOf(response);
    assert.ok(!response.result.isError, text);
    assert.match(text, /newly registered/);
    assert.match(text, /missing when_to_call, tags, price_usd/);
  });

  await check('SSRF: verify_x402_service refuses http://127.0.0.1 with the router private_ip error', async () => {
    const response = await mcp.request('tools/call', { name: 'verify_x402_service', arguments: { endpoint: 'http://127.0.0.1:3048/health' } });
    assert.equal(response.result.isError, true);
    assert.match(textOf(response), /private_ip/);
  });

  await check('SSRF: verify_x402_service refuses the metadata IP 169.254.169.254', async () => {
    const response = await mcp.request('tools/call', { name: 'verify_x402_service', arguments: { endpoint: 'http://169.254.169.254/latest/meta-data' } });
    assert.equal(response.result.isError, true);
    assert.match(textOf(response), /private_ip/);
  });

  await check('SSRF: verify_x402_service refuses 10.0.0.5 and 192.168.0.10', async () => {
    for (const endpoint of ['http://10.0.0.5/x', 'http://192.168.0.10/x']) {
      const response = await mcp.request('tools/call', { name: 'verify_x402_service', arguments: { endpoint } });
      assert.equal(response.result.isError, true, endpoint);
      assert.match(textOf(response), /private_ip/, endpoint);
    }
  });

  await check('SSRF: non-http schemes never reach the router', async () => {
    const before = captured.length;
    const response = await mcp.request('tools/call', { name: 'verify_x402_service', arguments: { endpoint: 'file:///etc/passwd' } });
    assert.equal(response.result.isError, true);
    assert.match(textOf(response), /http\(s\) URL/);
    assert.equal(captured.length, before, 'no request may be sent for a non-http scheme');
  });

  await check('rate limit: router 429 surfaces as a tool error (rate_limited)', async () => {
    const before = registerCount;
    let sawRateLimit = null;
    for (let i = 0; i < 8; i += 1) {
      const response = await mcp.request('tools/call', { name: 'verify_x402_service', arguments: { endpoint: `https://rate-limit-${i}.example/v1/x` } });
      if (response.result.isError && /rate_limited|HTTP 429/.test(textOf(response))) sawRateLimit = response;
    }
    assert.ok(registerCount > before, 'register attempts reached the mock');
    assert.ok(sawRateLimit, 'a 429 from the router must surface as a tool error');
    assert.match(textOf(sawRateLimit), /429|rate_limited/);
  });

  await check('get_service_details resolves a service id', async () => {
    const response = await mcp.request('tools/call', { name: 'get_service_details', arguments: { service_id_or_endpoint: 'svc_abc1234567' } });
    const text = textOf(response);
    assert.ok(!response.result.isError, text);
    assert.match(text, /Mock funding scan/);
    assert.match(text, /uptime: 3\/3/);
    assert.match(text, /"history"/);
  });

  await check('get_service_details resolves an endpoint URL through the catalog', async () => {
    const response = await mcp.request('tools/call', { name: 'get_service_details', arguments: { service_id_or_endpoint: 'https://seller.example/v1/funding' } });
    assert.ok(!response.result.isError, textOf(response));
    assert.match(textOf(response), /Mock funding scan/);
  });

  await check('get_service_details on an unknown endpoint explains the next step', async () => {
    const response = await mcp.request('tools/call', { name: 'get_service_details', arguments: { service_id_or_endpoint: 'https://unknown.example/v1/x' } });
    assert.equal(response.result.isError, true);
    assert.match(textOf(response), /verify_x402_service/);
  });

  await check('preview_futures_signal returns the free sample for squeeze and funding', async () => {
    for (const type of ['squeeze', 'funding']) {
      const response = await mcp.request('tools/call', { name: 'preview_futures_signal', arguments: { type } });
      const text = textOf(response);
      assert.ok(!response.result.isError, text);
      assert.match(text, new RegExp(`free ${type} sample`));
      assert.match(text, /"symbols": 30/);
    }
  });

  await check('unknown tool -> tool error, not a transport crash', async () => {
    const response = await mcp.request('tools/call', { name: 'nope', arguments: {} });
    assert.equal(response.result.isError, true);
    assert.match(textOf(response), /Unknown tool/);
    // the process still answers
    const ping = await mcp.request('ping', {});
    assert.deepEqual(ping.result, {});
  });

  await check('prototype-key tool names -> Unknown tool, never a built-in function', async () => {
    for (const name of ['constructor', 'toString', 'valueOf', 'hasOwnProperty', '__proto__']) {
      const response = await mcp.request('tools/call', { name, arguments: { query: 'x' } });
      assert.ok(response.result, `${name}: result missing`);
      assert.ok(Array.isArray(response.result.content), `${name}: result must be MCP content, got ${JSON.stringify(response.result).slice(0, 120)}`);
      assert.equal(response.result.isError, true, name);
      assert.match(textOf(response), /Unknown tool/, name);
    }
    const ping = await mcp.request('ping', {});
    assert.deepEqual(ping.result, {});
  });

  await check('draft HTTP transport: malformed Host header -> 400 bad_request, server stays alive', async () => {
    const HTTP_PORT = 3972;
    const child = spawn(NODE, [SERVER, '--http', String(HTTP_PORT)], {
      env: {
        ...process.env,
        X402_ROUTER_URL: MOCK,
        X402_SCANNER_URL: MOCK,
        X402_MCP_CLIENT: 'test',
        X402_MCP_TEST: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    try {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('http transport did not start')), 5000);
        child.stderr.on('data', (chunk) => {
          if (chunk.toString('utf8').includes('listening')) {
            clearTimeout(timer);
            resolve();
          }
        });
      });
      const rawRequest = (text) => new Promise((resolve, reject) => {
        const socket = net.connect(HTTP_PORT, '127.0.0.1', () => socket.write(text));
        let out = '';
        socket.setTimeout(5000, () => {
          socket.destroy();
          reject(new Error('raw request timed out'));
        });
        socket.on('data', (chunk) => { out += chunk.toString('utf8'); });
        socket.on('end', () => resolve(out));
        socket.on('close', () => resolve(out));
        socket.on('error', reject);
      });
      const bad = await rawRequest('GET /health HTTP/1.1\r\nHost: a b\r\nConnection: close\r\n\r\n');
      assert.match(bad, /^HTTP\/1\.1 400/, `got: ${bad.slice(0, 120)}`);
      assert.match(bad, /bad_request/);
      const good = await rawRequest('GET /health HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n');
      assert.match(good, /^HTTP\/1\.1 200/);
      assert.match(good, /"ok":true/);
    } finally {
      child.kill('SIGTERM');
    }
  });

  await check('unknown JSON-RPC method -> -32601', async () => {
    const response = await mcp.request('does/not/exist', {});
    assert.equal(response.error.code, -32601);
  });

  await check('malformed JSON line -> -32700 and the server keeps running', async () => {
    const got = new Promise((resolve) => {
      const onData = (chunk) => {
        const text = chunk.toString('utf8');
        if (text.includes('-32700')) {
          mcp.child.stdout.off('data', onData);
          resolve(text);
        }
      };
      mcp.child.stdout.on('data', onData);
    });
    mcp.child.stdin.write('{not json\n');
    assert.match(await got, /-32700/);
    const ping = await mcp.request('ping', {});
    assert.deepEqual(ping.result, {});
  });

  await check('piped stdin: slow tool response is not lost when stdin closes first', async () => {
    const input = [
      JSON.stringify({ jsonrpc: '2.0', id: 101, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'pipe-test', version: '1.0.0' } } }),
      JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }),
      JSON.stringify({ jsonrpc: '2.0', id: 102, method: 'tools/call', params: { name: 'search_x402_services', arguments: { query: 'funding slowpipe', limit: 1 } } }),
    ].join('\n') + '\n';
    const child = spawn(NODE, [SERVER], {
      env: {
        ...process.env,
        X402_ROUTER_URL: MOCK,
        X402_SCANNER_URL: MOCK,
        X402_MCP_CLIENT: 'test',
        X402_MCP_TEST: '1',
        X402_TIMEOUT_MS: '8000',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (chunk) => { out += chunk.toString('utf8'); });
    child.stderr.on('data', () => { /* server logs stay out of the test output */ });
    const exited = new Promise((resolve) => child.on('close', (code) => resolve(code)));
    child.stdin.end(input);
    const code = await Promise.race([
      exited,
      new Promise((_, reject) => setTimeout(() => { child.kill('SIGKILL'); reject(new Error('piped server did not exit within 10s')); }, 10000)),
    ]);
    assert.equal(code, 0, `exit code ${code}`);
    const messages = out.split('\n').map((line) => line.trim()).filter(Boolean).map((line) => JSON.parse(line));
    const ids = messages.map((message) => message.id);
    assert.ok(ids.includes(101), `initialize response missing; got ids ${JSON.stringify(ids)}`);
    assert.ok(ids.includes(102), `slow tools/call response lost after stdin close; got ids ${JSON.stringify(ids)}`);
    const toolResponse = messages.find((message) => message.id === 102);
    assert.ok(!toolResponse.result.isError, textOf(toolResponse));
    assert.match(textOf(toolResponse), /Mock funding scan/);
  });

  mcp.child.kill('SIGTERM');
  mock.close();

  const failed = results.filter(([ok]) => !ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length) {
    for (const [, name, error] of failed) console.log(` - ${name}: ${error && error.message}`);
    process.exit(1);
  }
  process.exit(0);
})().catch((error) => {
  console.error('TEST CRASH', error);
  process.exit(1);
});
