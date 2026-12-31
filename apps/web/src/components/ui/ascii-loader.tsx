import { cn } from "~/lib/utils";

/**
 * Cursor-style pixel loader. A pure-CSS sprite (cursor-elements.css): no
 * per-frame React renders, compositor-only motion, a still frame under
 * reduced motion.
 */
export function AsciiLoader({
  className,
  size,
  tone = "muted",
}: {
  readonly className?: string | undefined;
  readonly size?: "micro" | "xs" | "sm" | undefined;
  readonly tone?: "current" | "info" | "muted" | "warning" | undefined;
}) {
  const sizeClassName =
    size === "micro" ? "text-3xs" : size === "xs" ? "text-xs" : size === "sm" ? "text-sm" : null;
  return (
    <span
      aria-hidden="true"
      data-ascii-loader
      className={cn(
        tone === "info"
          ? "text-info-foreground"
          : tone === "warning"
            ? "text-warning-foreground"
            : tone === "current"
              ? null
              : "text-muted-foreground",
        sizeClassName,
        className,
      )}
    />
  );
}
