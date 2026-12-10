const ACM_CERT_ARN = "arn:aws:acm:us-east-1:070638634478:certificate/77e38f2d-8d3b-42e2-a4bc-91b1efd34aeb";

export const site = new sst.aws.StaticSite("AgentbaseSite", {
  path: "web",
  // Without this every unknown path returns index.html, so search engines see
  // endless copies of the home page. SST still answers 200 here; the page
  // carries noindex instead.
  errorPage: "404.html",
  build: {
    output: ".",
    command: "",
  },
  domain:
    $app.stage === "prd"
      ? {
          name: "agentbase.tools",
          aliases: ["www.agentbase.tools"],
          cert: ACM_CERT_ARN,
        }
      : undefined,
});
