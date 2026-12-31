/**
 * Animated progressive disclosure with keyboard and reduced-motion behavior.
 * Inspired by shadcn/ai-elements Trace and Task; MIT: https://github.com/shadcn-ui/ui/blob/main/LICENSE.md.
 */

import { Collapsible as CollapsiblePrimitive } from "@base-ui/react/collapsible";
import React, { useEffect, useRef, useState } from "react";
import { useMediaQuery } from "~/hooks/useMediaQuery";
import { useStableCallback } from "~/hooks/useStableCallback";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { cn } from "~/lib/utils";
import { CLOSE_MS, OPEN_MS, useSmoothHeight } from "~/lib/motion";
/**
 * Derives the explicit collapsed cache key from a given disclosure key.
 * Follows the dual-key convention used across KM Code (e.g. `tool-collapsed:${id}`, `tool-output-collapsed:${id}`).
 */
export function toCollapsedKey(disclosureKey: string): string {
  const colonIndex = disclosureKey.indexOf(":");
  if (colonIndex !== -1) {
    const prefix = disclosureKey.slice(0, colonIndex);
    const rest = disclosureKey.slice(colonIndex + 1);
    if (prefix.endsWith("-expanded")) {
      return `${prefix.slice(0, -"-expanded".length)}-collapsed:${rest}`;
    }
    return `${prefix}-collapsed:${rest}`;
  }
  return `${disclosureKey}-collapsed`;
}

export interface UseActivityDisclosureOptions {
  /** Optional cache set storing disclosure states (e.g. thread/timeline cache). */
  readonly cache?: Set<string> | undefined;
  /** Primary positive disclosure key (e.g. `tool:${id}` or `tool-output:${id}`). */
  readonly disclosureKey: string;
  /** Explicit collapsed key. If omitted, derived via toCollapsedKey(disclosureKey). */
  readonly collapsedKey?: string | undefined;
  /** Default open state when neither positive nor collapsed key is in cache. */
  readonly defaultOpen: boolean;
}

export interface UseActivityDisclosureResult {
  readonly open: boolean;
  readonly toggle: () => void;
  readonly onOpenChange: (open: boolean) => void;
  readonly instant: boolean;
}

/**
 * Hook coordinating controlled progressive disclosure state with cache overrides
 * and reduced-motion guards.
 */
export function useActivityDisclosure(
  options: UseActivityDisclosureOptions,
): UseActivityDisclosureResult {
  const { cache, disclosureKey, defaultOpen } = options;
  const explicitCollapsedKey = options.collapsedKey ?? toCollapsedKey(disclosureKey);
  const positiveKey = disclosureKey;

  const prefersReducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");

  const [localOverrides, setLocalOverrides] = useState<{
    readonly cache: Set<string> | undefined;
    readonly values: ReadonlyMap<string, boolean>;
  } | null>(null);

  const [prevKey, setPrevKey] = useState(disclosureKey);

  const isKeyChanged = disclosureKey !== prevKey;
  if (isKeyChanged) {
    setPrevKey(disclosureKey);
  }

  const localOverride =
    localOverrides?.cache === cache ? localOverrides?.values.get(disclosureKey) : undefined;
  const override =
    localOverride ??
    (cache?.has(positiveKey) ? true : cache?.has(explicitCollapsedKey) ? false : undefined);

  const open = override ?? defaultOpen;

  const onOpenChange = (nextOpen: boolean) => {
    if (cache !== undefined) {
      if (nextOpen) {
        cache.delete(explicitCollapsedKey);
        cache.add(positiveKey);
      } else {
        cache.delete(positiveKey);
        cache.add(explicitCollapsedKey);
      }
    }
    setLocalOverrides((previous) => {
      const values = new Map(previous?.cache === cache ? previous?.values : undefined);
      values.set(disclosureKey, nextOpen);
      return { cache, values };
    });
  };

  const toggle = () => onOpenChange(!open);
  const instant = prefersReducedMotion || isKeyChanged;

  return {
    open,
    toggle,
    onOpenChange,
    instant,
  };
}

/** How long an opening panel waits for content on its way. */
const CONTENT_WAIT_MS = 100;

/** Content on its way gets a moment to arrive, so a panel opens once, at its full height. */
export function useOpensWhole(open: boolean, contentOnItsWay: boolean): boolean {
  const [shown, setShown] = useState(open);
  const opens = open && (shown || !contentOnItsWay);
  if (shown !== opens) setShown(opens);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Bounds the wait for content in time.
  useEffect(() => {
    if (!open || opens) return;
    const timer = window.setTimeout(() => setShown(true), CONTENT_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [open, opens]);
  return opens;
}

export interface ActivityDisclosurePanelProps extends React.HTMLAttributes<HTMLDivElement> {
  readonly open: boolean;
  readonly instant?: boolean | undefined;
  readonly id?: string | undefined;
  readonly children?: React.ReactNode | undefined;
}

/** A panel that closes keeps what it held, though its owner drops it with the press. */
const HeldContent = React.memo(
  function HeldContent({
    children,
  }: {
    readonly open: boolean;
    readonly children: React.ReactNode;
  }) {
    return children;
  },
  (_, next) => !next.open,
);

/**
 * Animated collapsible panel using cross-browser grid-template-rows: 0fr ↔ 1fr
 * over --motion-open and --motion-close, reduced-motion bypass, immediate
 * closed/closing inertness, and a glide for content that changes while open.
 */
export const ActivityDisclosurePanel = React.forwardRef<
  HTMLDivElement,
  ActivityDisclosurePanelProps
>(function ActivityDisclosurePanel(
  { open, instant, id, children, className, ...divProps },
  forwardedRef,
) {
  const internalPanelRef = useRef<HTMLDivElement | null>(null);
  const [isVisible, setIsVisible] = useState(true);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to viewport visibility so off-screen panels skip their animated transition.
  useEffect(() => {
    const panel = internalPanelRef.current;
    if (!panel) return;
    // Observe the stable activity wrapper:
    // BaseUI Root is display:contents, so its direct parentElement is the per-activity wrapper
    // containing this specific disclosure and its external summary button.
    const rootElement = panel.parentElement;
    const stableContainer = rootElement?.parentElement ?? rootElement ?? panel;
    return observeVisibleAnimation(stableContainer, setIsVisible);
  }, []);

  const effectiveInstant = instant || !isVisible;
  // The open/close itself is a glide, so enclosing glide boxes follow the track instead of chasing it.
  const [glide, setGlide] = useState<{
    readonly open: boolean;
    readonly phase: "grow" | "shrink" | "settle" | null;
  }>({ open, phase: null });
  if (glide.open !== open) setGlide({ open, phase: open ? "grow" : "shrink" });
  // Content changes while open glide too, but not while the track itself is
  // opening: content that mounts with the panel would otherwise spring inside
  // the growing track, two eases compounding into a slow start.
  const { outerRef, contentRef } = useSmoothHeight<HTMLDivElement, HTMLDivElement>(
    effectiveInstant || !open || glide.phase === "grow",
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the glide phase after the panel's CSS transition finishes.
  useEffect(() => {
    if (glide.phase === null) return;
    const timer = setTimeout(
      () => setGlide({ open: glide.open, phase: glide.phase === "settle" ? null : "settle" }),
      glide.open ? OPEN_MS : CLOSE_MS,
    );
    return () => clearTimeout(timer);
  }, [glide]);

  const mergedRef = useStableCallback((node: HTMLDivElement | null) => {
    internalPanelRef.current = node;
    if (typeof forwardedRef === "function") {
      forwardedRef(node);
    } else if (forwardedRef) {
      forwardedRef.current = node;
    }
  });

  return (
    <CollapsiblePrimitive.Root open={open} className="contents" style={{ display: "contents" }}>
      <CollapsiblePrimitive.Panel
        ref={mergedRef}
        id={id}
        inert={!open ? true : undefined}
        aria-hidden={!open ? "true" : undefined}
        data-instant={effectiveInstant ? "" : undefined}
        data-open={open ? "" : undefined}
        data-glide={!effectiveInstant && glide.phase !== null ? glide.phase : undefined}
        className={cn("activity-disclosure-panel", className)}
        {...divProps}
      >
        <div ref={outerRef} className="activity-disclosure-inner">
          <div ref={contentRef} className="activity-disclosure-content">
            <HeldContent open={open}>{children}</HeldContent>
          </div>
        </div>
      </CollapsiblePrimitive.Panel>
    </CollapsiblePrimitive.Root>
  );
});
