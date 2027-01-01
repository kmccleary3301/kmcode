import {
  codexArtifactTemplatePresentationLabel,
  resolveCodexArtifactTemplate,
  type CodexArtifactTemplate,
  type CodexArtifactTemplateKind,
} from "@t3tools/shared/codexArtifactTemplates";
import {
  FileSpreadsheetIcon,
  FileTextIcon,
  GlobeIcon,
  ImageIcon,
  InfoIcon,
  LightbulbIcon,
  MailIcon,
  MessageSquareIcon,
  MessageSquareWarningIcon,
  OctagonAlertIcon,
  PresentationIcon,
  PlusIcon,
  TriangleAlertIcon,
  type LucideIcon,
} from "lucide-react";
import { T, useGT } from "gt-react";
import {
  Children,
  cloneElement,
  createContext,
  isValidElement,
  use,
  useRef,
  type CSSProperties,
  type HTMLAttributes,
} from "react";
import type {
  HeadlessNodeViewProps,
  InlineNodeViewProps,
  NodeViewMetadata,
  NodeViewProps,
  PresentationProps,
} from "@stream-mdx/react";
import { useChatMarkdownRendererState } from "./markdownContext";
import { MarkdownLinkContext } from "./MarkdownMedia";
import { Button } from "../ui/button";
import { renderSkillInlineMarkdownChildren } from "../chat/SkillInlineText";
import { cn } from "../../lib/utils";

export const MarkdownSkillScopeContext = createContext(false);

const ARTIFACT_TEMPLATE_ICON_BY_KIND = {
  document: FileTextIcon,
  presentation: PresentationIcon,
  spreadsheet: FileSpreadsheetIcon,
  site: GlobeIcon,
  "google-docs": FileTextIcon,
  "google-slides": PresentationIcon,
  "google-sheets": FileSpreadsheetIcon,
  image: ImageIcon,
  email: MailIcon,
  slack: MessageSquareIcon,
} satisfies Record<CodexArtifactTemplateKind, LucideIcon>;

function CodexArtifactTemplateCard(props: {
  readonly template: CodexArtifactTemplate;
  readonly onUse?: ((template: CodexArtifactTemplate) => void) | undefined;
}) {
  const Icon = ARTIFACT_TEMPLATE_ICON_BY_KIND[props.template.artifactKind];
  const gt = useGT();
  const presentationLabel = codexArtifactTemplatePresentationLabel(props.template.artifactKind);

  return (
    <div
      role="group"
      aria-label={gt`${{ name: props.template.displayName }} template`}
      data-chat-markdown-artifact-template
      className="my-[0.65rem] flex w-full min-w-0 items-center gap-3 rounded-xl border border-border/70 bg-card/60 px-3 py-2.5 text-foreground shadow-xs"
      data-artifact-kind={props.template.artifactKind}
      data-markdown-copy={`${props.template.displayName} (${presentationLabel})\n\n`}
      data-skill-name={props.template.skillName}
    >
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <span className="relative flex size-9 shrink-0 items-center justify-center rounded-lg border border-border/70 bg-background text-muted-foreground shadow-xs">
          <Icon aria-hidden className="size-5" />
          <span className="absolute -right-1 -bottom-1 flex size-4 items-center justify-center rounded-full border border-background bg-primary text-primary-foreground shadow-xs">
            <PlusIcon aria-hidden className="size-2.5" />
          </span>
        </span>
        <span className="min-w-0">
          <span className="block truncate text-sm font-medium text-foreground">
            {props.template.displayName}
          </span>
          <span className="block text-xs text-muted-foreground">{presentationLabel}</span>
        </span>
      </div>
      {props.onUse ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="shrink-0"
          onClick={() => props.onUse?.(props.template)}
        >
          <T>Use template</T>
        </Button>
      ) : null}
    </div>
  );
}

export function MarkdownHeadingPresentation({ children, metadata }: NodeViewProps) {
  const { headingLevelOffset } = useChatMarkdownRendererState();
  const child = Children.only(children);
  type HeadingCloneProps = HTMLAttributes<HTMLElement> & {
    readonly "data-t3-part": "heading";
  };
  if (!isValidElement<HeadingCloneProps>(child)) return child;
  const ariaLevel =
    metadata.headingLevel !== undefined && headingLevelOffset > 0
      ? Math.min(metadata.headingLevel + headingLevelOffset, 6)
      : undefined;
  return cloneElement(child, {
    "data-t3-part": "heading",
    "aria-level": ariaLevel,
  });
}

export function MarkdownParagraphPresentation({ children }: NodeViewProps) {
  return <MarkdownSkillScopeContext.Provider value>{children}</MarkdownSkillScopeContext.Provider>;
}

type OrderedListGutterStyle = CSSProperties & {
  readonly "--list-gutter": string;
};

/** Widens the gutter for numbers of two digits and up. */
export function orderedListGutterStyle(
  firstNumber: number,
  itemCount: number,
): OrderedListGutterStyle | undefined {
  const lastNumber = firstNumber + Math.max(itemCount - 1, 0);
  const markerWidth = Math.max(String(firstNumber).length, String(lastNumber).length);
  if (markerWidth <= 1) return undefined;
  return { "--list-gutter": `${markerWidth + 2}ch` };
}

export function orderedListPresentationProps(metadata: NodeViewMetadata): PresentationProps {
  const style = metadata.ordered
    ? orderedListGutterStyle(metadata.start ?? 1, metadata.itemCount ?? 0)
    : undefined;
  return style === undefined ? {} : { style };
}

export function MarkdownListItemPresentation({ children, metadata }: NodeViewProps) {
  const { text, userMessage } = useChatMarkdownRendererState();
  const listMarker =
    userMessage && metadata.sourceRange
      ? /^[ \t]*(\d{1,9}[.)])(?=[ \t])/.exec(
          text.slice(metadata.sourceRange.from, metadata.sourceRange.to),
        )?.[1]
      : undefined;
  const child = Children.only(children);
  type ListItemCloneProps = HTMLAttributes<HTMLLIElement> & {
    readonly "data-task-marker-offset": number | undefined;
    readonly "data-counter-text"?: string | undefined;
  };
  const item = isValidElement<ListItemCloneProps>(child)
    ? cloneElement(child, {
        "data-task-marker-offset": metadata.taskMarkerOffset,
        ...(listMarker === undefined ? {} : { "data-counter-text": listMarker }),
      })
    : child;
  return <MarkdownSkillScopeContext.Provider value>{item}</MarkdownSkillScopeContext.Provider>;
}

const GITHUB_ALERT_PRESENTATIONS = {
  note: {
    Icon: InfoIcon,
    borderClassName: "border-blue-500/70",
    titleClassName: "text-blue-600 dark:text-blue-400",
  },
  tip: {
    Icon: LightbulbIcon,
    borderClassName: "border-emerald-500/70",
    titleClassName: "text-emerald-600 dark:text-emerald-400",
  },
  important: {
    Icon: MessageSquareWarningIcon,
    borderClassName: "border-purple-500/70",
    titleClassName: "text-purple-600 dark:text-purple-400",
  },
  warning: {
    Icon: TriangleAlertIcon,
    borderClassName: "border-amber-500/70",
    titleClassName: "text-amber-600 dark:text-amber-500",
  },
  caution: {
    Icon: OctagonAlertIcon,
    borderClassName: "border-red-500/70",
    titleClassName: "text-red-600 dark:text-red-400",
  },
} satisfies Record<
  NonNullable<NodeViewMetadata["calloutKind"]>,
  { Icon: LucideIcon; borderClassName: string; titleClassName: string }
>;

export function MarkdownBlockquotePresentation({ children, metadata }: NodeViewProps) {
  const kind = metadata.calloutKind;
  const alert = kind === undefined ? undefined : GITHUB_ALERT_PRESENTATIONS[kind];
  if (!alert) return children;
  return (
    <div role="note" className={cn("my-1 border-l-2 pl-3", alert.borderClassName)}>
      {children}
    </div>
  );
}

function taskMarkerIsAt(markdown: string, offset: number): boolean {
  return (
    markdown[offset] === "[" &&
    /[ xX]/u.test(markdown[offset + 1] ?? "") &&
    markdown[offset + 2] === "]"
  );
}

function rebaseTaskMarkerOffset(
  previousMarkdown: string,
  currentMarkdown: string,
  markerOffset: number | undefined,
): number | undefined {
  if (markerOffset === undefined || previousMarkdown === currentMarkdown) return markerOffset;
  if (
    previousMarkdown.length === currentMarkdown.length &&
    taskMarkerIsAt(previousMarkdown, markerOffset) &&
    taskMarkerIsAt(currentMarkdown, markerOffset) &&
    previousMarkdown.slice(0, markerOffset + 1) === currentMarkdown.slice(0, markerOffset + 1) &&
    previousMarkdown.slice(markerOffset + 2) === currentMarkdown.slice(markerOffset + 2)
  ) {
    return markerOffset;
  }
  let prefixLength = 0;
  const sharedPrefixLimit = Math.min(previousMarkdown.length, currentMarkdown.length);
  while (
    prefixLength < sharedPrefixLimit &&
    previousMarkdown[prefixLength] === currentMarkdown[prefixLength]
  ) {
    prefixLength++;
  }
  if (markerOffset + 3 <= prefixLength) {
    return taskMarkerIsAt(currentMarkdown, markerOffset) ? markerOffset : undefined;
  }

  let suffixLength = 0;
  while (
    suffixLength < previousMarkdown.length - prefixLength &&
    suffixLength < currentMarkdown.length - prefixLength &&
    previousMarkdown[previousMarkdown.length - suffixLength - 1] ===
      currentMarkdown[currentMarkdown.length - suffixLength - 1]
  ) {
    suffixLength++;
  }
  const oldSuffixStart = previousMarkdown.length - suffixLength;
  if (markerOffset < oldSuffixStart) return undefined;
  const rebasedOffset = currentMarkdown.length - (previousMarkdown.length - markerOffset);
  return taskMarkerIsAt(currentMarkdown, rebasedOffset) ? rebasedOffset : undefined;
}

export function MarkdownTaskCheckboxPresentation({
  checked,
  markerOffset,
}: HeadlessNodeViewProps<"task-checkbox">) {
  const gt = useGT();
  const { onTaskListChange, text } = useChatMarkdownRendererState();
  const validMarkerOffset = Number.isSafeInteger(markerOffset) ? markerOffset : undefined;
  const previousMarker = useRef({
    markdown: text,
    sourceOffset: markerOffset,
    currentOffset: validMarkerOffset,
  });
  const canChange = onTaskListChange !== undefined && validMarkerOffset !== undefined;
  return (
    <input
      type="checkbox"
      name="markdown-task"
      aria-label={gt`Toggle task`}
      checked={checked}
      disabled={!canChange}
      readOnly={!canChange}
      onChange={
        canChange && onTaskListChange
          ? (event) => {
              const previous = previousMarker.current;
              const currentMarkerOffset =
                previous.sourceOffset === markerOffset
                  ? rebaseTaskMarkerOffset(previous.markdown, text, previous.currentOffset)
                  : validMarkerOffset;
              previousMarker.current = {
                markdown: text,
                sourceOffset: markerOffset,
                currentOffset: currentMarkerOffset,
              };
              if (currentMarkerOffset === undefined) return;
              onTaskListChange({
                markerOffset: currentMarkerOffset,
                checked: event.currentTarget.checked,
              });
            }
          : undefined
      }
    />
  );
}

export function MarkdownSkillPresentation({ node }: InlineNodeViewProps) {
  const inSkillScope = use(MarkdownSkillScopeContext);
  const inLink = use(MarkdownLinkContext);
  const state = useChatMarkdownRendererState();
  if (node.kind !== "plugin" || node.name !== "skill") return null;
  const name = node.attrs.name;
  if (!inSkillScope || inLink || !name || !state.skills.some((skill) => skill.name === name)) {
    return node.raw;
  }
  return renderSkillInlineMarkdownChildren(
    `$${name}`,
    state.skills,
    state.threadRef,
    state.environmentId,
  );
}

export function MarkdownArtifactTemplatePresentation({
  attrs,
  actions,
}: HeadlessNodeViewProps<"block-extension:artifact-template">) {
  const { onUseArtifactTemplate } = useChatMarkdownRendererState();
  const template = resolveCodexArtifactTemplate(attrs);
  if (!template) return actions.readSource();
  return <CodexArtifactTemplateCard template={template} onUse={onUseArtifactTemplate} />;
}
