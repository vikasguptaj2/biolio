"use client";

import { CheckCircle2, Circle } from "lucide-react";
import { validatePasswordPolicy } from "@/lib/password-policy";

export function PasswordRequirements({
  password,
  email,
  id,
}: {
  password: string;
  email?: string | null;
  id?: string;
}) {
  const result = validatePasswordPolicy(password, { email });
  const hasValue = password.length > 0;

  const badgeLabel =
    result.strength === "strong"
      ? "Strong"
      : result.strength === "fair"
        ? "Good"
        : "Weak";
  const badgeClasses =
    result.strength === "strong"
      ? "bg-[#e4f1eb] text-[#277a67]"
      : result.strength === "fair"
        ? "bg-[#f8efd9] text-[#997027]"
        : "bg-[#fce8df] text-[#9f3f21]";

  const rules = [
    { label: "8–128 characters", met: result.checks.minLength && result.checks.maxLength },
    { label: "At least one letter and one number", met: result.checks.hasLetter && result.checks.hasNumber },
    { label: "Not a common word or your email", met: hasValue && result.checks.notTrivial },
  ];

  return (
    <div id={id} className="mt-2 rounded-xl border border-[#eee6dc] bg-[#fffdf8] px-3 py-2.5 text-[11px] text-[#6b606e]">
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <span className="font-semibold text-[#4b4351]">Password requirements</span>
        {hasValue && (
          <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${badgeClasses}`}>
            {badgeLabel}
          </span>
        )}
      </div>
      <ul className="space-y-1">
        {rules.map((rule) => (
          <li key={rule.label} className="flex items-center gap-1.5">
            {rule.met ? (
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#277a67]" aria-hidden="true" />
            ) : (
              <Circle className="h-3.5 w-3.5 shrink-0 text-[#b7aab8]" aria-hidden="true" />
            )}
            <span className={rule.met ? "text-[#277a67] font-medium" : ""}>{rule.label}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
