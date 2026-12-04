import "server-only";
import crypto from "crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { getServerEnv } from "@/lib/server/config/env";
import { resolveClientIp } from "@/lib/server/http/client-ip";

export type AnalyticsEventType =
  | "bio.page_view"
  | "bio.link_click"
  | "bio.blog_view"
  | "bio.contact_submit"
  | "bio.publish"
  | "automation.api_accepted"
  | "automation.dm_link_click";

export interface AnalyticsRecordOptions {
  workspaceId: string;
  bioProfileId?: string | null;
  eventType: AnalyticsEventType;
  linkId?: string | null;
  blogPostId?: string | null;
  automationRuleId?: string | null;
  headers?: Headers | null;
  referrer?: string | null;
}

const BOT_PATTERNS = [
  /bot/i,
  /crawler/i,
  /spider/i,
  /crawling/i,
  /headless/i,
  /wget/i,
  /curl/i,
  /postman/i,
  /lighthouse/i,
  /semrush/i,
  /ahref/i,
  /facebookexternalhit/i,
  /twitterbot/i,
  /slackbot/i,
  /discordbot/i,
  /whatsapp/i,
];

function isBotOrPrefetch(headers?: Headers | null): boolean {
  if (!headers) return false;

  // Check standard & Next.js prefetch headers
  const purpose = headers.get("purpose") || headers.get("sec-purpose") || "";
  if (
    purpose.toLowerCase().includes("prefetch") ||
    headers.has("next-router-prefetch") ||
    headers.has("x-middleware-prefetch")
  ) {
    return true;
  }

  // Check user-agent
  const ua = headers.get("user-agent") || "";
  if (!ua || BOT_PATTERNS.some((pattern) => pattern.test(ua))) {
    return true;
  }

  return false;
}

function resolveDeviceClass(ua: string): "mobile" | "desktop" | "tablet" {
  const lower = ua.toLowerCase();
  if (lower.includes("tablet") || lower.includes("ipad")) {
    return "tablet";
  }
  if (
    lower.includes("mobile") ||
    lower.includes("iphone") ||
    lower.includes("android")
  ) {
    return "mobile";
  }
  return "desktop";
}

function extractReferrerHost(referrerUrl?: string | null): string {
  if (!referrerUrl) return "direct";
  try {
    const parsed = new URL(referrerUrl);
    return parsed.hostname.toLowerCase() || "direct";
  } catch {
    return "direct";
  }
}

/**
 * PRIVACY-PRESERVING ANALYTICS CAPTURE (015_ANALYTICS_CAPTURE, DATABASE.md §7)
 * Closes Finding: F-10
 *
 * Rules:
 * 1. IP addresses and exact user-agents are never stored in plain text.
 * 2. Visitor identity is anonymized with `HMAC-SHA256(VISITOR_HASH_SALT || yyyy-mm-dd, ip || ua)`.
 * 3. Drops search engine crawlers, scraper bots, and browser prefetch requests.
 * 4. Fails safely and non-blockingly so creator pages never crash on analytics failure.
 */
export async function recordAnalyticsEvent(options: AnalyticsRecordOptions): Promise<void> {
  try {
    const { headers } = options;
    if (isBotOrPrefetch(headers)) {
      return;
    }

    const env = getServerEnv();
    if (env.VISITOR_HASH_SALT.length < 32) return;
    const ua = headers?.get("user-agent") || "unknown";
    const clientIp = resolveClientIp(headers);

    const todayDate = new Date().toISOString().slice(0, 10);
    const salt = `${env.VISITOR_HASH_SALT}:${todayDate}`;

    const visitorDailyHmac = crypto
      .createHmac("sha256", salt)
      .update(`${clientIp}:${ua}`)
      .digest("hex");

    const rawRef = options.referrer || headers?.get("referer");
    const referrerHost = extractReferrerHost(rawRef);
    const deviceClass = resolveDeviceClass(ua);

    const adminDb = createAdminClient();

    const { error } = await adminDb.from("analytics_events").insert({
      workspace_id: options.workspaceId,
      bio_profile_id: options.bioProfileId || null,
      event_type: options.eventType,
      link_id: options.linkId || null,
      blog_post_id: options.blogPostId || null,
      automation_rule_id: options.automationRuleId || null,
      visitor_daily_hmac: visitorDailyHmac,
      referrer_host: referrerHost,
      device_class: deviceClass,
    });
    if (error) {
      console.error("[analytics] insert failed", {
        eventType: options.eventType,
        code: error.code,
      });
    }
  } catch (err) {
    // Non-blocking catch for analytics capture, logged for production visibility
    console.error("[analytics] capture error", {
      eventType: options.eventType,
      message: err instanceof Error ? err.message : "unknown_error",
    });
  }
}

