import type { ReactNode } from "react";

import { cn } from "~/lib/utils";

export function ShimmerLayers({
  active,
  underlay = false,
  copyClassName,
  children,
}: {
  active: boolean;
  underlay?: boolean;
  copyClassName?: string | undefined;
  children: ReactNode;
}) {
  return (
    <>
      <span className="shimmer-base" data-live={active ? "" : undefined}>
        {children}
      </span>
      {active ? (
        <span aria-hidden="true" inert className="shimmer-clip">
          {underlay ? (
            <span className={cn("shimmer-underlay", copyClassName)}>{children}</span>
          ) : null}
          <span className="shimmer-window">
            <span className={cn("shimmer-copy", copyClassName)}>{children}</span>
          </span>
        </span>
      ) : null}
    </>
  );
}
