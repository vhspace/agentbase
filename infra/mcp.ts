import { api } from "./api";
import { oauthFn, OAUTH_PATHS } from "./oauth";
import { edgeHeaderAssociation, viewerIpAssociation } from "./edge";
import { internalForwardKey } from "./secrets";

export const mcpFn = new sst.aws.Function("McpServer", {
  handler: "packages/mcp/src/handler.handler",
  url: true,
  timeout: "30 seconds",
  memory: "256 MB",
  nodejs: {
    install: [
      "@modelcontextprotocol/server",
      "jose",
      "zod",
    ],
  },
  logging: {
    retention: "3 months",
  },
  environment: {
    GRAPHQL_ENDPOINT: api.url,
    INTERNAL_FORWARD_KEY: internalForwardKey.value,
    ...($app.stage === "prd" ? { MCP_URL: "https://mcp.agentbase.tools/mcp" } : {}),
  },
});

// CloudFront distribution in front of the MCP Lambda URL for custom domain support
// mcp.agentbase.tools → Lambda Function URL
const ACM_CERT_ARN = "arn:aws:acm:us-east-1:070638634478:certificate/77e38f2d-8d3b-42e2-a4bc-91b1efd34aeb";
const MCP_DOMAIN = "mcp.agentbase.tools";
// Discovery documents under /.well-known/ that the MCP Lambda serves (serverCard.ts).
const MCP_WELL_KNOWN_PATHS = ["/.well-known/ai-catalog.json", "/.well-known/mcp/*"];

const mcpOriginHostname = mcpFn.url.apply((url: string) => new URL(url).hostname);
const oauthOriginHostname = oauthFn.url.apply((url: string) => new URL(url).hostname);

// AWS managed policies
const cachingDisabledPolicyId = "4135ea2d-6df8-44a3-9df3-4b5a84be39ad";
const allViewerExceptHostPolicyId = "b689b0a8-53d0-40ab-baf2-68738e2966ac";

export const mcpCdn: aws.cloudfront.Distribution = new aws.cloudfront.Distribution("McpCdn", {
  enabled: true,
  comment: `AgentBase MCP CDN (${$app.stage})`,
  aliases: $app.stage === "prd" ? [MCP_DOMAIN] : undefined,
  defaultCacheBehavior: {
    allowedMethods: ["DELETE", "GET", "HEAD", "OPTIONS", "PATCH", "POST", "PUT"],
    cachedMethods: ["GET", "HEAD"],
    targetOriginId: "mcp-lambda",
    viewerProtocolPolicy: "redirect-to-https",
    cachePolicyId: cachingDisabledPolicyId,
    originRequestPolicyId: allViewerExceptHostPolicyId,
    compress: true,
    lambdaFunctionAssociations: [edgeHeaderAssociation],
    functionAssociations: [viewerIpAssociation],
  },
  // The Server Card and AI Catalog come from the MCP Lambda. These have to
  // come before OAuth's /.well-known/* because CloudFront takes the first match.
  // OAuth discovery and endpoints live on the same domain but a separate Lambda.
  orderedCacheBehaviors: [
    ...MCP_WELL_KNOWN_PATHS.map((pathPattern) => ({
      pathPattern,
      allowedMethods: ["GET", "HEAD", "OPTIONS"],
      cachedMethods: ["GET", "HEAD"],
      targetOriginId: "mcp-lambda",
      viewerProtocolPolicy: "redirect-to-https",
      cachePolicyId: cachingDisabledPolicyId,
      originRequestPolicyId: allViewerExceptHostPolicyId,
      compress: true,
      lambdaFunctionAssociations: [edgeHeaderAssociation],
      functionAssociations: [viewerIpAssociation],
    })),
    ...OAUTH_PATHS.map((pathPattern) => ({
      pathPattern,
      allowedMethods: ["GET", "HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE"],
      cachedMethods: ["GET", "HEAD"],
      targetOriginId: "oauth-lambda",
      viewerProtocolPolicy: "redirect-to-https",
      cachePolicyId: cachingDisabledPolicyId,
      originRequestPolicyId: allViewerExceptHostPolicyId,
      compress: true,
      lambdaFunctionAssociations: [edgeHeaderAssociation],
    })),
  ],
  origins: [
    {
      domainName: mcpOriginHostname,
      originId: "mcp-lambda",
      customHeaders: [{ name: "x-agentbase-edge-key", value: internalForwardKey.value }],
      customOriginConfig: {
        httpPort: 80,
        httpsPort: 443,
        originProtocolPolicy: "https-only",
        originSslProtocols: ["TLSv1.2"],
      },
    },
    {
      domainName: oauthOriginHostname,
      originId: "oauth-lambda",
      customOriginConfig: {
        httpPort: 80,
        httpsPort: 443,
        originProtocolPolicy: "https-only",
        originSslProtocols: ["TLSv1.2"],
      },
    },
  ],
  restrictions: {
    geoRestriction: { restrictionType: "none" },
  },
  viewerCertificate: $app.stage === "prd"
    ? {
        acmCertificateArn: ACM_CERT_ARN,
        sslSupportMethod: "sni-only",
        minimumProtocolVersion: "TLSv1.2_2021",
      }
    : { cloudfrontDefaultCertificate: true },
});
