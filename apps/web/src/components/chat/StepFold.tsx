import { useId, type ReactNode } from "react";

import { ActivityDisclosurePanel, useActivityDisclosure } from "./ActivityDisclosure";
import { StepChevron } from "./StepChevron";

/**
 * One line inside an opened step that stands for several ("Used 3 sources", "2 completed") and
 * opens to them on a rail. After shadcn's Trace, like ActivityDisclosure (MIT).
 */
export function StepFold(props: {
  readonly icon: ReactNode;
  readonly label: ReactNode;
  readonly count?: string | undefined;
  readonly cache: Set<string> | undefined;
  readonly disclosureKey: string;
  readonly defaultOpen: boolean;
  readonly children: ReactNode;
}) {
  const id = useId();
  const disclosure = useActivityDisclosure({
    cache: props.cache,
    disclosureKey: props.disclosureKey,
    defaultOpen: props.defaultOpen,
  });
  return (
    <div className="min-w-0">
      <button
        type="button"
        className="step-fold"
        aria-controls={id}
        aria-expanded={disclosure.open}
        data-instant={disclosure.instant || undefined}
        onClick={disclosure.toggle}
      >
        <span aria-hidden className="step-glyph flex size-4 shrink-0 items-center">
          {props.icon}
        </span>
        <span className="min-w-0 truncate">{props.label}</span>
        {props.count === undefined ? null : (
          <span className="shrink-0 tabular-nums opacity-70">{props.count}</span>
        )}
        <StepChevron open={disclosure.open} always />
      </button>
      <ActivityDisclosurePanel open={disclosure.open} id={id} instant={disclosure.instant}>
        <div className="step-rail mb-1">{props.children}</div>
      </ActivityDisclosurePanel>
    </div>
  );
}
