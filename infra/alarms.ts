import { api, authorizerFn } from "./api";
import { mcpFn, mcpCdn } from "./mcp";
import { oauthFn } from "./oauth";

// Prod only. Every alarm here sat at zero for the week before it was added
// (docs/ops/health-2026-11-25.md), so any firing is worth a look.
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
