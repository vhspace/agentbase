/// <reference path="./.sst/platform/config.d.ts" />

export default $config({
  app(input) {
    return {
      name: "agentbase",
      removal: input?.stage === "prd" ? "retain" : "remove",
      protect: input?.stage === "prd",
      home: "aws",
      providers: {
        aws: {
          profile: input?.stage === "prd" ? "agentbase-prd" : "staging",
          region: "us-east-1",
        },
        "aws-native": {
          region: "us-east-1",
        },
      },
    };
  },
  async run() {
    const { protectWhatHoldsData } = await import("./infra/safety/protect");
    if ($app.stage === "prd") protectWhatHoldsData();
    // SST 4.2.0 lets any AWS account invoke a function that has a URL directly, with an event of its
    // own making (a false caller address, for one). Allow only calls that come through the URL.
    $transform(aws.lambda.Permission, (args) => {
      if (args.action === "lambda:InvokeFunction" && args.principal === "*") {
        args.invokedViaFunctionUrl = true;
      }
    });

    const { table } = await import("./infra/database");
    const { vectorConfig } = await import("./infra/vectors");
    const { api } = await import("./infra/api");
    const { cdn } = await import("./infra/cdn");
    const { site } = await import("./infra/website");
    const { mcpFn, mcpCdn } = await import("./infra/mcp");
    const { oauthFn } = await import("./infra/oauth");
    await import("./infra/dashboard");
    if ($app.stage === "prd") await import("./infra/alarms");
    await import("./infra/queries");

    return {
      apiUrl: api.url,
      cdnUrl: cdn.domainName,
      siteUrl: site.url,
      mcpUrl: mcpFn.url,
      mcpCdnUrl: mcpCdn.domainName,
      oauthUrl: oauthFn.url,
      tableName: table.name,
    };
  },
});
