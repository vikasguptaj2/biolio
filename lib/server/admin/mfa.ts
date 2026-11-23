import "server-only";

import crypto from "node:crypto";
import { getServerEnv } from "@/lib/server/config/env";
import { createAdminClient } from "@/lib/supabase/admin";

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

interface MfaFactorRow {
  user_id: string;
  secret_ciphertext: string;
  secret_iv: string;
  secret_tag: string;
  confirmed_at: string | null;
}

function getKey(): Buffer {
  const source = getServerEnv().ADMIN_SESSION_SECRET;
  if (source.length < 32) throw new Error("Admin session secret is not configured.");
  return crypto.createHash("sha256").update("biolio-admin-mfa-v1:").update(source).digest();
}

function encodeBase32(input: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = "";
  for (const byte of input) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += BASE32[(value << (5 - bits)) & 31];
  return output;
}

function decodeBase32(input: string): Buffer | null {
  const normalized = input.toUpperCase().replace(/=+$/g, "").replace(/\s/g, "");
  let bits = 0;
  let value = 0;
  const output: number[] = [];
  for (const char of normalized) {
    const index = BASE32.indexOf(char);
    if (index < 0) return null;
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      output.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(output);
}

function encryptSecret(secret: string): Pick<MfaFactorRow, "secret_ciphertext" | "secret_iv" | "secret_tag"> {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", getKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  return {
    secret_ciphertext: ciphertext.toString("base64url"),
    secret_iv: iv.toString("base64url"),
    secret_tag: cipher.getAuthTag().toString("base64url"),
  };
}

function decryptSecret(row: MfaFactorRow): string {
  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    getKey(),
    Buffer.from(row.secret_iv, "base64url")
  );
  decipher.setAuthTag(Buffer.from(row.secret_tag, "base64url"));
  return Buffer.concat([
    decipher.update(Buffer.from(row.secret_ciphertext, "base64url")),
    decipher.final(),
  ]).toString("utf8");
}

export function createTotpSecret(): string {
  return encodeBase32(crypto.randomBytes(20));
}

export function createTotpUri(secret: string, email: string): string {
  const label = encodeURIComponent(`Biolio Admin:${email}`);
  const issuer = encodeURIComponent("Biolio Admin");
  return `otpauth://totp/${label}?secret=${secret}&issuer=${issuer}&algorithm=SHA1&digits=6&period=30`;
}

function codeForCounter(secret: string, counter: bigint): string | null {
  const key = decodeBase32(secret);
  if (!key) return null;
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(counter);
  const digest = crypto.createHmac("sha1", key).update(message).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary =
    ((digest[offset] & 0x7f) << 24) |
    ((digest[offset + 1] & 0xff) << 16) |
    ((digest[offset + 2] & 0xff) << 8) |
    (digest[offset + 3] & 0xff);
  return String(binary % 1_000_000).padStart(6, "0");
}

export function verifyTotp(secret: string, submittedCode: string, now = Date.now()): boolean {
  const code = submittedCode.replace(/\s/g, "");
  if (!/^\d{6}$/.test(code)) return false;
  const counter = BigInt(Math.floor(now / 30_000));
  for (const drift of [BigInt(-1), BigInt(0), BigInt(1)]) {
    const expected = codeForCounter(secret, counter + drift);
    if (!expected) return false;
    const a = Buffer.from(code, "ascii");
    const b = Buffer.from(expected, "ascii");
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) return true;
  }
  return false;
}

export async function getAdminMfaFactor(userId: string): Promise<{ secret: string; confirmedAt: string | null } | null> {
  const adminDb = createAdminClient();
  const query = (adminDb.from("admin_mfa_factors" as never) as unknown as {
    select: (columns: string) => {
      eq: (column: string, value: string) => {
        maybeSingle: () => Promise<{ data: MfaFactorRow | null; error: unknown }>;
      };
    };
  }).select("user_id, secret_ciphertext, secret_iv, secret_tag, confirmed_at");
  const { data, error } = await query.eq("user_id", userId).maybeSingle();
  if (error) throw new Error("Administrator MFA storage is unavailable.");
  if (!data) return null;
  return { secret: decryptSecret(data), confirmedAt: data.confirmed_at };
}

export async function savePendingAdminMfaFactor(userId: string, secret: string): Promise<void> {
  const adminDb = createAdminClient();
  const encrypted = encryptSecret(secret);
  const query = adminDb.from("admin_mfa_factors" as never) as unknown as {
    upsert: (row: Record<string, unknown>, options: { onConflict: string }) => Promise<{ error: unknown }>;
  };
  const { error } = await query.upsert({
    user_id: userId,
    ...encrypted,
    confirmed_at: null,
    updated_at: new Date().toISOString(),
  }, { onConflict: "user_id" });
  if (error) throw new Error("Could not save the administrator MFA setup.");
}

export async function confirmAdminMfaFactor(userId: string): Promise<void> {
  const adminDb = createAdminClient();
  const query = adminDb.from("admin_mfa_factors" as never) as unknown as {
    update: (values: Record<string, unknown>) => {
      eq: (column: string, value: string) => Promise<{ error: unknown }>;
    };
  };
  const { error } = await query.update({
    confirmed_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  }).eq("user_id", userId);
  if (error) throw new Error("Could not confirm the administrator MFA factor.");
}
