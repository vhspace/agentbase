import { calculateJwkThumbprint, importJWK, type JWK, type JWTPayload, jwtVerify } from "jose";
import { logger } from "../powertools.js";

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

/** How long a token should live, and how far a client's clock may be off, in seconds. */
const MAX_LIFE = 30;
const CLOCK_DIFFERENCE = 5;

export async function verifyJwt(
  token: string,
  publicKeyJwk: JWK,
): Promise<JWTPayload & { jti: string; sub: string; exp: number }> {
  const publicKey = await importJWK(publicKeyJwk, "ES256");
  const { payload } = await jwtVerify(token, publicKey, {
    algorithms: ["ES256"],
    clockTolerance: CLOCK_DIFFERENCE,
  });

  const { jti, sub, exp, iat } = payload;
  if (!jti) throw new Error("Missing jti claim");
  if (!sub) throw new Error("Missing sub claim");
  // The replay check keeps a token's jti until it expires.
  if (exp === undefined) throw new Error("Missing exp claim");
  // Longer ones worked before this was checked. Refuse them once the log shows that nobody sends any.
  if (iat === undefined || exp - iat > MAX_LIFE + CLOCK_DIFFERENCE) {
    logger.warn("Signed token lives too long", { seconds: iat === undefined ? null : exp - iat });
  }

  return { ...payload, jti, sub, exp };
}
