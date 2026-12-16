import type { ReactNode } from "react";

import { APP_DISPLAY_NAME } from "../../branding";

const backdropClassNames = {
  pairing:
    "absolute inset-x-0 top-0 h-44 bg-[radial-gradient(44rem_16rem_at_top,color-mix(in_srgb,var(--color-emerald-500)_14%,transparent),transparent)]",
  error:
    // oxlint-disable-next-line t3code/no-untranslated-copy -- CSS gradient class, not user-facing copy
    "absolute inset-x-0 top-0 h-44 bg-[radial-gradient(44rem_16rem_at_top,color-mix(in_srgb,var(--color-red-500)_16%,transparent),transparent)]",
  brand:
    "absolute inset-x-0 top-0 h-72 bg-[radial-gradient(48rem_20rem_at_top,color-mix(in_srgb,var(--color-blue-500)_12%,transparent),transparent)]",
};

type StandalonePageTone = keyof typeof backdropClassNames;

export function StandalonePage({
  tone = "brand",
  masthead,
  children,
  ...hooks
}: {
  readonly tone?: StandalonePageTone;
  readonly masthead?: ReactNode;
  readonly children: ReactNode;
  /** Stable appearance hooks for the card; pass them as literal attributes. */
  readonly "data-t3-surface"?: string;
  readonly "data-t3-part"?: string;
}) {
  return (
    <div className="relative flex h-full items-center-safe justify-center overflow-y-auto scrollbar-gutter-both bg-background px-4 py-10 text-foreground sm:px-6">
      <div
        className="pointer-events-none absolute inset-0 opacity-80"
        aria-hidden
        data-t3-surface="overlay"
      >
        <div className={backdropClassNames[tone]} />
        {tone === "pairing" ? (
          <div className="absolute inset-y-0 left-0 w-72 bg-[radial-gradient(28rem_18rem_at_left,color-mix(in_srgb,var(--color-sky-500)_10%,transparent),transparent)]" />
        ) : null}
        <div
          className={
            tone === "brand"
              ? "absolute inset-0 bg-[linear-gradient(145deg,color-mix(in_srgb,var(--background)_94%,var(--color-black))_0%,var(--background)_62%)]"
              : "absolute inset-0 bg-[linear-gradient(145deg,color-mix(in_srgb,var(--background)_90%,var(--color-black))_0%,var(--background)_55%)]"
          }
        />
      </div>

      <section
        className={`relative w-full max-w-xl rounded-2xl border border-border/80 shadow-2xl shadow-black/20 backdrop-blur-md ${tone === "brand" ? "overflow-hidden bg-card/94" : "bg-card/90"}`}
        {...hooks}
      >
        {masthead}
        <div className="p-6 sm:p-8">{children}</div>
      </section>
    </div>
  );
}

/** Entry-page headings keep their typography and spacing together. */
export function StandalonePageHeader({
  eyebrow = APP_DISPLAY_NAME,
  context,
  title,
  description,
}: {
  readonly eyebrow?: ReactNode;
  readonly context?: ReactNode;
  readonly title: ReactNode;
  readonly description: ReactNode;
}) {
  return (
    <>
      <div className="flex items-baseline justify-between gap-3">
        <p className="text-[11px] font-semibold tracking-[0.18em] text-muted-foreground uppercase">
          {eyebrow}
        </p>
        {context ? <span className="text-sm text-muted-foreground">{context}</span> : null}
      </div>
      <h1 className="mt-3 text-2xl font-semibold tracking-tight sm:text-3xl">{title}</h1>
      <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{description}</p>
    </>
  );
}
