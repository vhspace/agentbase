import { Logger } from "@aws-lambda-powertools/logger";
import { Metrics, MetricUnit } from "@aws-lambda-powertools/metrics";

export { MetricUnit };

export const logger = new Logger({
  serviceName: process.env.POWERTOOLS_SERVICE_NAME ?? "agentbase",
  logLevel: (process.env.LOG_LEVEL as "INFO" | "DEBUG" | "WARN" | "ERROR") ?? "INFO",
});

export const metrics = new Metrics({
  namespace: "AgentBase",
  serviceName: process.env.POWERTOOLS_SERVICE_NAME ?? "agentbase",
});

/**
 * Wrap a resolver so metrics added with metrics.addMetric() actually reach
 * CloudWatch. Powertools buffers metrics in memory and only writes the EMF
 * blob on publishStoredMetrics(); nothing was calling it, so the AgentBase
 * namespace stayed empty.
 */
export function withMetrics<TEvent, TResult>(
  handler: (event: TEvent) => Promise<TResult>,
): (event: TEvent) => Promise<TResult> {
  return async (event) => {
    metrics.captureColdStartMetric();
    try {
      return await handler(event);
    } finally {
      metrics.publishStoredMetrics();
    }
  };
}
