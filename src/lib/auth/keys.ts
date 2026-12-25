import { calculateJwkThumbprint, importJWK, type JWK, type JWTPayload, jwtVerify } from "jose";

export async function computeFingerprint(jwk: JWK): Promise<string> {
  return calculateJwkThumbprint(jwk, "sha256");
}

/** The public half of a P-256 key. */
export type PublicJwk = JWK & { kty: "EC"; crv: "P-256"; x: string; y: string };

export function validatePublicKey(jwk: unknown): jwk is PublicJwk {
  if (typeof jwk !== "object" || jwk === null) return false;
  const key = jwk as Record<string, unknown>;
  return key.kty === "EC" && key.crv === "P-256" && typeof key.x === "string" && typeof key.y === "string";
}

export async function verifyJwt(
  token: string,
  publicKeyJwk: JWK,
): Promise<JWTPayload & { jti: string; sub: string; exp: number }> {
  const publicKey = await importJWK(publicKeyJwk, "ES256");
  const { payload } = await jwtVerify(token, publicKey, {
    algorithms: ["ES256"],
    clockTolerance: "5s",
  });

  const { jti, sub, exp } = payload;
  if (!jti) throw new Error("Missing jti claim");
  if (!sub) throw new Error("Missing sub claim");
  // The replay check keeps a token's jti until it expires.
  if (exp === undefined) throw new Error("Missing exp claim");

  return { ...payload, jti, sub, exp };
}
