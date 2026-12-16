import { resolveBioTemplate } from "./design-tokens";
import { creatorDestinationCore, sanitizeNextPath } from "./creator-next-path";

export { sanitizeNextPath };

export function creatorDestination(safeNext: string, hasWorkspace: boolean): string {
  return creatorDestinationCore(
    safeNext,
    hasWorkspace,
    (requested) => resolveBioTemplate(requested).id
  );
}
