import { cn } from "~/lib/utils";


/**
 * Cursor-style pixel loader. A pure-CSS sprite (cursor-elements.css): no
 * per-frame React renders, compositor-only motion, a still frame under
 * reduced motion.
 */
export function AsciiLoader({
  className,
  tone = "muted",
}: {
  readonly className?: string | undefined;
  readonly tone?: "muted" | "info" | undefined;
}) {
  return (
    <span
      aria-hidden="true"
      data-ascii-loader
      className={cn(tone === "info" ? "text-info-foreground" : "text-muted-foreground", className)}
    />
  );
}
