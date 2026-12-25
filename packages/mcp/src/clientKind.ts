/**
 * Rough classification of who is calling, so logs can answer "are agents
 * using this?" without hand-written user-agent filters. Heuristic by design:
 * "other" is where unfamiliar agents (and unlabelled bots) land, so it is the
 * bucket to read when looking for new users.
 */
export type ClientKind = "agent" | "crawler" | "library" | "other";

// Agent runtimes and MCP hosts that act on behalf of a person or task.
const AGENT =
  /agentbase-claude-plugin|claude-user|claude-code|anthropic\/|codex|cursor|windsurf|cline|roo-?code|goose|continue|copilot|gemini|chatgpt|openai-mcp|zed|coda-agent-runtime|mcp-remote|langchain|crewai|autogen|openai-agents|mistral/i;

// Directory crawlers, uptime monitors, scanners and research probes.
const CRAWLER =
  /bot\b|bot\/|crawl|spider|probe|prober|monitor|liveness|health|check|collector|scanner|scoring|census|index|catalog|registry|research|measurement|survey|watch|observer|bench|rank|scout|glama|smithery|pulsemcp|mcpbeat|sentinel|fixter|talaria|histor|hostedmcp|cloudfront|facebookexternalhit|mozilla\/5\.0|audit|verif|director|inventory|archive|mcp-?status|toolpulse|redsift|hardenize|security\.txt|radar|conformance|reliability/i;

// Self-declared probes win over agent names they mention ("mcp4copilot-probe").
const PROBE = /probe|crawl|spider|\bbot\b|bot\/|[(;] ?\+https?:/i;

// Generic HTTP stacks: could be an agent or a script, the name says nothing.
const LIBRARY =
  /^(node|undici|bun|deno|curl|wget|python-httpx|python-requests|python\/|aiohttp|go-http-client|okhttp|axios|java|ruby|php|ai-sdk)/i;

export function classifyClient(userAgent?: string, clientName?: string): ClientKind {
  const ua = userAgent ?? "";
  const name = clientName ?? "";
  if (PROBE.test(ua)) return "crawler";
  if (AGENT.test(ua) || AGENT.test(name)) return "agent";
  if (CRAWLER.test(ua) || CRAWLER.test(name)) return "crawler";
  if (!ua || LIBRARY.test(ua)) return "library";
  return "other";
}
