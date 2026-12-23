#!/usr/bin/env node
'use strict';
/**
 * x402 Router MCP server — entry point.
 *
 * Default transport: stdio, one JSON-RPC message per line (Claude Desktop, Cursor, …).
 *   node index.js
 *
 * Optional draft HTTP transport (for quick local testing, not for production exposure):
 *   node index.js --http 8787        POST /mcp   (JSON-RPC)   GET /health
 *
 * Env:
 *   X402_ROUTER_URL   default https://hub.celldc.top/apps/x402-router
 *   X402_SCANNER_URL  default https://scanner.celldc.top
 *   X402_MCP_CLIENT   client label; every router call is tagged source=mcp-<label> (default stdio)
 *   X402_TIMEOUT_MS   default 20000
 *
 * The server holds no wallet, key or balance: it only reads public x402 terms and
 * asks the router to probe endpoints with no payment. Payment is buyer -> seller.
 */
const http = require('node:http');
const readline = require('node:readline');
const { handlePayload } = require('./src/mcpServer');
const { config } = require('./src/config');

function log(...args) {
  // stdout belongs to the JSON-RPC channel in stdio mode.
  console.error('[x402-mcp]', ...args);
}

function startStdio() {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  // stdin can close before an async handlePayload() (network tool call) finishes
  // — e.g. `echo '{...}' | npx x402-router-mcp`. Wait for every in-flight
  // request and its stdout write to finish before the process ends.
  let pending = 0;
  let stdinClosed = false;
  const exitWhenIdle = () => {
    if (stdinClosed && pending === 0) {
      // Let Node flush stdout and exit naturally instead of process.exit().
      process.exitCode = 0;
    }
  };
  rl.on('line', async (line) => {
    const text = line.trim();
    if (!text) return;
    let payload;
    try {
      payload = JSON.parse(text);
    } catch (error) {
      process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })}\n`);
      return;
    }
    pending += 1;
    try {
      const response = await handlePayload(payload);
      if (response !== null && response !== undefined) {
        process.stdout.write(`${JSON.stringify(response)}\n`);
      }
    } catch (error) {
      log('handler error:', error && error.stack ? error.stack : error);
      const id = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload.id ?? null : null;
      process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32603, message: 'Internal error' } })}\n`);
    } finally {
      pending -= 1;
      exitWhenIdle();
    }
  });
  rl.on('close', () => {
    stdinClosed = true;
    exitWhenIdle();
  });
  log(`stdio ready — router=${config.routerUrl} source=${config.source}`);
}

function startHttp(port) {
  const server = http.createServer(async (req, res) => {
    // A malformed Host header (e.g. "a b") makes new URL() throw; answer 400
    // instead of letting the rejection crash the draft HTTP server.
    let url;
    try {
      url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    } catch {
      res.writeHead(400, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ ok: false, error: 'bad_request' }));
    }
    if (req.method === 'GET' && url.pathname === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({
        ok: true,
        server: config.serverName,
        version: config.version,
        router: config.routerUrl,
        scanner: config.scannerUrl,
        source: config.source,
        note: 'draft HTTP transport: POST /mcp with a JSON-RPC message',
      }));
    }
    if (url.pathname !== '/mcp') {
      res.writeHead(404, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ ok: false, error: 'not_found', hint: 'POST /mcp · GET /health' }));
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { 'content-type': 'application/json', allow: 'POST' });
      return res.end(JSON.stringify({ ok: false, error: 'method_not_allowed', hint: 'POST /mcp (SSE stream is not implemented in this draft)' }));
    }
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 256 * 1024) {
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', async () => {
      let payload;
      try {
        payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        res.writeHead(400, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }));
      }
      try {
        const response = await handlePayload(payload);
        if (response === null || response === undefined) {
          res.writeHead(202, { 'content-type': 'application/json' });
          return res.end(JSON.stringify({ ok: true, accepted: true }));
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify(response));
      } catch (error) {
        log('handler error:', error && error.stack ? error.stack : error);
        res.writeHead(500, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32603, message: 'Internal error' } }));
      }
    });
  });
  server.listen(port, '127.0.0.1', () => {
    log(`http draft listening on http://127.0.0.1:${port}/mcp — router=${config.routerUrl} source=${config.source}`);
  });
  return server;
}

const args = process.argv.slice(2);
const httpFlag = args.findIndex((a) => a === '--http' || a.startsWith('--http='));
if (httpFlag !== -1) {
  const raw = args[httpFlag].includes('=') ? args[httpFlag].split('=')[1] : args[httpFlag + 1];
  const port = Number(raw || 8787);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    log('invalid --http port');
    process.exit(2);
  }
  startHttp(port);
} else {
  startStdio();
}
