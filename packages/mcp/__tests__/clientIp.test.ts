import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { describe, expect, it } from "vitest";
import { clientIpFrom } from "../src/clientIp.js";

function ev(headers: Record<string, string>, sourceIp = "130.176.0.10"): APIGatewayProxyEventV2 {
  return { headers, requestContext: { http: { sourceIp } } } as unknown as APIGatewayProxyEventV2;
}

describe("clientIpFrom", () => {
  it("uses the address CloudFront stamped, never X-Forwarded-For", () => {
    const r = clientIpFrom(
      ev({ "x-agentbase-edge-key": "k", "x-agentbase-viewer-ip": "198.51.100.7", "x-forwarded-for": "6.6.6.6" }),
      "k",
    );
    expect(r).toEqual({ clientIp: "198.51.100.7", viaEdge: true });
  });

  it("falls back to the edge address if the stamp is missing", () => {
    const r = clientIpFrom(ev({ "x-agentbase-edge-key": "k", "x-forwarded-for": "6.6.6.6" }), "k");
    expect(r.clientIp).toBe("130.176.0.10");
  });

  it("ignores a viewer-ip header without the edge key", () => {
    const r = clientIpFrom(
      ev({ "x-agentbase-viewer-ip": "6.6.6.6", "x-agentbase-edge-key": "wrong" }, "203.0.113.5"),
      "k",
    );
    expect(r).toEqual({ clientIp: "203.0.113.5", viaEdge: false });
  });

  it("trusts nothing while the key is unset", () => {
    const r = clientIpFrom(
      ev({ "x-agentbase-edge-key": "unset", "x-agentbase-viewer-ip": "6.6.6.6" }, "203.0.113.5"),
      "unset",
    );
    expect(r.viaEdge).toBe(false);
  });
});
