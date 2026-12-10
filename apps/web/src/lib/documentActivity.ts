export interface DocumentActivity {
  readonly visible: boolean;
  readonly focused: boolean;
}

const ALWAYS_ACTIVE: DocumentActivity = { visible: true, focused: true };

type ActivityStore = {
  snapshot: DocumentActivity;
  listeners: Set<() => void>;
  removeListeners: (() => void) | null;
};

const activityByWindow = new WeakMap<Window, ActivityStore>();

function defaultOwnerWindow(): Window | null {
  return typeof window === "undefined" ? null : window;
}

function getStore(ownerWindow: Window): ActivityStore {
  let store = activityByWindow.get(ownerWindow);
  if (!store) {
    store = { snapshot: ALWAYS_ACTIVE, listeners: new Set(), removeListeners: null };
    activityByWindow.set(ownerWindow, store);
  }
  return store;
}

function readActivity(ownerWindow: Window, previous: DocumentActivity): DocumentActivity {
  const document = ownerWindow.document;
  const visible = document.visibilityState === "visible";
  const focused = document.hasFocus();
  return previous.visible === visible && previous.focused === focused
    ? previous
    : { visible, focused };
}

/** Whether the user is looking at this window: the tab is visible and the window has focus. */
export function getDocumentActivity(
  ownerWindow: Window | null = defaultOwnerWindow(),
): DocumentActivity {
  if (!ownerWindow) return ALWAYS_ACTIVE;
  const store = getStore(ownerWindow);
  // Without listeners the cached snapshot is not kept current.
  if (store.listeners.size === 0) store.snapshot = readActivity(ownerWindow, store.snapshot);
  return store.snapshot;
}

/** One visibilitychange/focus/blur listener set shared by every subscriber in a window. */
export function subscribeDocumentActivity(
  listener: () => void,
  ownerWindow: Window | null = defaultOwnerWindow(),
): () => void {
  if (!ownerWindow) return () => {};
  const store = getStore(ownerWindow);
  if (store.listeners.size === 0) {
    store.snapshot = readActivity(ownerWindow, store.snapshot);
    const document = ownerWindow.document;
    const handleActivityEvent = () => {
      const next = readActivity(ownerWindow, store.snapshot);
      if (next === store.snapshot) return;
      store.snapshot = next;
      for (const subscriber of store.listeners) subscriber();
    };
    document.addEventListener("visibilitychange", handleActivityEvent);
    ownerWindow.addEventListener("focus", handleActivityEvent);
    ownerWindow.addEventListener("blur", handleActivityEvent);
    store.removeListeners = () => {
      document.removeEventListener("visibilitychange", handleActivityEvent);
      ownerWindow.removeEventListener("focus", handleActivityEvent);
      ownerWindow.removeEventListener("blur", handleActivityEvent);
    };
  }
  store.listeners.add(listener);
  return () => {
    if (!store.listeners.delete(listener) || store.listeners.size > 0) return;
    store.removeListeners?.();
    store.removeListeners = null;
  };
}

/**
 * Fires on every window focus and every switch to a visible tab. Unlike
 * `subscribeDocumentActivity` it does not wait for the cached activity to flip:
 * focus coming back from an iframe, or an alt-tab whose blur was missed, still
 * counts as a return.
 */
export function subscribeDocumentReturn(
  listener: () => void,
  ownerWindow: Window | null = defaultOwnerWindow(),
): () => void {
  if (!ownerWindow) return () => {};
  const document = ownerWindow.document;
  const handleVisibilityChange = () => {
    if (document.visibilityState === "visible") listener();
  };
  ownerWindow.addEventListener("focus", listener);
  document.addEventListener("visibilitychange", handleVisibilityChange);
  return () => {
    ownerWindow.removeEventListener("focus", listener);
    document.removeEventListener("visibilitychange", handleVisibilityChange);
  };
}
