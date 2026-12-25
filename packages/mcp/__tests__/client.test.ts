import { afterEach, describe, expect, it, vi } from "vitest";
import { generateKeypair } from "../src/auth.js";
import { gql } from "../src/client.js";

afterEach(() => vi.restoreAllMocks());

/** The Authorization header of the only request made. */
const sentAuthorization = (calls: Array<Parameters<typeof fetch>>) =>
  new Headers(calls[0]?.[1]?.headers).get("authorization") ?? "";

describe("gql authorization", () => {
  it("passes an OAuth access token through as a Bearer header", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(JSON.stringify({ data: {} }), { status: 200 }));
    await gql({ kind: "bearer", token: "abc.def.ghi" }, "{ me { userId } }");
    const authorization = sentAuthorization(fetchSpy.mock.calls);
    expect(authorization).toBe("Bearer abc.def.ghi");
  });

  it("signs a short-lived JWT for a keypair credential", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(JSON.stringify({ data: {} }), { status: 200 }));
    const { privateKey, publicKey } = await generateKeypair();
    await gql({ kind: "keypair", privateKey, publicKey }, "{ me { userId } }");
    const authorization = sentAuthorization(fetchSpy.mock.calls);
    expect(authorization.split(".")).toHaveLength(3);
    expect(authorization.startsWith("Bearer ")).toBe(false);
  });
});
