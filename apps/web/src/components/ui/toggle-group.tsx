import type { Toggle as TogglePrimitive } from "@base-ui/react/toggle";
import { ToggleGroup as ToggleGroupPrimitive } from "@base-ui/react/toggle-group";
import type { VariantProps } from "class-variance-authority";
import * as React from "react";

import { allowsInteractionMotion, MOVE_EASING } from "~/lib/motion";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { Toggle as ToggleComponent, type toggleVariants } from "~/components/ui/toggle";

const ToggleGroupContext = React.createContext<VariantProps<typeof toggleVariants>>({
  size: "default",
  variant: "default",
});

// Base UI can change an uncontrolled selection without rendering ToggleGroup.
// Measure only on a changed selection or a resize, never during the glide.
function attachIndicator(pill: HTMLSpanElement) {
  const group = pill.parentElement!;
  let selected: HTMLElement | null = null;
  let animation: Animation | undefined;
  const place = () => {
    const next = group.querySelector<HTMLElement>(
      ':scope > :is([data-pressed], [aria-pressed="true"], [data-segment-selected])',
    );
    const glide = selected && next && selected !== next && allowsInteractionMotion(group);
    const from = glide ? pill.getBoundingClientRect() : null;
    animation?.cancel();
    selected = next;
    pill.hidden = !next;
    if (!next) return;
    const { offsetLeft, offsetTop, offsetWidth, offsetHeight } = next;
    Object.assign(pill.style, {
      left: `${offsetLeft}px`,
      top: `${offsetTop}px`,
      width: `${offsetWidth}px`,
      height: `${offsetHeight}px`,
    });
    if (!from?.width || !offsetWidth) return;
    const to = next.getBoundingClientRect();
    if (!to.width || !to.height) return;
    const x = ((from.left - to.left) * offsetWidth) / to.width;
    const y = ((from.top - to.top) * offsetHeight) / to.height;
    animation = pill.animate(
      [
        {
          transform: `translate(${x}px,${y}px) scale(${from.width / to.width},${from.height / to.height})`,
        },
        { transform: "none" },
      ],
      { duration: 200, easing: MOVE_EASING },
    );
  };
  place();
  const observer = new MutationObserver(place);
  observer.observe(group, {
    attributes: true,
    childList: true,
    subtree: true,
    attributeFilter: ["data-pressed", "aria-pressed", "data-segment-selected"],
  });
  const stop = observeResize(group, place);
  return () => {
    animation?.cancel();
    observer.disconnect();
    stop();
  };
}

export function SegmentIndicator() {
  return (
    <span
      ref={attachIndicator}
      data-segment-indicator=""
      aria-hidden
      className="pointer-events-none absolute -z-10 origin-top-left rounded-md bg-background shadow-xs/10 dark:bg-input/72"
    />
  );
}

function ToggleGroup({
  className,
  variant = "segmented",
  size: sizeProp,
  orientation = "horizontal",
  children,
  ...props
}: ToggleGroupPrimitive.Props & VariantProps<typeof toggleVariants>) {
  const size =
    sizeProp === undefined ? (variant === "segmented" ? "segmented" : "default") : sizeProp;
  const value = { size, variant };
  return (
    <ToggleGroupPrimitive
      className={cn(
        "flex w-fit *:focus-visible:z-10 dark:*:[[data-slot=separator]:has(+[data-slot=toggle]:hover)]:before:bg-input/64 dark:*:[[data-slot=separator]:has(+[data-slot=toggle][data-pressed])]:before:bg-input dark:*:[[data-slot=toggle]:hover+[data-slot=separator]]:before:bg-input/64 dark:*:[[data-slot=toggle][data-pressed]+[data-slot=separator]]:before:bg-input",
        orientation === "horizontal"
          ? "*:pointer-coarse:after:min-w-auto"
          : "*:pointer-coarse:after:min-h-auto",
        variant === "segmented"
          ? "gap-0.5 rounded-lg bg-input/40 p-0.5"
          : variant === "default"
            ? "gap-0.5"
            : orientation === "horizontal"
              ? "*:not-first:not-data-[slot=separator]:before:-start-[0.5px] *:not-last:not-data-[slot=separator]:before:-end-[0.5px] *:not-first:rounded-s-none *:not-last:rounded-e-none *:not-first:border-s-0 *:not-last:border-e-0 *:not-first:before:rounded-s-none *:not-last:before:rounded-e-none"
              : "*:not-first:not-data-[slot=separator]:before:-top-[0.5px] *:not-last:not-data-[slot=separator]:before:-bottom-[0.5px] flex-col *:not-first:rounded-t-none *:not-last:rounded-b-none *:not-first:border-t-0 *:not-last:border-b-0 *:not-first:before:rounded-t-none *:not-last:before:rounded-b-none *:data-[slot=toggle]:not-last:before:hidden dark:*:last:before:hidden dark:*:first:before:block",
        variant === "segmented" && !props.multiple && "relative isolate",
        className,
      )}
      data-size={size}
      data-slot="toggle-group"
      data-variant={variant}
      orientation={orientation}
      {...props}
    >
      {variant === "segmented" && !props.multiple && <SegmentIndicator />}
      <ToggleGroupContext value={value}>{children}</ToggleGroupContext>
    </ToggleGroupPrimitive>
  );
}

function Toggle({
  className,
  children,
  variant,
  size,
  ...props
}: TogglePrimitive.Props & VariantProps<typeof toggleVariants>) {
  const context = React.use(ToggleGroupContext);

  const resolvedVariant = variant ?? context.variant;
  const resolvedSize = size ?? context.size;

  return (
    <ToggleComponent
      className={className}
      data-size={resolvedSize}
      data-variant={resolvedVariant}
      size={resolvedSize}
      variant={resolvedVariant}
      {...props}
    >
      {children}
    </ToggleComponent>
  );
}

export { ToggleGroup, Toggle, Toggle as ToggleGroupItem };
