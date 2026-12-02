export type PlanScope = "free" | "bio_only" | "automation_only" | "bundle";
export type PlanTier = "free" | "creator" | "pro" | "enterprise";

export interface EvaluatedWorkspaceEntitlements {
  activePlanId: string;
  activePlanLabel: string;
  activeScope: PlanScope;
  scope: PlanScope; // alias for activeScope
  
  // Product Lock Flags (Enterprise Matrix)
  isBioProductLocked: boolean;
  isAutomationProductLocked: boolean;
  bioLockReason?: string;
  automationLockReason?: string;
  bioState?: string;
  igState?: string;

  // Bio Studio Tier & Limits
  bioTier: PlanTier;
  bioMaxLinks: number | null; // null = unlimited
  bioMaxGalleryItems: number | null;
  bioMaxBlogPosts: number | null; // null = unlimited, 0 = locked
  canRemoveBranding: boolean;
  canRemoveBiolioBranding: boolean;
  canUseBlogPublishing: boolean;
  canExportAnalytics: boolean;
  canUseCustomThemes: boolean;

  // Instagram Automation Tier & Limits
  igTier: PlanTier;
  automationMaxActiveRules: number | null; // null = unlimited, 0 = locked
  automationMonthlyActionQuota: number;
  automationMonthlyActionsUsed: number;
  automationQuotaPercent: number;
  canUsePublicCommentReplies: boolean;
  logRetentionDays: number;
}

/** Commercial records remain available to finance. Pilot access is granted to active workspaces. */
export function evaluateWorkspaceEntitlements(
  rawEnt?: Record<string, unknown> | null,
  intendedModules?: string[] | null
): EvaluatedWorkspaceEntitlements {
  // Keep the existing call signature for workspace and billing readers.
  void intendedModules;
  const ent = rawEnt || {};
  const branding = ent.bio_remove_branding === true;
  return {
    activePlanId: "creator_pilot", activePlanLabel: "Free portfolio pilot",
    activeScope: "free", scope: "free",
    isBioProductLocked: false, isAutomationProductLocked: true,
    automationLockReason: "Instagram automation is paused.",
    bioState: "starter", igState: "locked", bioTier: "free", igTier: "free",
    bioMaxLinks: null, bioMaxGalleryItems: null, bioMaxBlogPosts: null,
    canUseBlogPublishing: true, canUseCustomThemes: true, canExportAnalytics: true,
    canRemoveBranding: branding, canRemoveBiolioBranding: branding,
    automationMaxActiveRules: 0, automationMonthlyActionQuota: 0,
    automationMonthlyActionsUsed: 0, automationQuotaPercent: 0,
    canUsePublicCommentReplies: false, logRetentionDays: 7,
  };
}
