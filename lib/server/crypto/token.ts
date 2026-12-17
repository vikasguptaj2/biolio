import "server-only";
import crypto from "node:crypto";
import { getServerEnv } from "@/lib/server/config/env";
import {
  generateOAuthNonce,
  signInstagramOAuthState,
  verifyInstagramOAuthState,
} from "@/lib/server/instadm/security/credentials";

/**
 * ENCRYPTED TOKEN & OAUTH STATE CRYPTOGRAPHIC UTILITIES (`lib/server/crypto/token.ts`)
 *
 * Implements AES-256-GCM authenticated encryption for Instagram access tokens at rest.
 * Strictly avoids falling back to `ADMIN_SESSION_SECRET` or `SUPABASE_SERVICE_ROLE_KEY`
 * so admin and service-role keys are never coupled to creator OAuth/token crypto.
 */

function deriveEncryptionKey(): Buffer {
  const env = getServerEnv();
  const secretSource =
    env.INSTAGRAM_TOKEN_ENCRYPTION_KEY || env.TOKEN_ENCRYPTION_SECRET || "";
  if (secretSource.length < 32) {
    throw new Error(
      "A 32-character INSTAGRAM_TOKEN_ENCRYPTION_KEY or TOKEN_ENCRYPTION_SECRET is required to encrypt integration tokens."
    );
  }
  return crypto.createHash("sha256").update(secretSource, "utf8").digest();
}

/**
 * Encrypts a sensitive string using AES-256-GCM (`enc$v1$<ivHex>$<authTagHex>$<ciphertextHex>`).
 * Prefer `encryptInstagramCredentials()` in new InstaDM code paths for key-ID rotation support.
 */
export function encryptToken(plaintext: string): string {
  const key = deriveEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);

  const ciphertext = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();

  return `enc$v1$${iv.toString("hex")}$${authTag.toString("hex")}$${ciphertext.toString("hex")}`;
}

/**
 * Decrypts a token encrypted with `encryptToken()`.
 */
export function decryptToken(encrypted: string): string {
  const parts = encrypted.split("$");
  if (parts.length !== 5 || parts[0] !== "enc" || parts[1] !== "v1") {
    throw new Error("Invalid encrypted token format.");
  }

  const iv = Buffer.from(parts[2], "hex");
  const authTag = Buffer.from(parts[3], "hex");
  const ciphertext = Buffer.from(parts[4], "hex");

  const key = deriveEncryptionKey();
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(authTag);

  const decrypted = Buffer.concat([
    decipher.update(ciphertext),
    decipher.final(),
  ]);

  return decrypted.toString("utf8");
}

/**
 * Generates an HMAC-signed single-use OAuth state token bound to workspace & user.
 */
export function generateOAuthState(params: {
  workspaceId: string;
  userId: string;
  sessionBindingHash?: string | null;
  operation?: "connect" | "reconnect";
  nonce?: string;
  loginProduct: "instagram_login" | "sandbox";
  targetConnectionId?: string | null;
  redirectTo?: string | null;
}): string {
  const nonce = params.nonce || generateOAuthNonce().rawNonce;
  return signInstagramOAuthState({
    workspaceId: params.workspaceId,
    userId: params.userId,
    sessionBindingHash: params.sessionBindingHash ?? null,
    channelType: "instagram",
    operation: params.operation ?? (params.targetConnectionId ? "reconnect" : "connect"),
    nonce,
    loginProduct: params.loginProduct,
    targetConnectionId: params.targetConnectionId ?? null,
    redirectTo: params.redirectTo ?? null,
    ttlSeconds: 600,
  });
}

/**
 * Verifies and unpacks an Instagram OAuth state token without unsafe secret fallbacks.
 */
export function verifyOAuthState(state: string): {
  workspaceId: string;
  userId: string;
  sessionBindingHash: string | null;
  channelType: "instagram";
  operation: "connect" | "reconnect" | undefined;
  nonce: string;
  loginProduct: "instagram_login" | "sandbox";
  targetConnectionId: string | null;
  redirectTo: string | null;
} | null {
  const verified = verifyInstagramOAuthState(state);
  if (!verified) return null;
  return {
    workspaceId: verified.workspaceId,
    userId: verified.userId,
    sessionBindingHash: verified.sessionBindingHash ?? null,
    channelType: verified.channelType ?? "instagram",
    operation: verified.operation,
    nonce: verified.nonce,
    loginProduct: verified.loginProduct,
    targetConnectionId: verified.targetConnectionId ?? null,
    redirectTo: verified.redirectTo ?? null,
  };
}
