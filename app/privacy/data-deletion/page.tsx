import { Suspense } from "react";
import Link from "next/link";
import { connection } from "next/server";
import { MarketingHeader } from "@/components/marketing/header";
import { MarketingFooter } from "@/components/marketing/footer";
import { CheckCircle2, Clock, ShieldCheck, Trash2 } from "lucide-react";
import { createAdminClient } from "@/lib/supabase/admin";

export const metadata = {
  title: "Instagram User Data Deletion | Biolio",
  description:
    "How Meta Instagram users and Biolio creators can revoke access and verify automatic data deletion confirmation codes.",
};

async function DeletionReceiptStatus({
  searchParams,
}: {
  searchParams: Promise<{ code?: string }>;
}) {
  await connection();
  const resolved = await searchParams;
  const code = (resolved?.code || "").trim();
  if (!code) return null;

  const validFormat = /^[\w-]{6,64}$/.test(code);
  let receipt: {
    confirmation_code: string;
    status: string;
    connections_revoked: number;
    requested_at: string;
    completed_at: string | null;
    summary: string | null;
  } | null = null;

  if (validFormat) {
    try {
      const adminDb = createAdminClient();
      const { data } = await adminDb
        .from("instadm_data_deletion_requests")
        .select(
          "confirmation_code, status, connections_revoked, requested_at, completed_at, summary"
        )
        .eq("confirmation_code", code)
        .maybeSingle();
      receipt = data ?? null;
    } catch {
      receipt = null;
    }
  }

  return (
    <section
      aria-label="Data deletion confirmation status"
      className="rounded-2xl border border-[#277a67]/30 bg-[#e8f5ef] p-6 space-y-2 text-xs text-[#194a3e]"
    >
      <div className="flex items-center gap-2 font-bold text-sm">
        <CheckCircle2 className="h-4 w-4 text-[#277a67]" aria-hidden="true" />
        <span>Deletion Confirmation Status</span>
      </div>
      {receipt ? (
        <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2">
          <div>
            <dt className="font-semibold text-[#3f6b5f]">Confirmation code</dt>
            <dd className="font-mono font-bold mt-0.5">{receipt.confirmation_code}</dd>
          </div>
          <div>
            <dt className="font-semibold text-[#3f6b5f]">Status</dt>
            <dd className="uppercase font-bold mt-0.5">{receipt.status}</dd>
          </div>
          <div>
            <dt className="font-semibold text-[#3f6b5f]">Requested (UTC)</dt>
            <dd className="mt-0.5">{new Date(receipt.requested_at).toISOString()}</dd>
          </div>
          <div>
            <dt className="font-semibold text-[#3f6b5f]">Completed (UTC)</dt>
            <dd className="mt-0.5">
              {receipt.completed_at
                ? new Date(receipt.completed_at).toISOString()
                : "Pending"}
            </dd>
          </div>
        </dl>
      ) : (
        <p className="pt-1">
          No active Meta deletion receipt matches confirmation code{" "}
          <code className="font-mono font-bold">{code}</code>. If you revoked Biolio from Instagram Settings earlier, all active tokens for that account have already been invalidated.
        </p>
      )}
    </section>
  );
}

export default function InstagramDataDeletionPage({
  searchParams,
}: {
  searchParams: Promise<{ code?: string }>;
}) {
  return (
    <div className="min-h-screen flex flex-col bg-[#fbf8f2] text-[#211b29]">
      <MarketingHeader />

      <main className="flex-1">
        <section className="bg-[#f2eae1] py-16 border-b border-[#e5dcd1]">
          <div className="mx-auto max-w-4xl px-6">
            <div className="inline-flex items-center gap-2 rounded-full bg-[#f36b3f]/10 px-3 py-1 text-[11px] font-bold uppercase tracking-widest text-[#d44d22] mb-4">
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              Meta &amp; DPDP Compliance
            </div>
            <h1 className="font-editorial text-4xl sm:text-5xl font-semibold tracking-tight text-[#271f2b]">
              User Data Deletion Instructions
            </h1>
            <p className="mt-4 text-sm sm:text-base text-[#776d79] leading-relaxed">
              How to disconnect an Instagram account, revoke OAuth tokens from Meta, and request complete workspace and personal data erasure in Biolio.
            </p>
          </div>
        </section>

        <section className="py-14">
          <div className="mx-auto max-w-4xl px-6 space-y-8 text-sm leading-relaxed text-[#4b4351]">
            <Suspense fallback={null}>
              <DeletionReceiptStatus searchParams={searchParams} />
            </Suspense>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-6 space-y-3">
                <div className="flex items-center gap-2 font-bold text-[#211b29]">
                  <ShieldCheck className="h-4 w-4 text-[#d44d22]" aria-hidden="true" />
                  <h2>Option 1: Remove Biolio via Instagram</h2>
                </div>
                <ol className="list-decimal pl-5 space-y-2 text-xs sm:text-sm">
                  <li>Open your Instagram app or website Settings &rarr; Privacy &rarr; Website permissions &rarr; Apps and websites.</li>
                  <li>Locate <strong>Biolio</strong> under Active apps and click <strong>Remove</strong>.</li>
                  <li>Instagram automatically invokes Biolio&apos;s signed deletion webhook, immediately purging encrypted access tokens, disabling webhooks, and returning a tracking confirmation code.</li>
                </ol>
              </div>

              <div className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-6 space-y-3">
                <div className="flex items-center gap-2 font-bold text-[#211b29]">
                  <Clock className="h-4 w-4 text-[#277a67]" aria-hidden="true" />
                  <h2>Option 2: Disconnect or Close Inside Biolio</h2>
                </div>
                <ol className="list-decimal pl-5 space-y-2 text-xs sm:text-sm">
                  <li>
                    To disconnect one Instagram account while keeping your workspace, open{" "}
                    <Link href="/dashboard/automation/accounts" className="font-semibold underline text-[#211b29]">
                      InstaDM &rarr; Instagram accounts
                    </Link>{" "}
                    and click <strong>Disconnect</strong>. Tokens are erased immediately.
                  </li>
                  <li>
                    To permanently erase your Biolio account and portfolio data, go to{" "}
                    <Link href="/dashboard/settings" className="font-semibold underline text-[#211b29]">
                      Dashboard &rarr; Settings
                    </Link>{" "}
                    and initiate self-serve account closure, or email{" "}
                    <a href="mailto:privacy@biolio.site" className="font-semibold underline text-[#211b29]">
                      privacy@biolio.site
                    </a>.
                  </li>
                </ol>
              </div>
            </div>

            <div className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-6 text-xs text-[#6b606e] space-y-2">
              <p className="font-bold text-[#211b29]">Automated Webhook Endpoints for Meta App Review</p>
              <p>
                Deauthorization callbacks and user data deletion webhooks use HMAC-SHA256{" "}
                <code className="rounded bg-[#f4efe7] px-1.5 py-0.5 text-[#211b29]">signed_request</code>{" "}
                verification and return an idempotent confirmation code linked directly to this page. Disconnecting or closing an account immediately revokes encrypted credentials, scrubs account profile metadata, cancels unsent automation actions, and preserves only completed deletion receipts or in-flight reconciliation safeguards where required. Read the full{" "}
                <Link href="/privacy" className="underline font-semibold text-[#211b29]">
                  Privacy Policy
                </Link>.
              </p>
            </div>
          </div>
        </section>
      </main>

      <MarketingFooter />
    </div>
  );
}
