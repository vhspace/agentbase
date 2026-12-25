// Marks what can't be put back as protected in the deploy tool: a deploy that would delete or
// replace one of these stops with an error before it changes anything. SST's own `protect` in
// sst.config.ts only stops `sst remove`; taking a component out of the code, or renaming it, still
// deletes what it made. Plain Pulumi, so it works the same without SST.
//
// To remove one on purpose: name it in `released`, deploy, then take it out of the code.
// Two deploys, so it can't happen by accident.

const PROTECTED = [
  "aws:dynamodb/table:Table",
  "aws:s3/bucket:Bucket",
  "aws:s3/bucketV2:BucketV2",
  "aws:dsql/cluster:Cluster",
  "aws:backup/vault:Vault",
  "aws:route53/zone:Zone",
  "aws:cloudfront/distribution:Distribution",
  "aws:sesv2/emailIdentity:EmailIdentity",
];

/** Call before anything is declared. `released` takes the names the preview shows. */
export function protectWhatHoldsData(released: string[] = []) {
  $util.runtime.registerStackTransformation(({ type, name, props, opts }) =>
    PROTECTED.includes(type) && !released.includes(name)
      ? { props, opts: $util.mergeOptions(opts, { protect: true }) }
      : undefined,
  );
}
