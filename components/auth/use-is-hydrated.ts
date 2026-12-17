"use client";

import { useSyncExternalStore } from "react";

const emptySubscribe = () => () => {};

/**
 * Returns false on SSR and initial hydration pass, then true once client
 * event listeners are active so interactive controls never drop early clicks.
 */
export function useIsHydrated(): boolean {
  return useSyncExternalStore<boolean>(
    emptySubscribe,
    () => true,
    () => false
  );
}
