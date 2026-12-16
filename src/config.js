'use strict';
/**
 * Configuration for the x402 Router MCP server.
 *
 * Nothing secret is needed: the router and the scanner are free read APIs and the
 * MCP server holds no wallet, key or balance.
 */

function env(name, fallback) {
  const value = process.env[name];
  return value === undefined || String(value).trim() === '' ? fallback : String(value).trim();
}

function trimSlash(url) {
  return String(url || '').replace(/\/+$/, '');
}

// The package version is read from package.json so the MCP handshake, the
// User-Agent and the published tarball can never drift apart.
const pkg = (() => {
  try {
    return require('../package.json');
  } catch (err) {
    return {};
  }
})();
const version = typeof pkg.version === 'string' && pkg.version ? pkg.version : '0.0.0';

/** `mcp-stdio`, `mcp-cursor`, `mcp-claude-desktop`, … — what the router counts in bySource. */
function clientSource() {
  const client = env('X402_MCP_CLIENT', 'stdio')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[-._]+|[-._]+$/g, '')
    .slice(0, 24) || 'stdio';
  return `mcp-${client}`;
}

const config = {
  routerUrl: trimSlash(env('X402_ROUTER_URL', 'https://hub.celldc.top/apps/x402-router')),
  scannerUrl: trimSlash(env('X402_SCANNER_URL', 'https://scanner.celldc.top')),
  source: clientSource(),
  // X402_MCP_TEST=1 marks every router call with X-Test: 1 so test runs land in
  // internalTestSearches instead of polluting the external traffic numbers.
  testMode: ['1', 'true', 'yes'].includes(env('X402_MCP_TEST', '0').toLowerCase()),
  timeoutMs: Number(env('X402_TIMEOUT_MS', '20000')) || 20000,
  maxResults: Number(env('X402_MAX_RESULTS', '10')) || 10,
  version,
  serverName: 'x402-router-mcp',
  userAgent: `x402-mcp-server/${version} (CellDC x402 Router; buyer pays seller directly)`,
};

module.exports = { config, clientSource, trimSlash };
