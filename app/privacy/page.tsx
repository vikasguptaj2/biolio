import Link from "next/link";
import { MarketingHeader } from "@/components/marketing/header";
import { MarketingFooter } from "@/components/marketing/footer";
import { ShieldCheck, Lock, EyeOff, Clock } from "lucide-react";

export const metadata = {
  title: "Privacy Policy | Biolio",
  description:
    "How Biolio protects creator data, visitor privacy, and uploaded portfolio media in accordance with the Digital Personal Data Protection (DPDP) Act.",
};

export default function PrivacyPolicyPage() {
  return (
    <div className="min-h-screen flex flex-col bg-[#fbf8f2] text-[#211b29]">
      <MarketingHeader />

      <main className="flex-1">
        {/* Hero */}
        <section className="bg-[#f2eae1] py-16 border-b border-[#e5dcd1]">
          <div className="mx-auto max-w-4xl px-6">
            <div className="inline-flex items-center gap-2 rounded-full bg-[#f36b3f]/10 px-3 py-1 text-[11px] font-bold uppercase tracking-widest text-[#d44d22] mb-4">
              <ShieldCheck className="h-3.5 w-3.5" />
              Privacy & Data Governance
            </div>
            <h1 className="font-editorial text-4xl sm:text-5xl font-semibold tracking-tight text-[#271f2b]">
              Privacy Policy
            </h1>
            <p className="mt-4 text-sm sm:text-base text-[#776d79] leading-relaxed">
              Last updated: December 18, 2026 &bull; Effective immediately for all Biolio users, visitors, and connected accounts.
            </p>
          </div>
        </section>

        {/* Content */}
        <section className="py-16">
          <div className="mx-auto max-w-4xl px-6 space-y-12 text-sm leading-relaxed text-[#4b4351]">
            {/* Core Commitments */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-6">
              <div className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-6 shadow-sm">
                <div className="h-9 w-9 rounded-xl bg-[#e5f3ed] text-[#25856e] flex items-center justify-center mb-3">
                  <EyeOff className="h-5 w-5" />
                </div>
                <h3 className="font-bold text-[#211b29] text-base mb-1">Zero Tracking Cookies</h3>
                <p className="text-xs text-[#7c727e]">
                  Public creator bio pages operate completely cookie-free. Visitor analytics are anonymized using one-way daily salted hashes.
                </p>
              </div>

              <div className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-6 shadow-sm">
                <div className="h-9 w-9 rounded-xl bg-[#f2ecfc] text-[#6b47c8] flex items-center justify-center mb-3">
                  <Lock className="h-5 w-5" />
                </div>
                <h3 className="font-bold text-[#211b29] text-base mb-1">Private Until Published</h3>
                <p className="text-xs text-[#7c727e]">
                  Draft websites and uploaded media remain workspace-scoped and access-checked until you choose to publish.
                </p>
              </div>

              <div className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-6 shadow-sm">
                <div className="h-9 w-9 rounded-xl bg-[#fff2d8] text-[#ad7826] flex items-center justify-center mb-3">
                  <Clock className="h-5 w-5" />
                </div>
                <h3 className="font-bold text-[#211b29] text-base mb-1">Bounded Retention</h3>
                <p className="text-xs text-[#7c727e]">
                  Raw analytics events are purged automatically after 90 days, and creators can export or close their workspace at any time.
                </p>
              </div>
            </div>

            {/* Section 1 */}
            <div className="space-y-4">
              <h2 className="font-display text-xl font-bold text-[#211b29]">
                1. Information We Collect
              </h2>
              <p>
                Biolio Technologies Inc. (&ldquo;Biolio&rdquo;, &ldquo;we&rdquo;, &ldquo;us&rdquo;) collects minimal personal information necessary to deliver creator portfolio websites, journals, media hosting, and visitor inquiry management:
              </p>
              <ul className="list-disc pl-5 space-y-2 text-xs sm:text-sm">
                <li>
                  <strong className="text-[#211b29]">Creator Account Information:</strong> Full name, email address, password hash (scrypt) or Google OAuth profile identifiers when you register a workspace.
                </li>
                <li>
                  <strong className="text-[#211b29]">Workspace &amp; Studio Content:</strong> Custom handle, display name, biography, profile avatar, links, portfolio gallery images, journal articles, and visitor inquiry inbox messages.
                </li>
                <li>
                  <strong className="text-[#211b29]">Paused Optional Integrations:</strong> Instagram DM automation features are currently paused during the Biolio Bio pilot and are not actively collecting commenter data for new creator workspaces.
                </li>
                <li>
                  <strong className="text-[#211b29]">Historical Payment Records:</strong> Biolio Bio is free during the creator pilot. Any prior Razorpay payment identifiers, plan tiers, and receipt summaries remain securely isolated for statutory accounting.
                </li>
              </ul>
            </div>

            {/* Section 2 */}
            <div className="space-y-4">
              <h2 className="font-display text-xl font-bold text-[#211b29]">
                2. Privacy-Preserving Bio Analytics
              </h2>
              <p>
                Public bio pages (<code className="bg-[#f4efe7] px-1.5 py-0.5 rounded text-xs">biolio.site/[handle]</code>) respect visitor privacy:
              </p>
              <ul className="list-disc pl-5 space-y-2 text-xs sm:text-sm">
                <li>We do not place tracking cookies or third-party advertising pixels on creator pages.</li>
                <li>
                  Visitor IP addresses and User-Agent headers are salted with a rotating daily salt and converted to a one-way HMAC-SHA256 hash. The raw IP address is discarded immediately in memory.
                </li>
                <li>
                  Daily hashes cannot be linked across multiple days or reverse-engineered to identify individuals.
                </li>
              </ul>
            </div>

            {/* Section 3 */}
            <div className="space-y-4">
              <h2 className="font-display text-xl font-bold text-[#211b29]">
                3. Authenticated Portfolio Media &amp; Paused Integrations
              </h2>
              <p>
                Images uploaded to Biolio Bio are stored using authenticated delivery on Cloudinary and served strictly through access-checked application endpoints (<code className="bg-[#f4efe7] px-1.5 py-0.5 rounded text-xs">/api/media/assets/[id]</code>).
              </p>
              <ul className="list-disc pl-5 space-y-2 text-xs sm:text-sm">
                <li>
                  Public visitors can view only images included in your currently published portfolio snapshot. Unpublishing your website or removing an unused image revokes public access immediately.
                </li>
                <li>
                  <strong className="text-[#211b29]">Purpose-Isolated Media Storage:</strong> BioLink portfolio images (<code className="bg-[#f4efe7] px-1.5 py-0.5 rounded text-xs">biolio/workspaces/&lt;id&gt;/&lt;purpose&gt;</code>) and InstaDM assets (<code className="bg-[#f4efe7] px-1.5 py-0.5 rounded text-xs">biolio/workspaces/&lt;id&gt;/instadm/&lt;purpose&gt;</code>) are strictly isolated with dedicated upload reservations and automatic cleanup of expired unfinalized uploads.
                </li>
                <li>
                  <strong className="text-[#211b29]">Bounded Retention &amp; Operational Alerts:</strong> Optional live Instagram integrations remain paused during pilot; webhook event payloads, completed queue rows, tracked link analytics, and notification deduplication hashes (SHA-256 without plaintext recipient logs) are automatically purged on bounded 30-to-90-day schedules, while statutory uncertain-delivery audit entries are safely retained for reconciliation.
                </li>
                <li>
                  We never sell creator content, visitor messages, or analytics data to third parties or train external models on private drafts.
                </li>
              </ul>
            </div>

            {/* Section 4 */}
            <div className="space-y-4">
              <h2 className="font-display text-xl font-bold text-[#211b29]">
                4. Data Export &amp; Account Closure
              </h2>
              <p>
                You may export your workspace archive or permanently close your Biolio account at any time:
              </p>
              <ul className="list-disc pl-5 space-y-2 text-xs sm:text-sm">
                <li>
                  <strong className="text-[#211b29]">Portable JSON Export:</strong> Visit <Link href="/dashboard/settings" className="text-[#f36b3f] underline">Dashboard &rarr; Settings</Link> to download a complete JSON archive of your profile, portfolio content, articles, inquiries, InstaDM workspace resources, and historical billing summary.
                </li>
                <li>
                  <strong className="text-[#211b29]">Operational Notification Opt-Out:</strong> Configure alert categories and email language (<code className="bg-[#f4efe7] px-1.5 py-0.5 rounded text-xs">EN</code> / <code className="bg-[#f4efe7] px-1.5 py-0.5 rounded text-xs">ES</code>) per workspace inside Biolio&apos;s workspace settings, or manage your creator account via <Link href="/dashboard/settings" className="text-[#f36b3f] underline">Dashboard &rarr; Settings</Link>.
                </li>
                <li>
                  <strong className="text-[#211b29]">Full Account Closure:</strong> Initiate immediate workspace closure in Account Settings or email our Data Protection Officer at <a href="mailto:privacy@biolio.site" className="text-[#f36b3f] underline">privacy@biolio.site</a>. Closure unpublishes your public portfolio, revokes stored integration credentials, and anonymizes personal profile identifiers while preserving statutory audit and ledger records where required by law.
                </li>
              </ul>
            </div>

            {/* Section 5 */}
            <div className="space-y-4">
              <h2 className="font-display text-xl font-bold text-[#211b29]">
                5. Grievance Officer &amp; Inquiries
              </h2>
              <p>
                In compliance with the Information Technology Act, 2000 and the Digital Personal Data Protection Act, the details of our Grievance Officer are:
              </p>
              <div className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-5 text-xs space-y-1.5">
                <div className="font-bold text-[#211b29]">Grievance Officer: Vikas Gupta</div>
                <div>Biolio Technologies Inc.</div>
                <div>Email: <a href="mailto:grievance@biolio.site" className="text-[#f36b3f] underline">grievance@biolio.site</a> / <a href="mailto:support@biolio.site" className="text-[#f36b3f] underline">support@biolio.site</a></div>
                <div>Response SLA: Acknowledged within 24 hours, resolved within 15 working days.</div>
              </div>
            </div>
          </div>
        </section>
      </main>

      <MarketingFooter />
    </div>
  );
}

