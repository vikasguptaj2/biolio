"use client";

import { useState, useEffect, Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  ArrowRight,
  AlertCircle,
} from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { resolveBioTemplate } from "@/lib/design-tokens";
import { TemplatePicker } from "@/components/bio/template-picker";

function OnboardingContent() {
  const router = useRouter();
  const searchParams = useSearchParams();

  const [step, setStep] = useState(1);
  const [handle, setHandle] = useState(searchParams?.get("handle") || "");
  const [displayName, setDisplayName] = useState(searchParams?.get("name") || "");
  const [creatorRole, setCreatorRole] = useState("Creator / Influencer");
  const [selectedTemplate, setSelectedTemplate] = useState(
    () => resolveBioTemplate(searchParams?.get("template")).id
  );

  const [loading, setLoading] = useState(false);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    async function verifyUser() {
      const supabase = createClient();
      const {
        data: { user },
      } = await supabase.auth.getUser();

      if (!user) {
        router.replace(`/signin?next=${encodeURIComponent(window.location.pathname + window.location.search)}`);
        return;
      }

      if (!displayName && user.user_metadata?.full_name) {
        setDisplayName(user.user_metadata.full_name);
      }
      if (!handle && user.user_metadata?.preferred_handle) {
        setHandle(user.user_metadata.preferred_handle);
      }
      setCheckingAuth(false);
    }
    verifyUser();
  }, [router, displayName, handle]);

  const handleCompleteOnboarding = async () => {
    setErrorMsg(null);
    setLoading(true);

    try {
      const cleanHandle = handle.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "");
      if (!cleanHandle || cleanHandle.length < 3) {
        throw new Error("Handle must be at least 3 characters long.");
      }
      if (!displayName.trim()) {
        throw new Error("Please enter your display name.");
      }

      const supabase = createClient();

      interface ProvisionResponse {
        ok: boolean;
        workspace_id?: string;
        bio_profile_id?: string;
        handle?: string;
        message?: string;
      }

      // Call our atomic PostgreSQL RPC to claim handle and provision workspace
      const { data, error } = await supabase.rpc(
        "provision_bio_workspace",
        {
          p_handle: cleanHandle,
          p_display_name: displayName.trim(),
          p_creator_role: creatorRole,
          p_template_id: selectedTemplate,
        }
      );

      if (error) throw error;

      const result = data as unknown as (ProvisionResponse & { status?: string });
      if (!result?.ok && result?.status !== "provisioned") {
        throw new Error(result?.message || "Failed to provision workspace.");
      }

      router.push("/dashboard/bio");
      router.refresh();
    } catch (err: unknown) {
      setErrorMsg((err as Error).message || "Failed to complete onboarding.");
      setLoading(false);
    }
  };

  if (checkingAuth) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#f4efe7] text-[#211b29]">
        <div className="flex items-center gap-3 text-sm font-semibold text-[#7c727e]">
          <span className="h-4 w-4 rounded-full border-2 border-[#f36b3f] border-t-transparent animate-spin" />
          Verifying creator session...
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex flex-col justify-center py-12 px-6 sm:px-12 bg-[#f4efe7] text-[#211b29]">
      <div className="sm:mx-auto sm:w-full sm:max-w-xl text-center mb-8">
        <div className="inline-flex items-center gap-2 rounded-full border border-[#e5dcd1] bg-[#fffdf8] px-3.5 py-1 text-xs font-bold text-[#c45a3a] mb-4">
          Step {step} of 2
        </div>
        <h2 className="font-editorial text-3xl sm:text-4xl font-bold tracking-tight text-[#211b29]">
          {step === 1 && "Confirm your handle & brand identity"}
          {step === 2 && "Choose a portfolio template"}
        </h2>
      </div>

      <div className="sm:mx-auto sm:w-full sm:max-w-xl">
        <div className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-8 shadow-md">
          {errorMsg && (
            <div className="mb-6 rounded-lg bg-[#fce8df] p-3 text-xs text-[#c45a3a] flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* STEP 1: Handle & Name */}
          {step === 1 && (
            <div className="space-y-5">
              <div>
                <label className="block text-xs font-bold text-[#211b29] mb-1.5">
                  Public Handle
                </label>
                <div className="flex items-center rounded-lg border border-[#e5dcd1] bg-[#f4efe7] px-3 py-2.5">
                  <span className="text-xs font-semibold text-[#a99ca7]">
                    biolio.site/
                  </span>
                  <input
                    type="text"
                    required
                    placeholder="yourhandle"
                    value={handle}
                    onChange={(e) => setHandle(e.target.value)}
                    className="w-full bg-transparent text-xs font-bold text-[#211b29] focus:outline-none"
                  />
                </div>
                <p className="mt-1.5 text-[11px] text-[#7c727e]">
                  This forms your permanent bio link URL. You can also connect a custom domain later.
                </p>
              </div>

              <div>
                <label className="block text-xs font-bold text-[#211b29] mb-1.5">
                  Display / Brand Name
                </label>
                <input
                  type="text"
                  required
                  placeholder="Elena Vance"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  className="w-full rounded-lg border border-[#e5dcd1] bg-[#f4efe7] px-3.5 py-2.5 text-xs text-[#211b29] focus:outline-none focus:border-[#f36b3f]"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-[#211b29] mb-1.5">
                  Creator Role
                </label>
                <select
                  value={creatorRole}
                  onChange={(e) => setCreatorRole(e.target.value)}
                  className="w-full rounded-lg border border-[#e5dcd1] bg-[#f4efe7] px-3.5 py-2.5 text-xs text-[#211b29] focus:outline-none focus:border-[#f36b3f]"
                >
                  <option value="Creator / Influencer">Creator / Influencer</option>
                  <option value="Fashion / Model / Stylist">Fashion / Model / Stylist</option>
                  <option value="Photographer / Artist">Photographer / Artist</option>
                  <option value="Writer / Journalist">Writer / Journalist</option>
                  <option value="Culinary / Hospitality">Culinary / Hospitality</option>
                  <option value="Brand / E-commerce">Brand / E-commerce</option>
                  <option value="Agency / Management">Agency / Management</option>
                </select>
              </div>

              <div className="pt-4 flex justify-end">
                <button
                  type="button"
                  onClick={() => {
                    if (!handle.trim() || !displayName.trim()) {
                      setErrorMsg("Please fill in both your handle and brand name.");
                      return;
                    }
                    setErrorMsg(null);
                    setStep(2);
                  }}
                  className="inline-flex items-center gap-2 rounded-lg bg-[#211b29] px-5 py-2.5 text-xs font-bold text-white hover:bg-[#3a3040] transition-colors"
                >
                  Choose a template
                  <ArrowRight className="h-4 w-4" />
                </button>
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="space-y-5">
              <p className="text-sm text-[#6b606e]">Choose a design for your first draft. You can switch it anytime in your studio.</p>
              <TemplatePicker value={selectedTemplate} onChange={setSelectedTemplate} />

              <div className="pt-6 border-t border-[#eee6dc] flex justify-between items-center">
                <button
                  type="button"
                  onClick={() => setStep(1)}
                  className="text-xs font-bold text-[#7c727e] hover:text-[#211b29]"
                >
                  &larr; Back
                </button>
                <button
                  type="button"
                  disabled={loading}
                  onClick={handleCompleteOnboarding}
                  className="inline-flex items-center gap-2 rounded-lg bg-[#f36b3f] px-6 py-3 text-xs font-bold text-white shadow-md hover:bg-[#ee7048] disabled:opacity-50 transition-all"
                >
                  {loading ? (
                    "Provisioning Workspace..."
                  ) : (
                    <>
                      Launch Biolio Workspace
                      <ArrowRight className="h-4 w-4" />
                    </>
                  )}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default function OnboardingPage() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-[#f4efe7]" />}>
      <OnboardingContent />
    </Suspense>
  );
}

