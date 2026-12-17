import { api, authorizerFn } from "./api";
import { mcpFn, mcpCdn } from "./mcp";
import { oauthFn } from "./oauth";

// Prod only. Every error alarm here sat at zero for the week before it was
// added (docs/ops/health-2026-11-25.md), so any firing is worth a look.
// Resolver functions are left out on purpose: they throw AppError for user
// mistakes (rate limits, validation), which Lambda counts as errors.
const ALARM_EMAIL = "mspiegelmock@gmail.com";

export const alarmTopic = new aws.sns.Topic("Alarms", {});

new aws.sns.TopicSubscription("AlarmsEmail", {
  topic: alarmTopic.arn,
  protocol: "email",
  endpoint: ALARM_EMAIL,
});

const common = {
  alarmActions: [alarmTopic.arn],
  okActions: [alarmTopic.arn],
  treatMissingData: "notBreaching",
  evaluationPeriods: 1,
};

for (const [name, fn] of [
  ["McpServer", mcpFn],
  ["OAuthServer", oauthFn],
  ["Authorizer", authorizerFn],
] as const) {
  new aws.cloudwatch.MetricAlarm(`${name}Errors`, {
    ...common,
    alarmDescription: `${name} Lambda threw or timed out`,
    namespace: "AWS/Lambda",
    metricName: "Errors",
    dimensions: { FunctionName: fn.name },
    statistic: "Sum",
    period: 300,
    comparisonOperator: "GreaterThanOrEqualToThreshold",
    threshold: 1,
  });
}

new aws.cloudwatch.MetricAlarm("AppSync5xx", {
  ...common,
  alarmDescription: "AppSync returned 5xx",
  namespace: "AWS/AppSync",
  metricName: "5XXError",
  dimensions: { GraphQLAPIId: api.nodes.api.id },
  statistic: "Sum",
  period: 300,
  comparisonOperator: "GreaterThanOrEqualToThreshold",
  threshold: 1,
});

// The error alarms stay quiet when requests stop reaching the server at all
// (DNS, certificate, CloudFront or function URL broken). Directory crawlers
// keep the MCP server busy around the clock: over Nov 27 to Dec 11 the
// quietest hour had 105 invocations, median 153. Under 10 in an hour means
// the path is down. No datapoint at all is the same signal, so it breaches.
new aws.cloudwatch.MetricAlarm("McpServerNoTraffic", {
  ...common,
  alarmDescription: "MCP server got fewer than 10 requests in an hour",
  namespace: "AWS/Lambda",
  metricName: "Invocations",
  dimensions: { FunctionName: mcpFn.name },
  statistic: "Sum",
  period: 3600,
  comparisonOperator: "LessThanThreshold",
  threshold: 10,
  treatMissingData: "breaching",
});

// Lambda concurrency is capped by an account quota that every function here
// shares, and a throttled request is refused before any code runs, so the
// error alarms never see it. No dimensions: the metric then covers all
// functions in the region. Zero for four weeks before a directory scorer's
// burst got 4 requests refused on 2026-12-15.
new aws.cloudwatch.MetricAlarm("LambdaThrottles", {
  ...common,
  alarmDescription: "Lambda refused requests at the account concurrency limit",
  namespace: "AWS/Lambda",
  metricName: "Throttles",
  statistic: "Sum",
  period: 300,
  comparisonOperator: "GreaterThanOrEqualToThreshold",
  threshold: 1,
});

// CloudFront metrics live in us-east-1 with Region=Global. Rate over 15
// minutes so one bad request among a handful doesn't page.
new aws.cloudwatch.MetricAlarm("McpCdn5xx", {
  ...common,
  alarmDescription: "mcp.agentbase.tools 5xx rate above 10% for 15 minutes",
  namespace: "AWS/CloudFront",
  metricName: "5xxErrorRate",
  dimensions: { DistributionId: mcpCdn.id, Region: "Global" },
  statistic: "Average",
  period: 900,
  comparisonOperator: "GreaterThanThreshold",
  threshold: 10,
});
