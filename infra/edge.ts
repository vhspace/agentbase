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
