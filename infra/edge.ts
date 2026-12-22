// Not attached to anything since 2026-12-22, and due to be deleted. It put
// WWW-Authenticate back on 401s from the function URL origins, but nothing has
// sent that header since /mcp stopped asking for a credential. It still ran on every
// response and used up the account's Lambda concurrency. AWS won't delete a
// Lambda@Edge function until its replicas are gone, some hours after the
// distribution lets go of it, so the deletion is a separate deploy.
// Lambda@Edge functions must live in us-east-1 and be a published version.

const edgeRole = new aws.iam.Role("EdgeHeaderRole", {
  assumeRolePolicy: JSON.stringify({
    Version: "2012-10-17",
    Statement: [
      {
        Effect: "Allow",
        Principal: { Service: ["lambda.amazonaws.com", "edgelambda.amazonaws.com"] },
        Action: "sts:AssumeRole",
      },
    ],
  }),
  managedPolicyArns: ["arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"],
});

new aws.lambda.Function("EdgeRestoreWwwAuthenticate", {
  role: edgeRole.arn,
  runtime: "nodejs22.x",
  handler: "index.handler",
  memorySize: 128,
  timeout: 5,
  publish: true,
  code: new $util.asset.AssetArchive({
    "index.js": new $util.asset.FileAsset(`${$cli.paths.root}/src/functions/edgeRestoreWwwAuthenticate.cjs`),
  }),
});

// CloudFront Function that stamps the viewer's address on every request to
// the MCP origin, replacing any copy the client sent. X-Forwarded-For can't be
// used for this: the client writes its first hops, and the Lambda function
// URL doesn't pass CloudFront's appended hop through.
export const viewerIpFn = new aws.cloudfront.Function("StampViewerIp", {
  runtime: "cloudfront-js-2.0",
  comment: "Set x-agentbase-viewer-ip from the connection, overwriting client input",
  publish: true,
  code: `function handler(event) {
  var req = event.request;
  req.headers["x-agentbase-viewer-ip"] = { value: event.viewer.ip };
  return req;
}`,
});

export const viewerIpAssociation = {
  eventType: "viewer-request",
  functionArn: viewerIpFn.arn,
};
