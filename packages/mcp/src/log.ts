// Callers choose the method, tool, client name and session id that get logged,
// and a request can be megabytes. CloudWatch bills by the byte.
const MAX_FIELD = 500;

function short(value: unknown): unknown {
  if (value === null || (typeof value !== "string" && typeof value !== "object")) return value;
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.length > MAX_FIELD ? `${text.slice(0, MAX_FIELD)}...` : value;
}

export function log(
  level: "INFO" | "WARN" | "ERROR",
  message: string,
  data?: Record<string, unknown>,
): void {
  const entry = {
    level,
    message,
    service: "agentbase-mcp",
    timestamp: new Date().toISOString(),
    ...Object.fromEntries(Object.entries(data ?? {}).map(([k, v]) => [k, short(v)])),
  };
  if (level === "ERROR") {
    console.error(JSON.stringify(entry));
  } else {
    console.log(JSON.stringify(entry));
  }
}
