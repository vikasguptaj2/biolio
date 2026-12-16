import { Suspense } from "react";
import Link from "next/link";
import { connection } from "next/server";
import { AlertCircle, ShieldAlert, Users } from "lucide-react";
import { InvitationAcceptCard } from "@/components/instadm/invitation-accept-card";
import { previewInvitationByToken } from "@/lib/server/instadm/invitations";
import { getSessionContext } from "@/lib/supabase/server";

export const instant = false;

async function InviteGate({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  await connection();
  const [{ token }, ctx] = await Promise.all([params, getSessionContext()]);
  const preview = await previewInvitationByToken(token);
  const invitePath = `/invite/${encodeURIComponent(token)}`;

  return (
    <main className="min-h-screen flex flex-col justify-center bg-[#f4efe7] px-6 py-12 text-[#211b29]">
      <div className="mx-auto w-full max-w-md rounded-3xl border border-[#e5dcd1] bg-[#fffdf8] p-8 shadow-xl space-y-6">
        <div className="text-center space-y-2">
          <Link href="/" className="inline-flex items-center gap-2 mb-2">
            <span className="font-display text-2xl font-extrabold tracking-tight text-[#211b29]">
              Biolio<span className="text-[#f36b3f]">.</span>
            </span>
          </Link>
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[#f36b3f]/15 text-[#d44d22]">
            <Users className="h-6 w-6" aria-hidden="true" />
          </div>
          <h1 className="font-display text-2xl font-extrabold tracking-tight">
            Workspace Invitation
          </h1>
        </div>

        {!preview.valid ? (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-xl border border-[#f5c2c7] bg-[#f8d7da] p-4 text-xs text-[#842029]"
          >
            <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
            <div>
              <p className="font-bold">{preview.reasonMessage}</p>
              <p className="mt-1">
                Ask your workspace administrator for a fresh invitation link if you still need access.
              </p>
            </div>
          </div>
        ) : (
          <>
            <div className="rounded-2xl border border-[#e5dcd1] bg-[#fbf8f2] p-4 space-y-1.5 text-xs">
              <p className="text-[#6b606e]">You were invited to join:</p>
              <p className="text-base font-bold text-[#211b29]">
                {preview.workspaceName}
              </p>
              <p className="text-[#4b4351]">
                Role: <strong>{preview.displayRole}</strong> &middot; Invited email:{" "}
                <strong className="font-mono">{preview.email}</strong>
              </p>
              {preview.expiresAt && (
                <p className="text-[11px] text-[#7c727e]">
                  Expires {new Date(preview.expiresAt).toLocaleString()}
                </p>
              )}
            </div>

            {ctx.authState === "anonymous" || !ctx.user ? (
              <div className="space-y-3 text-center">
                <p className="text-xs text-[#6b606e]">
                  Sign in or create a verified Biolio account using{" "}
                  <strong className="text-[#211b29]">{preview.email}</strong> to accept this invite.
                </p>
                <div className="grid gap-2.5">
                  <Link
                    href={`/signin?next=${encodeURIComponent(invitePath)}`}
                    className="inline-flex w-full items-center justify-center rounded-xl bg-[#f36b3f] px-5 py-3 text-sm font-bold text-white hover:bg-[#e25c30]"
                  >
                    Sign in to accept
                  </Link>
                  <Link
                    href={`/signup?next=${encodeURIComponent(invitePath)}`}
                    className="inline-flex w-full items-center justify-center rounded-xl border border-[#d6ccbe] bg-white px-5 py-3 text-sm font-bold text-[#211b29] hover:bg-[#f5ede2]"
                  >
                    Create new Biolio account
                  </Link>
                </div>
              </div>
            ) : ctx.authState === "unverified" || !ctx.user.email_confirmed_at ? (
              <div role="alert" className="space-y-3 rounded-xl border border-[#ffecb5] bg-[#fff3cd] p-4 text-xs text-[#664d03]">
                <p className="font-bold">Confirm your email first</p>
                <p>Click the activation email sent to {ctx.user.email} before accepting this workspace invite.</p>
                <Link
                  href={`/signin?error=unverified&next=${encodeURIComponent(invitePath)}`}
                  className="inline-block font-bold underline"
                >
                  Open confirmation page &rarr;
                </Link>
              </div>
            ) : ctx.mfaRequired ? (
              <div className="space-y-3 text-center">
                <p className="text-xs text-[#6b606e]">
                  Complete two-factor verification before joining this workspace.
                </p>
                <Link
                  href={`/auth/mfa?next=${encodeURIComponent(invitePath)}`}
                  className="inline-flex w-full items-center justify-center rounded-xl bg-[#211b29] px-5 py-3 text-sm font-bold text-white"
                >
                  Verify 2FA &amp; continue
                </Link>
              </div>
            ) : (ctx.user.email || "").trim().toLowerCase() !==
              (preview.email || "").trim().toLowerCase() ? (
              <div role="alert" className="space-y-3 rounded-xl border border-[#f5c2c7] bg-[#f8d7da] p-4 text-xs text-[#842029]">
                <div className="flex items-start gap-2">
                  <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <div>
                    <p className="font-bold">Signed-in email does not match invitation</p>
                    <p className="mt-1">
                      This invitation belongs to <strong>{preview.email}</strong>, but you are currently signed in as{" "}
                      <strong>{ctx.user.email}</strong>.
                    </p>
                  </div>
                </div>
                <form action="/auth/signout" method="post">
                  <button
                    type="submit"
                    className="rounded-lg bg-[#842029] px-3 py-2 text-xs font-bold text-white cursor-pointer"
                  >
                    Sign out &amp; switch account
                  </button>
                </form>
              </div>
            ) : (
              <InvitationAcceptCard
                token={token}
                workspaceName={preview.workspaceName || "Team workspace"}
                displayRole={preview.displayRole || "Member"}
              />
            )}
          </>
        )}
      </div>
    </main>
  );
}

export default function AcceptInvitePage(props: {
  params: Promise<{ token: string }>;
}) {
  return (
    <Suspense fallback={<main className="min-h-screen bg-[#f4efe7] p-8" aria-busy="true">Inspecting invitation…</main>}>
      <InviteGate {...props} />
    </Suspense>
  );
}
