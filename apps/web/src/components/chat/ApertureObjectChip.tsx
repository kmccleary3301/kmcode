import { useAtomMount, useAtomValue } from "@effect/atom-react";
import type { ApertureObjectCard, EnvironmentId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { useGT, useMessages } from "gt-react";
import { BoxIcon, ChartLineIcon, CpuIcon, FolderIcon, LayersIcon, ServerIcon } from "lucide-react";
import { useState, type ComponentProps, type ReactElement } from "react";

import { observeIntersection } from "~/lib/observeIntersection";
import { cn } from "~/lib/utils";
import { apertureEnvironment } from "~/state/aperture";
import { formatRelativeTimeLabel } from "~/timestampFormat";
import { ContextChip, ContextChipLabel } from "../ContextChip";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

const NOT_WATCHING = Atom.make(undefined).pipe(Atom.withLabel("aperture-object-watch:none"));

function KindIcon({ kind }: { readonly kind: string }) {
  switch (kind) {
    case "project":
      return <FolderIcon />;
    case "run":
      return <ChartLineIcon />;
    case "sweep":
      return <LayersIcon />;
    case "machine":
      return <ServerIcon />;
    case "job":
      return <CpuIcon />;
    default:
      return <BoxIcon />;
  }
}

const TONE_CLASS = {
  active: "bg-info",
  ok: "bg-success",
  warning: "bg-warning",
  error: "bg-destructive",
  neutral: "bg-muted-foreground",
} as const satisfies Record<ApertureObjectCard["tone"], string>;

function ObjectDetails(props: { readonly card: ApertureObjectCard; readonly label: string }) {
  const gt = useGT();
  const messages = useMessages();
  const { title, state, detail, updatedAt } = props.card;
  const status = [state, detail].filter(Boolean).join(" · ");
  const updated = updatedAt === null ? "" : formatRelativeTimeLabel(updatedAt, undefined, messages);
  return (
    <span className="flex flex-col">
      {title === props.label ? null : <span className="font-medium">{title}</span>}
      {status ? <span>{status}</span> : null}
      {updated ? (
        <span className="text-muted-foreground">{gt`Updated ${{ date: updated }}`}</span>
      ) : null}
    </span>
  );
}

/**
 * An Aperture object's address as a live chip. `link` is the ordinary link: it shows until a card
 * arrives, and its handlers open the chip too. The chip keeps the written label and the link's
 * inline box, so the text around it stays put; a bare address becomes the object's title.
 */
export function ApertureObjectChip(props: {
  readonly environmentId: EnvironmentId;
  readonly path: string;
  readonly href: string;
  /** The link's written text; null when the address itself was written. */
  readonly label: string | null;
  readonly link: ReactElement<ComponentProps<"a">>;
  readonly objects?: Pick<typeof apertureEnvironment, "objectCard" | "watchObject">;
}) {
  const { environmentId, path, href, link, objects = apertureEnvironment } = props;
  const [visible, setVisible] = useState(false);
  const { card } = useAtomValue(objects.objectCard({ environmentId, path }));
  useAtomMount(visible ? objects.watchObject({ environmentId, path }) : NOT_WATCHING);
  const observe = (node: HTMLElement | null) =>
    node === null
      ? undefined
      : observeIntersection(node, (entry) => setVisible(entry.isIntersecting));

  if (card === null) {
    return (
      <span ref={observe}>
        <SharedTooltipTrigger render={link} label={href} />
      </span>
    );
  }
  const label = props.label ?? card.title;
  return (
    <span ref={observe}>
      <SharedTooltipTrigger
        render={
          <ContextChip
            kind="mention"
            className="inline [font-weight:inherit]!"
            render={
              <a
                {...link.props}
                aria-label={[label, card.state].filter(Boolean).join(", ")}
                data-markdown-copy={props.label === null ? href : undefined}
              >
                <span
                  aria-hidden
                  className="relative ms-[0.25em] me-[0.2em] inline-flex size-[14px] [vertical-align:-0.125em]"
                >
                  <KindIcon kind={card.kind} />
                  <span
                    data-tone={card.tone}
                    className={cn(
                      "absolute -end-px -bottom-px size-1.5 rounded-full transition-colors motion-reduce:transition-none",
                      TONE_CLASS[card.tone],
                    )}
                  />
                </span>
                <ContextChipLabel className="inline whitespace-normal [overflow-wrap:anywhere]">
                  {label}
                </ContextChipLabel>
              </a>
            }
          />
        }
        label={<ObjectDetails card={card} label={label} />}
      />
    </span>
  );
}
