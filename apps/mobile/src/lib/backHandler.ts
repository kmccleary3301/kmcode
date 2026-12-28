import { useIsFocused } from "@react-navigation/native";
import { use, useEffect, useEffectEvent } from "react";
import { BackHandler } from "react-native";

import { usePaneRole } from "../components/ui/Pane";
import { screensModule } from "../native/screensModule";
import { NativeWorkspaceTabActivityContext } from "../native/v5-workspace-context";

let holds = 0;

/**
 * Keeps the page from being swiped away while Back means something else on it: a menu, a search or
 * a selection to close, or work that must not be lost. Returns the release.
 */
export function holdPageBack() {
  if (holds++ === 0) screensModule?.setPageMotion?.("hold");
  return () => {
    if (--holds === 0) screensModule?.setPageMotion?.("free");
  };
}

/** Runs `onBack` when the reader goes back, and keeps a swipe from taking the page away. */
export function onHardwareBack(onBack: () => boolean) {
  const subscription = BackHandler.addEventListener("hardwareBackPress", onBack);
  const release = holdPageBack();
  return () => {
    subscription.remove();
    release();
  };
}

/** Holds the page while `held`, as `holdPageBack` does. */
export function useHeldPageBack(held: boolean) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the native stack must know before the finger moves
  useEffect(() => (held ? holdPageBack() : undefined), [held]);
}

/**
 * Android hardware back while `active` and the owning screen is focused.
 * Keyed on those alone, not `onBack`: BackHandler calls the newest listener
 * first, so re-registering per render lets a covered screen consume Back.
 */
export function useHardwareBack(active: boolean, onBack: () => boolean) {
  // The sidebar's route stays unfocused under the page beside it.
  const inSidebar = usePaneRole() === "sidebar";
  // A retained tab stays mounted while another tab is shown.
  const tabActive = use(NativeWorkspaceTabActivityContext)?.active ?? true;
  const focused = (useIsFocused() || inSidebar) && tabActive;
  const handleBack = useEffectEvent(onBack);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to BackHandler for the focused screen's lifetime
  useEffect(() => {
    if (!active || !focused) return;
    return onHardwareBack(() => handleBack());
  }, [active, focused]);
}
