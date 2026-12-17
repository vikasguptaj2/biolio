"use client";

import { useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  ArrowRight,
  AlertCircle,
  CheckCircle2,
} from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { resolveBioTemplate } from "@/lib/design-tokens";
import { TemplatePicker } from "@/components/bio/template-picker";
import {
  CREATOR_HANDLE_REGEX,
  useHandleAvailability,
} from "@/components/auth/use-handle-availability";
import { useIsHydrated } from "@/components/auth/use-is-hydrated";

export function OnboardingForm({ name, preferredHandle }: { name: string; preferredHandle: string }) {
  const hydrated = useIsHydrated();
  const searchParams = useSearchParams();

  const [step, setStep] = useState(1);
  const [handle, setHandle] = useState(searchParams?.get("handle") || preferredHandle);
  const { cleanHandle, status: handleStatus } = useHandleAvailability(handle);
  const [displayName, setDisplayName] = useState(searchParams?.get("name") || name);
  const [creatorRole, setCreatorRole] = useState("Creator / Influencer");
  const [selectedTemplate, setSelectedTemplate] = useState(
    () => resolveBioTemplate(searchParams?.get("template")).id
  );

  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleStepOneContinue = () => {
    if (!CREATOR_HANDLE_REGEX.test(cleanHandle)) {
      setErrorMsg("Use 3–30 letters, numbers, underscores or hyphens starting with a letter or number.");
      return;
    }
    if (handleStatus === "taken") {
      setErrorMsg("That handle is already claimed. Choose a different handle to continue.");
      return;
    }
    if (handleStatus === "reserved") {
      setErrorMsg("That handle is reserved by Biolio. Choose a different handle to continue.");
      return;
    }
    if (!displayName.trim() || displayName.trim().length > 100) {
      setErrorMsg("Enter a display name between 1 and 100 characters.");
      return;
    }
    setErrorMsg(null);
    setStep(2);
  };

  const handleCompleteOnboarding = async () => {
    if (loading) return;
    setErrorMsg(null);
    setLoading(true);

    try {
      if (!CREATOR_HANDLE_REGEX.test(cleanHandle)) {
        throw new Error("Use 3–30 letters, numbers, underscores or hyphens. Start with a letter or number.");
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
        code?: string;
        status?: string;
        message?: string;
      }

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

      const result = data as unknown as ProvisionResponse;
      if (result?.ok && result?.status === "existing") {
        window.location.replace("/auth/continue?next=%2Fdashboard");
        return;
      }
      if (!result?.ok && result?.status !== "provisioned") {
        if (["INVALID_HANDLE_FORMAT", "HANDLE_RESERVED", "HANDLE_TAKEN"].includes(result?.code || "")) {
          setStep(1);
        }
        throw new Error(result?.message || "Failed to provision workspace.");
      }

      window.location.replace("/auth/continue?next=%2Fdashboard%2Fbio");
    } catch (err: unknown) {
      setErrorMsg((err as Error).message || "Failed to complete onboarding.");
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col justify-center py-12 px-6 sm:px-12 bg-[#f4efe7] text-[#211b29]">
      <div className="sm:mx-auto sm:w-full sm:max-w-xl text-center mb-8">
        <div className="inline-flex items-center gap-2 rounded-full border border-[#e5dcd1] bg-[#fffdf8] px-3.5 py-1 text-xs font-bold text-[#c45a3a] mb-4">
          Step {step} of 2
        </div>
        <h1 className="font-editorial text-3xl sm:text-4xl font-bold tracking-tight text-[#211b29]">
          {step === 1 && "Confirm your handle & brand identity"}
          {step === 2 && "Choose a portfolio template"}
        </h1>
      </div>

      <div className="sm:mx-auto sm:w-full sm:max-w-xl">
        <div className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-8 shadow-md">
          {errorMsg && (
            <div role="alert" className="mb-6 rounded-lg bg-[#fce8df] p-3 text-xs text-[#c45a3a] flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{errorMsg}</span>
            </div>
          )}

          {step === 1 && (
            <div className="space-y-5">
              <div>
                <label htmlFor="onboarding-handle" className="block text-xs font-bold text-[#211b29] mb-1.5">
                  Public Handle
                </label>
                <div className="flex items-center rounded-lg border border-[#e5dcd1] bg-[#f4efe7] px-3 py-2.5 focus-within:border-[#f36b3f]">
                  <span className="text-xs font-semibold text-[#a99ca7]">
                    /
                  </span>
                  <input
                    id="onboarding-handle"
                    name="handle"
                    type="text"
                    maxLength={30}
                    required
                    placeholder="yourhandle"
                    value={handle}
                    onChange={(e) =>
                      setHandle(e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, ""))
                    }
                    className="w-full bg-transparent text-xs font-bold text-[#211b29] focus:outline-none"
                  />
                </div>
                {handleStatus === "available" ? (
                  <p className="mt-1.5 inline-flex items-center gap-1 text-[11px] font-medium text-[#277a67]">
                    <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                    @{cleanHandle} is available.
                  </p>
                ) : handleStatus === "taken" || handleStatus === "reserved" || handleStatus === "invalid" ? (
                  <p className="mt-1.5 text-[11px] font-medium text-[#c45a3a]">
                    {handleStatus === "taken" && `@${cleanHandle} is already taken.`}
                    {handleStatus === "reserved" && `@${cleanHandle} is reserved by Biolio.`}
                    {handleStatus === "invalid" && "Use 3–30 characters (a–z, 0–9, _, -) starting with a letter or number."}
                  </p>
                ) : (
                  <p className="mt-1.5 text-[11px] text-[#7c727e]">
                    {handleStatus === "checking"
                      ? "Checking availability..."
                      : "This becomes your public address when you publish your portfolio."}
                  </p>
                )}
              </div>

              <div>
                <label htmlFor="onboarding-display-name" className="block text-xs font-bold text-[#211b29] mb-1.5">
                  Display / Brand Name
                </label>
                <input
                  id="onboarding-display-name"
                  name="displayName"
                  type="text"
                  required
                  maxLength={100}
                  placeholder="Elena Vance"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  className="w-full rounded-lg border border-[#e5dcd1] bg-[#f4efe7] px-3.5 py-2.5 text-xs text-[#211b29] focus:outline-none focus:border-[#f36b3f]"
                />
              </div>

              <div>
                <label htmlFor="onboarding-creator-role" className="block text-xs font-bold text-[#211b29] mb-1.5">
                  Creator Role
                </label>
                <select
                  id="onboarding-creator-role"
                  name="creatorRole"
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
                  disabled={!hydrated}
                  onClick={handleStepOneContinue}
                  className="inline-flex items-center gap-2 rounded-lg bg-[#211b29] px-5 py-2.5 text-xs font-bold text-white hover:bg-[#3a3040] transition-colors cursor-pointer"
                >
                  Choose a template
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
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
                  className="text-xs font-bold text-[#7c727e] hover:text-[#211b29] cursor-pointer"
                >
                  &larr; Back
                </button>
                <button
                  type="button"
                  disabled={!hydrated || loading}
                  onClick={handleCompleteOnboarding}
                  className="inline-flex items-center gap-2 rounded-lg bg-[#f36b3f] px-6 py-3 text-xs font-bold text-white shadow-md hover:bg-[#ee7048] disabled:opacity-50 transition-all cursor-pointer"
                >
                  {loading ? (
                    "Creating your portfolio…"
                  ) : (
                    <>
                      Create private portfolio
                      <ArrowRight className="h-4 w-4" aria-hidden="true" />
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
