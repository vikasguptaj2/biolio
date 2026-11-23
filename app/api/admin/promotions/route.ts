import { NextRequest, NextResponse } from "next/server";
import { requireAdminPermission } from "@/lib/admin-auth";
import { hashCouponCode, maskCouponCode, normalizeCouponCode } from "@/lib/server/coupons/hash";
import { adminErrorResponse, readAdminJson } from "@/lib/server/admin/http";
import { createAdminClient } from "@/lib/supabase/admin";
import { verifySameOrigin } from "@/lib/server/http/guard";

export async function POST(request: NextRequest) {
  try {
    verifySameOrigin(request);
    const actor = await requireAdminPermission("promotions.manage");
    const body = await readAdminJson(request, 8_192);
    const code = normalizeCouponCode(typeof body.code === "string" ? body.code : "");
    const discountType = body.discountType;
    const discountValue = Number(body.discountValue);
    const maxRedemptions = Number(body.maxRedemptions);
    const expiryDays = Number(body.expiryDays);
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";

    if (!/^[A-Z0-9]{3,32}$/.test(code)
      || (discountType !== "percentage" && discountType !== "fixed_amount")
      || !Number.isSafeInteger(discountValue) || discountValue < 1
      || (discountType === "percentage" && discountValue > 100)
      || (discountType === "fixed_amount" && discountValue > 50_000_000)
      || !Number.isSafeInteger(maxRedemptions) || maxRedemptions < 1 || maxRedemptions > 100_000
      || !Number.isSafeInteger(expiryDays) || expiryDays < 1 || expiryDays > 3650
      || reason.length < 5 || reason.length > 500) {
      return NextResponse.json({ error: { code: "VALIDATION_ERROR", message: "Enter a valid code, discount, redemption limit, expiry, and audit reason." } }, { status: 422, headers: { "Cache-Control": "no-store" } });
    }

    const rpc = createAdminClient().rpc as unknown as (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { code?: string; message?: string } | null }>;
    const discountInMinorUnits = discountType === "percentage" ? discountValue * 100 : discountValue * 100;
    const expiresAt = new Date(Date.now() + expiryDays * 24 * 60 * 60 * 1000).toISOString();
    const { data, error } = await rpc("admin_create_coupon_campaign", {
      p_actor_user_id: actor.userId,
      p_actor_role_id: actor.roleId,
      p_name: `Bio campaign ${code}`,
      p_description: `${discountType === "percentage" ? `${discountValue}%` : `₹${discountValue}`} discount for Biolio Bio`,
      p_discount_type: discountType,
      p_discount_value: discountInMinorUnits,
      p_scope_type: "bio_only",
      p_max_redemptions: maxRedemptions,
      p_expires_at: expiresAt,
      p_code_hash: hashCouponCode(code),
      p_code_preview: maskCouponCode(code),
      p_reason: reason,
    });

    if (error) {
      const status = error.code === "42501" ? 403 : error.code === "23505" ? 409 : error.code === "22023" ? 422 : 500;
      return NextResponse.json({ error: { code: "PROMOTION_CREATE_REJECTED", message: error.code === "23505" ? "This coupon code already exists." : error.message || "Promotion campaign could not be created." } }, { status, headers: { "Cache-Control": "no-store" } });
    }

    return NextResponse.json({ result: data, code }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return adminErrorResponse(error);
  }
}

export async function PATCH(request: NextRequest) {
  try {
    verifySameOrigin(request);
    const actor = await requireAdminPermission("promotions.manage");
    const body = await readAdminJson(request, 8_192);
    const promotionId = typeof body.promotionId === "string" ? body.promotionId : "";
    const isActive = body.isActive;
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    if (!/^[0-9a-f-]{36}$/i.test(promotionId) || typeof isActive !== "boolean" || reason.length < 5 || reason.length > 500) {
      return NextResponse.json({ error: { code: "VALIDATION_ERROR", message: "Choose a promotion state and give an audit reason of at least five characters." } }, { status: 422, headers: { "Cache-Control": "no-store" } });
    }
    const rpc = createAdminClient().rpc as unknown as (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { code?: string; message?: string } | null }>;
    const { data, error } = await rpc("admin_set_promotion_status", {
      p_actor_user_id: actor.userId,
      p_actor_role_id: actor.roleId,
      p_promotion_id: promotionId,
      p_is_active: isActive,
      p_reason: reason,
    });
    if (error) {
      const status = error.code === "42501" ? 403 : error.code === "P0002" ? 404 : error.code === "22023" ? 422 : 500;
      return NextResponse.json({ error: { code: "PROMOTION_UPDATE_REJECTED", message: error.message || "Promotion update was rejected." } }, { status, headers: { "Cache-Control": "no-store" } });
    }
    return NextResponse.json({ result: data }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return adminErrorResponse(error);
  }
}
