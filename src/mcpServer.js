'use strict';
/**
 * Minimal MCP (Model Context Protocol) JSON-RPC 2.0 server core.
 *
 * Transport-agnostic: index.js feeds it one decoded message at a time (stdio lines
 * or HTTP POST bodies) and writes back whatever this returns (or nothing for
 * notifications). Only the `tools` capability is implemented — that is all the
 * x402 Router MCP draft needs.
 */
const { TOOLS, callTool } = require('./tools');
const { config } = require('./config');

const SUPPORTED_PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];

const SERVER_INFO = { name: config.serverName, version: config.version };

const INSTRUCTIONS = [
  'x402 Router: a free catalog of x402-paid HTTP APIs that were actually probed (HTTP 402 + readable PAYMENT-REQUIRED terms).',
  'Use search_x402_services to find a paid API by need (Korean or English), verify_x402_service to check one seller endpoint, and get_service_details to read a catalog record.',
  'Payment is always buyer -> seller, direct. The router and this MCP server never hold funds, keys or balances, and no tool pays anything.',
].join(' ');

function rpcError(id, code, message, data) {
  return { jsonrpc: '2.0', id: id === undefined ? null : id, error: { code, message, ...(data ? { data } : {}) } };
}

function rpcResult(id, result) {
  return { jsonrpc: '2.0', id, result };
}

/**
 * Handle one JSON-RPC message.
 * @returns {Promise<object|null>} the response, or null when the message is a notification.
 */
async function handleMessage(message) {
  if (!message || typeof message !== 'object' || Array.isArray(message)) {
    return rpcError(null, -32600, 'Invalid Request');
  }
  const { method, id, params } = message;
  const isNotification = id === undefined || id === null;

  if (typeof method !== 'string') {
    return isNotification ? null : rpcError(id, -32600, 'Invalid Request: method must be a string');
  }

  // Notifications never get a response.
  if (method.startsWith('notifications/')) return null;

  switch (method) {
    case 'initialize': {
      const requested = params && typeof params.protocolVersion === 'string' ? params.protocolVersion : null;
      const protocolVersion = SUPPORTED_PROTOCOLS.includes(requested) ? requested : SUPPORTED_PROTOCOLS[0];
      return rpcResult(id, {
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: INSTRUCTIONS,
      });
    }
    case 'ping':
      return rpcResult(id, {});
    case 'tools/list':
      return rpcResult(id, { tools: TOOLS });
    case 'tools/call': {
      const name = params && params.name;
      if (typeof name !== 'string' || !name) {
        return rpcError(id, -32602, 'Invalid params: tools/call needs a tool name');
      }
      const args = params && params.arguments && typeof params.arguments === 'object' ? params.arguments : {};
      const result = await callTool(name, args);
      return rpcResult(id, result);
    }
    case 'resources/list':
      return rpcResult(id, { resources: [] });
    case 'prompts/list':
      return rpcResult(id, { prompts: [] });
    default:
      return isNotification ? null : rpcError(id, -32601, `Method not found: ${method}`);
  }
}

/** Handle a single message or a JSON-RPC batch; returns null, an object, or an array. */
async function handlePayload(payload) {
  if (Array.isArray(payload)) {
    if (!payload.length) return rpcError(null, -32600, 'Invalid Request: empty batch');
    const responses = (await Promise.all(payload.map((item) => handleMessage(item)))).filter(Boolean);
    return responses.length ? responses : null;
  }
  return handleMessage(payload);
}

module.exports = { handleMessage, handlePayload, SERVER_INFO, SUPPORTED_PROTOCOLS };
