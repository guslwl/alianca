import { useSyncExternalStore } from "react";

const subscribe = () => () => {};
// Native submissions cannot use the JSON endpoints before React takes over.
export function useHydrated() {
  return useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
}
