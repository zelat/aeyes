#!/usr/bin/env bash
# 调用 aeyes MCP 服务。用法：
#   MCP_URL=http://127.0.0.1:8790/mcp MCP_KEY=<key> mcp-call.sh tools/list
#   MCP_URL=... MCP_KEY=... mcp-call.sh tools/call '{"name":"list_assets","arguments":{}}'
set -euo pipefail

MCP_URL="${MCP_URL:-http://127.0.0.1:8790/mcp}"
MCP_KEY="${MCP_KEY:?请设置 MCP_KEY（.env 中 MCP_API_KEYS 第一段冒号前的内容）}"

method="${1:?用法: mcp-call.sh <method> [params-json]}"
params="${2:-{\}}"

body=$(printf '{"jsonrpc":"2.0","id":1,"method":"%s","params":%s}' "$method" "$params")

curl -sS -X POST "$MCP_URL" \
  -H "Authorization: Bearer $MCP_KEY" \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d "$body" | { command -v jq >/dev/null 2>&1 && jq . || cat; }
