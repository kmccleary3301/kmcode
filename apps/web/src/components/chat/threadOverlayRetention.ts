/** Thread-owned overlays register here so route changes can close them without importing UI. */
const retainers: Array<(threadKey: string | null) => void> = [];

export function registerThreadOverlay(retain: (threadKey: string | null) => void): void {
  retainers.push(retain);
}

export function retainThreadOverlaysForThread(threadKey: string | null): void {
  for (const retain of retainers) retain(threadKey);
}
