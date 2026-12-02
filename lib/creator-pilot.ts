/** Feature availability for the free portfolio release. */
export const CREATOR_PILOT = { automationPaused: true, salesPaused: true } as const;

export function pausedFeature(feature: "automation" | "sales") {
  const message = feature === "automation"
    ? "Instagram automation is paused."
    : "The portfolio pilot is free. New billing transactions are paused.";
  return Response.json({ error: { code: "FEATURE_PAUSED", message } }, {
    status: 409, headers: { "Cache-Control": "no-store" },
  });
}
