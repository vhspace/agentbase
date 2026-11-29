import { describe, it, expect } from "vitest";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { clientIpFrom } from "../src/clientIp.js";

function ev(headers: Record<string, string>, sourceIp = "130.176.0.10"): APIGatewayProxyEventV2 {
  return { headers, requestContext: { http: { sourceIp } } } as unknown as APIGatewayProxyEventV2;
}

describe("clientIpFrom", () => {
  it("takes CloudFront's appended hop, not a forged first hop", () => {
    const r = clientIpFrom(ev({ "x-agentbase-edge-key": "k", "x-forwarded-for": "6.6.6.6, 198.51.100.7" }), "k");
    expect(r).toEqual({ clientIp: "198.51.100.7", viaEdge: true });
  });

  it("skips the edge's own address if it was appended", () => {
    const r = clientIpFrom(ev({ "x-agentbase-edge-key": "k", "x-forwarded-for": "198.51.100.7, 130.176.0.10" }), "k");
    expect(r.clientIp).toBe("198.51.100.7");
  });

  it("ignores X-Forwarded-For entirely without the edge key", () => {
    const r = clientIpFrom(ev({ "x-forwarded-for": "6.6.6.6", "x-agentbase-edge-key": "wrong" }, "203.0.113.5"), "k");
    expect(r).toEqual({ clientIp: "203.0.113.5", viaEdge: false });
  });

  it("trusts nothing while the key is unset", () => {
    const r = clientIpFrom(ev({ "x-agentbase-edge-key": "unset", "x-forwarded-for": "6.6.6.6" }, "203.0.113.5"), "unset");
    expect(r.viaEdge).toBe(false);
  });
});
