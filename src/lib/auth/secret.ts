import "server-only";
import { randomBytes } from "node:crypto";
import { hash, verify } from "@node-rs/argon2";

// Argon2id with the OWASP-recommended minimum cost profile (19 MiB, 2 passes, 1 lane).
const OPTIONS = { memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;

export function hashSecret(secret: string): Promise<string> {
  return hash(secret, OPTIONS);
}

export async function verifySecret(hashed: string, secret: string): Promise<boolean> {
  try {
    return await verify(hashed, secret);
  } catch {
    return false;
  }
}

let dummy: Promise<string> | undefined;
/**
 * A real hash to verify against when the nickname does not exist, so "unknown nickname"
 * and "wrong PIN" take the same time and cannot be told apart by timing.
 */
export function dummyHash(): Promise<string> {
  return (dummy ??= hash(randomBytes(16).toString("hex"), OPTIONS));
}
