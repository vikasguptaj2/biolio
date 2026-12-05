"use client";

import { useState, type ReactNode } from "react";
import { Eye, EyeOff, Lock } from "lucide-react";

interface PasswordFieldProps {
  id: string;
  name: string;
  label: string;
  labelRight?: ReactNode;
  value: string;
  onChange: (value: string) => void;
  autoComplete?: string;
  placeholder?: string;
  required?: boolean;
  minLength?: number;
  maxLength?: number;
  disabled?: boolean;
  describedBy?: string;
  className?: string;
  labelClassName?: string;
}

export function PasswordField({
  id,
  name,
  label,
  labelRight,
  value,
  onChange,
  autoComplete = "current-password",
  placeholder = "••••••••••••",
  required = true,
  minLength,
  maxLength = 128,
  disabled = false,
  describedBy,
  className,
  labelClassName,
}: PasswordFieldProps) {
  const [visible, setVisible] = useState(false);

  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <label
          htmlFor={id}
          className={
            labelClassName ||
            "block text-xs font-bold uppercase tracking-wider text-[#4b4351]"
          }
        >
          {label}
        </label>
        {labelRight}
      </div>
      <div className="relative flex items-center">
        <Lock className="pointer-events-none absolute left-3.5 h-4 w-4 text-[#9e93a4]" aria-hidden="true" />
        <input
          id={id}
          name={name}
          type={visible ? "text" : "password"}
          required={required}
          minLength={minLength}
          maxLength={maxLength}
          disabled={disabled}
          autoComplete={autoComplete}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          aria-describedby={describedBy}
          className={
            className ||
            "w-full rounded-xl border border-[#e5dcd1] bg-[#fbf8f2] pl-10 pr-11 py-2.5 text-sm font-medium text-[#211b29] placeholder:text-[#9e93a4] focus:border-[#f36b3f] focus:outline-none disabled:opacity-60"
          }
        />
        <button
          type="button"
          onClick={() => setVisible((prev) => !prev)}
          disabled={disabled}
          aria-label={visible ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}
          aria-pressed={visible}
          className="absolute right-2.5 inline-flex h-7 w-7 items-center justify-center rounded-lg text-[#7c727e] hover:bg-[#efe7dc] hover:text-[#211b29] focus-visible:outline-2 focus-visible:outline-[#f36b3f] cursor-pointer"
        >
          {visible ? <EyeOff className="h-4 w-4" aria-hidden="true" /> : <Eye className="h-4 w-4" aria-hidden="true" />}
        </button>
      </div>
    </div>
  );
}
