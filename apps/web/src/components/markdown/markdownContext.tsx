import { usePullRequestLinking } from "~/hooks/usePullRequestLinking";
import { useAtomValue } from "@effect/atom-react";
import {
  AuthFilesystemReadScope,
  AuthOrchestrationOperateScope,
  AuthPreviewOperateScope,
  type BrowserLinkTarget,
  type EnvironmentId,
  ProjectMathMacrosResult,
  type ScopedThreadRef,
  type ServerProviderSkill,
  type ThreadPullRequestKey,
} from "@t3tools/contracts";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  COMPOSER_CONTEXT_CLIPBOARD_MIME,
  encodeComposerContextClipboardHtml,
} from "@t3tools/shared/composerContextClipboard";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type { CodexArtifactTemplate } from "@t3tools/shared/codexArtifactTemplates";
import { renderCodexInlineDirectivesAsMarkdown } from "../../markdown/markdownText";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AsyncResult, Atom } from "effect/reactivity";
import { useGT } from "gt-react";
import React, {
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent as ReactClipboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import {
  parseMarkdownSandboxFileLink,
  extractMarkdownLinkHrefs,
  isWindowsDrivePathHref,
} from "@t3tools/shared/markdownLinks";
import { parseAssistantCitationHref } from "@t3tools/shared/assistantCitations";
import { parseComposerContextHref } from "@t3tools/shared/composerContextReferences";
import { parseThreadLinkHref } from "@t3tools/shared/threadLinks";
import {
  resolveMarkdownMediaPreview,
  type ExpandedImagePreview,
} from "../chat/ExpandedImagePreview";
import { markdownImageGallery } from "../chat/markdownImageGallery";
import {
  revealInFileExplorerLabelForKind,
  revealInFileExplorerLabelForOs,
} from "../preview/fileExplorerLabel";
import { stackedThreadToast, toastManager } from "../ui/toast";
import {
  PreferredEditorEnvironmentRequiredError,
  useOpenInPreferredEditor,
  usePreferredEditor,
} from "../../editorPreferences";
import { openInEditorMenuLabel } from "../../editorLabels";
import { resolveDiffThemeName, type DiffThemeName } from "../../lib/diffRendering";
import { useCodeThemeOverride } from "../../hooks/useCodeThemeOverride";
import { chatMarkdownClipboardPayload } from "../../markdown-clipboard";
import {
  resolveInlineCodeFileLinkMeta,
  resolveMarkdownFileLinkMeta,
  rewriteMarkdownFileUriHref,
  type MarkdownFileLinkMeta,
} from "../../markdown-links";
import {
  buildFileLinkParentSuffixByPath,
  extractInlineCodeSpans,
  MarkdownFileLink,
  normalizeMarkdownLinkHrefKey,
} from "./MarkdownLinks";
import { MarkdownFileLink as LabelledFileLink } from "../chat/MarkdownFileLink";
import {
  markdownFileCopyPaths,
  markdownFileEditorTarget,
  resolveMarkdownFileHostPath,
} from "../../markdownFileHostPath";
import { filesystemEnvironment } from "../../state/filesystem";
import { useRemoteOpenResolution } from "../../remoteOpen";
import { canUseMarkdownFileHostActions } from "../chat/MarkdownFileLink.logic";
import { updateThreadLinkIfAuthorized } from "../chat/externalLinkContextMenu";
import { useRightPanelStore } from "../../rightPanelStore";
import { recordVisitForThread } from "../../browserHistoryStore";
import { readThreadShell, useProjects } from "../../state/entities";
import { useTheme } from "../../hooks/useTheme";
import { serverEnvironment } from "../../state/server";
import { shellEnvironment } from "../../state/shell";
import { assetEnvironment } from "../../state/assets";
import { useFileDownload } from "../files/useFileDownload";
import {
  readEnvironmentScope,
  readPreparedConnection,
  usePreparedConnection,
  useEnvironmentScope,
} from "../../state/session";
import { previewEnvironment } from "../../state/preview";
import { useAtomCommand } from "../../state/use-atom-command";
import { useAtomQueryRunner } from "../../state/use-atom-query-runner";
import { projectEnvironment, projectMathMacros } from "../../state/projects";
import {
  needsWorkspaceBasenameLookup,
  pickWorkspaceBasenameMatch,
  WORKSPACE_BASENAME_LOOKUP_LIMIT,
} from "@t3tools/client-runtime/workspace-basename-lookup";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import { useOpenChangeRequestLink } from "~/lib/openPullRequestLink";
import { useOpenLink } from "../../browser/useOpenLink";
import { isPreviewAvailableFor } from "../../browser/previewRuntime";
import { isAbsolutePath, resolveWorkspaceFilePath } from "@t3tools/shared/path";
import { resolvePathLinkTarget } from "@t3tools/shared/fileLinks";
import {
  isBrowserPreviewFile,
  openFileInPreview,
  openUrlInPreview,
  BrowserPreviewUnavailableError,
  isBrowserSettingsReadError,
} from "../../browser/openFileInPreview";
import { useClientSettings } from "../../hooks/useSettings";
import { mediaMimeTypeFromExtension } from "@t3tools/shared/filePreview";

import type { MarkdownExtensions } from "../../markdown/wordsHast";
let latestWorkspaceBasenameLookup = 0;

/** Claims the newest basename lookup; the returned check fails once a later open claims one. */
function claimWorkspaceBasenameLookup(): () => boolean {
  latestWorkspaceBasenameLookup += 1;
  const claimed = latestWorkspaceBasenameLookup;
  return () => claimed === latestWorkspaceBasenameLookup;
}

export interface ChatMarkdownComponentState {
  readonly reportMarkdownActionFailure: typeof reportMarkdownActionFailure;
  readonly canOperateHost: boolean;
  readonly canOperatePreview: boolean;
  readonly cwd: string | undefined;
  readonly diffThemeName: DiffThemeName;
  readonly environmentId: EnvironmentId | null;
  readonly expandMedia: (preview: ExpandedImagePreview) => void;
  readonly fileLinkChip: (
    fileLinkMeta: MarkdownFileLinkMeta,
    copyMarkdown: string,
    mediaSource?: string,
    linkLabel?: ReactNode,
  ) => ReactNode;
  readonly sourceControlMedia: boolean;
  readonly sourceControlMediaRepository: string | undefined;
  readonly renderContextReference:
    | ((reference: ChatMarkdownContextReference) => ReactNode)
    | undefined;
  readonly headingLevelOffset: number;
  readonly imageBaseDir: string | undefined;
  readonly inlineCodeFileLinkMetaByText: Map<string, MarkdownFileLinkMeta>;
  readonly isStreaming: boolean;
  readonly previewMarkdownFences: boolean;
  readonly mathMacros: Readonly<Record<string, string>>;
  readonly linkTargetPreference: BrowserLinkTarget;
  readonly markdownFileLinkMetaByHref: Map<string, MarkdownFileLinkMeta>;
  readonly codeWrapOverrides: ReadonlyMap<number, boolean>;
  readonly setCodeWrapOverride: (sourceOffset: number, wrapped: boolean) => void;
  readonly detailsOpenOverrides: ReadonlyMap<string, boolean>;
  readonly setDetailsOpenOverride: (nodeId: string, isOpen: boolean) => void;
  readonly onTaskListChange:
    | ((input: { markerOffset: number; checked: boolean }) => void)
    | undefined;
  readonly onUseArtifactTemplate: ((template: CodexArtifactTemplate) => void) | undefined;
  readonly onRunShellCommand: ((command: string) => void) | undefined;
  readonly openChangeRequestLink: (
    event: Pick<
      ReactMouseEvent<HTMLElement>,
      "preventDefault" | "stopPropagation" | "metaKey" | "ctrlKey"
    >,
    targetUrl: string,
    targetThreadRef?: ScopedThreadRef,
    targetEnvironmentId?: EnvironmentId,
  ) => boolean;
  readonly openDeferredMarkdownLink: (
    url: string,
    options?: {
      readonly event?: { readonly metaKey: boolean; readonly ctrlKey: boolean };
      readonly threadRef?: ScopedThreadRef | undefined;
    },
  ) => Promise<void>;
  readonly openExternalLinkInPreview: (url: string) => Promise<AtomCommandResult<void, unknown>>;
  readonly openMarkdownMedia: (
    source: string,
    resolvedFilePath?: string,
    clickedImage?: HTMLImageElement | null,
  ) => void;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly pullRequestRepositoryUrl: string | undefined;
  readonly linkedThreadPullRequestFor: (
    href: string,
  ) => (ThreadPullRequestKey & { readonly url: string }) | null;
  readonly resolveThreadPullRequest: (
    href: string,
  ) => (ThreadPullRequestKey & { readonly url: string }) | null;
  readonly resolvedTheme: "light" | "dark";
  readonly serverConfig:
    | {
        readonly environment: {
          readonly capabilities: {
            readonly pullRequests?: boolean;
            readonly windowsDrivePaths?: boolean;
          };
        };
        readonly settings?: {
          readonly aperture?: { readonly enabled: boolean; readonly webUrl: string };
        };
      }
    | null
    | undefined;
  readonly userMessage: boolean;
  readonly skills: ReadonlyArray<ServerProviderSkill>;
  readonly text: string;
  readonly threadRef: ScopedThreadRef | undefined;
  readonly updateThreadPullRequestLink: (href: string, linked: boolean) => Promise<void>;
}

interface ChatMarkdownState {
  readonly componentState: ChatMarkdownComponentState;
  readonly handleCopy: (event: ReactClipboardEvent<HTMLDivElement>) => void;
  readonly markdownRef: React.RefObject<HTMLDivElement | null>;
  readonly markdownUrlTransform: (href: string) => string;
  readonly localMediaPreview: ExpandedImagePreview | null;
  readonly setLocalMediaPreview: (preview: ExpandedImagePreview | null) => void;
}

const EMPTY_MARKDOWN_SKILLS: ReadonlyArray<ServerProviderSkill> = [];
const EMPTY_MATH_MACROS: Readonly<Record<string, string>> = Object.freeze({});
const EMPTY_MATH_MACROS_ATOM = Atom.make(
  AsyncResult.initial<ProjectMathMacrosResult, never>(false),
).pipe(Atom.withLabel("web:chat-markdown:math-macros:empty"));
const isProjectMathMacrosResult = Schema.is(ProjectMathMacrosResult);
const SAFE_MARKDOWN_URL_PROTOCOL = /^(?:https?|ircs?|mailto|xmpp)$/iu;
export interface ChatMarkdownProps {
  text: string;
  cwd: string | undefined;
  threadRef?: ScopedThreadRef | undefined;
  /** Panel that receives pull request links, including the standalone PR view. */
  pullRequestPanelRef?: ScopedThreadRef | undefined;
  /** Environment that owns non-thread markdown, such as a pull request panel. */
  environmentId?: EnvironmentId | undefined;
  onTaskListChange?: ((input: { markerOffset: number; checked: boolean }) => void) | undefined;
  isStreaming?: boolean;
  /** The whole of a text that came in live is on screen. */
  onDrawn?: (() => void) | undefined;
  /** Wrap the words of the streaming block so arriving words fade in (the minimal style animates them). */
  streamWordFade?: boolean;
  /** Enable rendered previews for closed Markdown fences in assistant replies. */
  previewMarkdownFences?: boolean;
  skills?: ReadonlyArray<ServerProviderSkill>;
  className?: string;
  /** Treat single newlines as hard breaks — chat-style user input. */
  lineBreaks?: boolean;
  /** Parse sanitized raw HTML instead of displaying its source text. */
  parseRawHtml?: boolean;
  /** Append a prompt that invokes a newly created artifact-template skill. */
  onUseArtifactTemplate?: ((template: CodexArtifactTemplate) => void) | undefined;
  onRunShellCommand?: ((command: string) => void) | undefined;
  /** Directory that anchors relative links and images; defaults to `cwd`. Set
      to the file's own directory when rendering a markdown file. */
  imageBaseDir?: string | undefined;
  onImageExpand?: ((preview: ExpandedImagePreview) => void) | undefined;
  pullRequestRepositoryUrl?: string | undefined;
  /** Renders a `t3-context://` link as a chip; without it the link shows its label as text. */
  renderContextReference?: ((reference: ChatMarkdownContextReference) => ReactNode) | undefined;
  /** Loads source-control-hosted media through `cwd`'s credential, which a private repository's
      uploads need; without it those images and videos load unauthenticated and 404. */
  sourceControlMedia?: boolean | undefined;
  /** The repository the media belongs to, when `cwd` alone does not identify it. */
  sourceControlMediaRepository?: string | undefined;
  /** Levels added to each markdown heading in the accessibility tree so the
      text nests under the heading that introduces it, such as a chat message's
      author. Rendered tags and their styling are unchanged. */
  headingLevelOffset?: number | undefined;
  /** Optional explicit KaTeX macros map; when omitted, macros are loaded from the environment. */
  mathMacros?: Readonly<Record<string, string>> | undefined;
  /** Upstream ChatMarkdown compatibility fields used by compact or cached callers. */
  renderInsights?: boolean | undefined;
  inline?: boolean | undefined;
  agentDirectories?: (() => ReadonlyArray<string>) | undefined;
  streamingId?: string | undefined;
  workspaceMutationId?: string | null | undefined;
  extensions?: MarkdownExtensions | undefined;
}

export interface ChatMarkdownContextReference {
  kind: string;
  contextId: string;
  label: string;
  leading?: boolean | undefined;
  trailing?: boolean | undefined;
}

interface MarkdownActionFailureContext {
  readonly operation: string;
  readonly target?: string;
  readonly format?: "markdown" | "csv" | "html" | "png" | "chat";
  readonly language?: string;
  readonly fenceTitle?: string;
  readonly copyTarget?: string;
}

export function reportMarkdownActionFailure(
  context: MarkdownActionFailureContext,
  cause: unknown,
): void {
  console.error("[chat-markdown] action failed", context, cause);
}
export function useChatMarkdownState({
  text,
  extensions,
  cwd,
  agentDirectories,
  threadRef,
  pullRequestPanelRef,
  pullRequestRepositoryUrl,
  environmentId: explicitEnvironmentId,
  onTaskListChange,
  isStreaming = false,
  skills = EMPTY_MARKDOWN_SKILLS,
  onUseArtifactTemplate,
  onRunShellCommand,
  imageBaseDir,
  onImageExpand,
  renderContextReference,
  headingLevelOffset = 0,
  mathMacros: explicitMathMacros,
  sourceControlMedia = false,
  sourceControlMediaRepository,
  previewMarkdownFences = false,
}: ChatMarkdownProps): ChatMarkdownState {
  const gt = useGT();
  const { resolvedTheme } = useTheme();
  const mediaScopeKey = [
    threadRef?.environmentId,
    threadRef?.threadId,
    explicitEnvironmentId,
    cwd,
    imageBaseDir,
  ].join("\u0000");
  const [localMedia, setLocalMedia] = useState<{
    scope: string;
    preview: ExpandedImagePreview;
  } | null>(null);
  const localMediaPreview = localMedia?.scope === mediaScopeKey ? localMedia.preview : null;
  const setLocalMediaPreview = (preview: ExpandedImagePreview | null) => {
    setLocalMedia(preview ? { scope: mediaScopeKey, preview } : null);
  };
  const expandMedia = onImageExpand ?? setLocalMediaPreview;
  const mediaRequestId = useRef(0);
  const markdownRef = useRef<HTMLDivElement>(null);
  const [codeWrapOverrides, setCodeWrapOverrides] = useState<ReadonlyMap<number, boolean>>(
    () => new Map(),
  );
  const [detailsOpenOverrides, setDetailsOpenOverrides] = useState<ReadonlyMap<string, boolean>>(
    () => new Map(),
  );
  const setCodeWrapOverride = (sourceOffset: number, wrapped: boolean) => {
    setCodeWrapOverrides((previous) => new Map(previous).set(sourceOffset, wrapped));
  };
  const setDetailsOpenOverride = (nodeId: string, isOpen: boolean) => {
    setDetailsOpenOverrides((previous) => new Map(previous).set(nodeId, isOpen));
  };
  const [mediaScope, setMediaScope] = useState(mediaScopeKey);
  if (mediaScope !== mediaScopeKey) {
    setMediaScope(mediaScopeKey);
    setLocalMedia(null);
  }
  // Layout cleanup blocks stale requests from reaching onImageExpand before paint.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Invalidates media requests still loading for the previous scope before paint.
  useLayoutEffect(
    () => () => {
      mediaRequestId.current += 1;
    },
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Leaving the scope invalidates media requests still loading for it.
    [mediaScopeKey],
  );
  const createAssetUrl = useAtomQueryRunner(assetEnvironment.createUrl, {
    reportFailure: false,
    refresh: true,
  });
  const getFilesystemMetadata = useAtomQueryRunner(filesystemEnvironment.getMetadata, {
    reportFailure: false,
    refresh: true,
  });
  const searchProjectEntries = useAtomQueryRunner(projectEnvironment.searchEntries, {
    reportFailure: false,
  });
  const openPreview = useAtomCommand(previewEnvironment.open, {
    reportFailure: false,
  });
  const pullRequestLinking = usePullRequestLinking(threadRef?.environmentId);
  const environmentId = threadRef?.environmentId ?? explicitEnvironmentId ?? null;
  const downloadFile = useFileDownload(environmentId);
  const canOperateHost = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canReadFilesystem = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const textMayContainMath = text.includes("$") || text.includes("\\(") || text.includes("\\[");
  const mathMacrosAtom =
    explicitMathMacros === undefined &&
    textMayContainMath &&
    environmentId !== null &&
    canReadFilesystem
      ? projectMathMacros({
          environmentId,
          input: cwd !== undefined && cwd.trim().length > 0 ? { cwd } : {},
        })
      : EMPTY_MATH_MACROS_ATOM;
  const mathMacrosResult = useAtomValue(mathMacrosAtom);
  const mathMacrosValue = AsyncResult.isAsyncResult(mathMacrosResult)
    ? Option.getOrNull(AsyncResult.value(mathMacrosResult))
    : null;
  const mathMacros =
    explicitMathMacros ??
    (isProjectMathMacrosResult(mathMacrosValue) ? mathMacrosValue.macros : EMPTY_MATH_MACROS);
  const canOperatePreview = useEnvironmentScope(environmentId, AuthPreviewOperateScope);
  const remoteOpen = useRemoteOpenResolution(environmentId);
  const canUseShellActions = canUseMarkdownFileHostActions(
    canOperateHost,
    environmentId,
    remoteOpen.state.mode,
    remoteOpen.isResolved,
  );
  const preparedConnection = usePreparedConnection(environmentId);
  const openMarkdownMedia = (
    source: string,
    resolvedFilePath?: string | Promise<string>,
    clickedImage?: HTMLImageElement | null,
  ) => {
    const requestId = ++mediaRequestId.current;
    void Promise.resolve(resolvedFilePath)
      .then((path) =>
        resolveMarkdownMediaPreview({
          source,
          resolvedFilePath: path,
          cwd,
          threadRef,
          httpBaseUrl:
            environmentId === null ? undefined : readPreparedConnection(environmentId)?.httpBaseUrl,
          createAssetUrl,
          onOpenFile: threadRef
            ? (filePath) => useRightPanelStore.getState().openFile(threadRef, filePath)
            : undefined,
        }),
      )
      .then(
        (preview) => {
          if (preview && mediaRequestId.current === requestId) {
            const selected = preview.images[preview.index];
            expandMedia(
              selected && selected.type !== "video" && markdownRef.current
                ? markdownImageGallery(clickedImage ?? markdownRef.current, selected)
                : preview,
            );
          }
        },
        (error: unknown) => {
          if (mediaRequestId.current !== requestId) return;
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt`Media unavailable`,
              description:
                error instanceof Error
                  ? error.message
                  : gt`The file could not be loaded. It may have been moved or deleted.`,
            }),
          );
        },
      );
  };
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const projects = useProjects();
  const availableEditors = serverConfig?.availableEditors ?? [];
  const [preferredEditor] = usePreferredEditor(availableEditors);
  const preferredEditorMenuLabel = openInEditorMenuLabel(preferredEditor);
  const openInPreferredEditor = useOpenInPreferredEditor(environmentId, availableEditors);
  const openInEditor = useAtomCommand(shellEnvironment.openInEditor, {
    reportFailure: false,
  });
  const revealInFileManagerLabel =
    environmentId !== null &&
    serverConfig?.shellRevealInFileManager === true &&
    serverConfig.availableEditors.includes("file-manager")
      ? serverConfig.shellRevealInFileManagerKind === undefined
        ? revealInFileExplorerLabelForOs(serverConfig.environment.platform.os)
        : revealInFileExplorerLabelForKind(serverConfig.shellRevealInFileManagerKind)
      : undefined;
  const revealFileInFileManager = (filePath: string) => {
    if (environmentId === null) {
      return Promise.resolve(
        AsyncResult.failure<void, PreferredEditorEnvironmentRequiredError>(
          Cause.fail(new PreferredEditorEnvironmentRequiredError({ targetPath: filePath })),
        ),
      );
    }
    if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) {
      return Promise.resolve(
        AsyncResult.failure<void, Error>(
          Cause.fail(new Error(gt`This connection cannot reveal files on this environment.`)),
        ),
      );
    }
    return openInEditor({
      environmentId,
      input: { cwd: filePath, editor: "file-manager", reveal: true },
    });
  };
  const codeTheme = useCodeThemeOverride();
  const diffThemeName = codeTheme?.theme ?? resolveDiffThemeName(resolvedTheme);
  const markdownFileLinkMetaByHref = new Map<string, MarkdownFileLinkMeta>();
  for (const href of extractMarkdownLinkHrefs(renderCodexInlineDirectivesAsMarkdown(text))) {
    if (parseComposerContextHref(href)) continue;
    const normalizedHref = normalizeMarkdownLinkHrefKey(href);
    if (markdownFileLinkMetaByHref.has(normalizedHref)) continue;
    const meta = resolveMarkdownFileLinkMeta(normalizedHref, cwd, imageBaseDir ?? cwd);
    if (meta) markdownFileLinkMetaByHref.set(normalizedHref, meta);
  }
  const inlineCodeFileLinkMetaByText = new Map<string, MarkdownFileLinkMeta>();
  for (const span of extractInlineCodeSpans(text)) {
    if (inlineCodeFileLinkMetaByText.has(span)) continue;
    const meta = resolveInlineCodeFileLinkMeta(span, cwd, imageBaseDir ?? cwd);
    if (meta) inlineCodeFileLinkMetaByText.set(span, meta);
  }
  const filePaths = [
    ...[...markdownFileLinkMetaByHref.values()].map((meta) => meta.filePath),
    ...[...inlineCodeFileLinkMetaByText.values()].map((meta) => meta.filePath),
  ];
  const fileLinkParentSuffixByPath = buildFileLinkParentSuffixByPath(filePaths);
  const markdownUrlTransform = (href: string) => {
    if (parseAssistantCitationHref(href)) return href;
    if (parseComposerContextHref(href)) return href;
    if (parseThreadLinkHref(href)) return href;
    if (
      /^(?:cursor|vscode):\/\/file\//iu.test(href) ||
      isWindowsDrivePathHref(href) ||
      parseMarkdownSandboxFileLink(href)
    )
      return href;
    const fileHref = rewriteMarkdownFileUriHref(href);
    if (fileHref) return fileHref;
    // Same allowlist as react-markdown's defaultUrlTransform: relative URLs or safe protocols only.
    const colon = href.indexOf(":");
    const pathBoundary = href.search(/[/?#]/u);
    if (colon === -1 || (pathBoundary !== -1 && colon > pathBoundary)) return href;
    return SAFE_MARKDOWN_URL_PROTOCOL.test(href.slice(0, colon)) ? href : "";
  };
  // Re-emit highlighted content as markdown so copying out of the rendered
  // view keeps links, emphasis, lists, and code fences intact.
  const handleCopy = (event: ReactClipboardEvent<HTMLDivElement>) => {
    const selection = event.currentTarget.ownerDocument.getSelection();
    if (!selection || selection.isCollapsed || !event.clipboardData) return;
    const payload = chatMarkdownClipboardPayload(selection);
    if (!payload) return;
    event.preventDefault();
    event.clipboardData.setData("text/plain", payload.text);
    const fragment = event.clipboardData.getData(COMPOSER_CONTEXT_CLIPBOARD_MIME);
    event.clipboardData.setData(
      "text/html",
      fragment
        ? encodeComposerContextClipboardHtml(payload.text, fragment, payload.html)
        : payload.html,
    );
  };
  const openChangeRequestLink = useOpenChangeRequestLink(threadRef, pullRequestPanelRef);
  const openDeferredMarkdownLink = useOpenLink(threadRef);
  // Subscribed rather than read at click time: the anchor has to decide
  // synchronously whether to intercept its `_blank`, and a subscription is what
  // makes a persisted "app" apply once settings hydrate after launch.
  const linkTargetPreference = useClientSettings((settings) => settings.browserLinkTarget);
  const resolveThreadPullRequest = (
    href: string,
  ): (ThreadPullRequestKey & { readonly url: string }) | null => {
    if (
      threadRef === undefined ||
      readThreadShell(threadRef) === null ||
      !pullRequestLinking.canLink(href)
    ) {
      return null;
    }
    const parsed = sourceControlClients.parseChangeRequestUrl(href)?.link;
    return parsed === undefined ? null : { ...parsed, url: href };
  };
  const linkedThreadPullRequestFor = (href: string) => {
    if (threadRef === undefined || !pullRequestLinking.isLinked(readThreadShell(threadRef), href))
      return null;
    const parsed = sourceControlClients.parseChangeRequestUrl(href)?.link;
    return parsed === undefined ? null : { ...parsed, url: href };
  };
  const updateThreadPullRequestLink = async (href: string, linked: boolean) => {
    if (threadRef === undefined || (!linked && linkedThreadPullRequestFor(href) === null)) return;
    await updateThreadLinkIfAuthorized(
      () => readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope),
      () => pullRequestLinking.changeLink(threadRef, href, linked),
    );
  };
  const openExternalLinkInPreview = (url: string) => {
    if (!threadRef || !canOperatePreview) {
      return Promise.resolve(
        AsyncResult.failure<void, BrowserPreviewUnavailableError>(
          Cause.fail(
            new BrowserPreviewUnavailableError({
              message: gt`Preview access is unavailable for this client.`,
            }),
          ),
        ),
      );
    }
    return openUrlInPreview({ threadRef, url, openPreview }).then((result) => {
      if (result._tag === "Success") recordVisitForThread(threadRef, url);
      else if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        if (isBrowserSettingsReadError(error)) {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt`Unable to open link in browser`,
              description: error.message,
            }),
          );
        }
      }
      return result;
    });
  };
  const openMarkdownFileInPreview = (path: string) => {
    if (!threadRef || !canOperatePreview || preparedConnection._tag === "None") {
      return Promise.resolve(
        AsyncResult.failure<void, BrowserPreviewUnavailableError>(
          Cause.fail(
            new BrowserPreviewUnavailableError({
              message: gt`Environment is not connected.`,
            }),
          ),
        ),
      );
    }
    return openFileInPreview({
      threadRef,
      filePath: path,
      workspaceRoot: cwd,
      httpBaseUrl: preparedConnection.value.httpBaseUrl,
      createAssetUrl,
      openPreview,
    });
  };
  const findWorkspaceBasenameMatch = async (workspaceRelativePath: string) => {
    if (
      !cwd ||
      environmentId === null ||
      !readEnvironmentScope(environmentId, AuthFilesystemReadScope) ||
      !needsWorkspaceBasenameLookup(workspaceRelativePath)
    ) {
      return null;
    }
    const result = await searchProjectEntries({
      environmentId,
      input: {
        cwd,
        query: workspaceRelativePath,
        limit: WORKSPACE_BASENAME_LOOKUP_LIMIT,
        kind: "file",
      },
    });
    const match =
      result._tag === "Success"
        ? pickWorkspaceBasenameMatch(workspaceRelativePath, result.value.entries)
        : null;
    if (match !== null || !agentDirectories) return match;
    const roots = agentDirectories().filter((root) => root !== cwd);
    if (roots.length === 0) return null;
    // A missed index entry must not let another checkout shadow a local file.
    const paths = [cwd, ...roots].map((root) =>
      resolveWorkspaceFilePath(workspaceRelativePath, root),
    );
    const metadata = await getFilesystemMetadata({ environmentId, input: { paths } });
    if (metadata._tag !== "Success" || metadata.value.entries[0] !== null) return null;
    return paths.find((_, index) => metadata.value.entries[index]?.kind === "file") ?? null;
  };
  // A bare filename resolves to the workspace root, which is rarely where the
  // file is, so ask the index before opening. Absolute host paths open as-is.
  const openFileInPanel = (panelPath: string, line: number | undefined) => {
    if (!threadRef) return;
    // Claimed on every open so a synchronous one supersedes a lookup already
    // in flight.
    const isLatestLookup = claimWorkspaceBasenameLookup();
    const shell = readThreadShell(threadRef);
    const panelRoot =
      shell?.worktreePath ??
      projects.find(
        (project) => project.environmentId === environmentId && project.id === shell?.projectId,
      )?.workspaceRoot;
    const openAt = (path: string) =>
      useRightPanelStore
        .getState()
        .openFile(
          threadRef,
          cwd && panelRoot && cwd !== panelRoot ? resolveWorkspaceFilePath(path, cwd) : path,
          line,
        );
    if (!cwd || !needsWorkspaceBasenameLookup(panelPath)) {
      openAt(panelPath);
      return;
    }
    void (async () => {
      const match = await findWorkspaceBasenameMatch(panelPath);
      if (!isLatestLookup()) return;
      openAt(match ?? panelPath);
    })();
  };
  const revealMarkdownFileInFileManager = async (fileLinkMeta: MarkdownFileLinkMeta) => {
    const workspaceRelativePath = fileLinkMeta.workspaceRelativePath;
    const match = workspaceRelativePath
      ? await findWorkspaceBasenameMatch(workspaceRelativePath)
      : null;
    const filePath = match && cwd ? resolvePathLinkTarget(match, cwd) : fileLinkMeta.filePath;
    return revealFileInFileManager(filePath);
  };
  const fileLinkChip = (
    fileLinkMeta: MarkdownFileLinkMeta,
    copyMarkdown: string,
    mediaSource?: string,
    linkLabel?: ReactNode,
  ) => {
    const resolveHostPath = () =>
      resolveMarkdownFileHostPath({
        meta: fileLinkMeta,
        cwd,
        findWorkspaceMatch: findWorkspaceBasenameMatch,
      });
    const parentSuffix = fileLinkParentSuffixByPath.get(
      fileLinkMeta.filePath.replaceAll("\\", "/"),
    );
    const labelParts = [fileLinkMeta.basename];
    if (typeof parentSuffix === "string" && parentSuffix.length > 0) {
      labelParts.push(parentSuffix);
    }
    if (fileLinkMeta.line) {
      labelParts.push(
        `L${fileLinkMeta.line}${fileLinkMeta.column ? `:C${fileLinkMeta.column}` : ""}`,
      );
    }
    const mediaPath = mediaSource ?? fileLinkMeta.filePath;
    const canPreviewMedia =
      mediaMimeTypeFromExtension(
        fileLinkMeta.basename.slice(fileLinkMeta.basename.lastIndexOf(".")),
      ) !== null;
    // Explicit trailing separators identify directories even when the name has
    // a media extension; other host media keeps its expanded preview.
    const panelPath =
      fileLinkMeta.workspaceRelativePath ??
      ((!canPreviewMedia || /[\\/]+$/.test(fileLinkMeta.filePath)) &&
      isAbsolutePath(fileLinkMeta.filePath)
        ? fileLinkMeta.filePath
        : null);

    const linkProps = {
      href: fileLinkMeta.targetPath,
      targetPath: fileLinkMeta.targetPath,
      iconPath: fileLinkMeta.filePath,
      panelPath,
      line: fileLinkMeta.line,
      label: labelParts.join(" · "),
      copyMarkdown,
      theme: resolvedTheme,
      environmentId,
      threadRef,
      onOpenInPanel: openFileInPanel,
      onOpenMedia:
        threadRef && canPreviewMedia
          ? () =>
              openMarkdownMedia(
                mediaPath,
                resolveHostPath().then((host) => host.absolutePath),
              )
          : undefined,
      openInEditorMenuLabel: preferredEditorMenuLabel,
      onReveal:
        canUseShellActions && revealInFileManagerLabel !== undefined
          ? () => revealMarkdownFileInFileManager(fileLinkMeta)
          : undefined,
      onDownload:
        downloadFile && cwd && !/[\\/]+$/.test(fileLinkMeta.filePath)
          ? () => downloadFile(cwd, fileLinkMeta.filePath)
          : undefined,
      revealLabel: revealInFileManagerLabel,
      onOpenInBrowser:
        threadRef &&
        canOperatePreview &&
        isPreviewAvailableFor(threadRef.environmentId) &&
        isBrowserPreviewFile(fileLinkMeta.filePath)
          ? () => openMarkdownFileInPreview(fileLinkMeta.filePath)
          : undefined,
    };
    if (linkLabel !== undefined) {
      return (
        <LabelledFileLink
          {...linkProps}
          workspaceRelativePath={fileLinkMeta.workspaceRelativePath}
          spoken={false}
          onOpen={
            canUseShellActions
              ? async () =>
                  openInPreferredEditor(
                    markdownFileEditorTarget(fileLinkMeta, await resolveHostPath()),
                  )
              : undefined
          }
          resolveDragPath={async () => (await resolveHostPath()).absolutePath}
          resolveCopyPaths={async () =>
            markdownFileCopyPaths(fileLinkMeta, await resolveHostPath(), cwd)
          }
        >
          {linkLabel}
        </LabelledFileLink>
      );
    }
    return (
      <MarkdownFileLink
        {...linkProps}
        displayPath={fileLinkMeta.displayPath}
        reportMarkdownActionFailure={reportMarkdownActionFailure}
        onOpen={canUseShellActions ? openInPreferredEditor : undefined}
      />
    );
  };

  const componentState: ChatMarkdownComponentState = {
    reportMarkdownActionFailure,
    canOperateHost,
    canOperatePreview,
    cwd,
    diffThemeName,
    environmentId,
    expandMedia,
    fileLinkChip,
    sourceControlMedia,
    sourceControlMediaRepository,
    renderContextReference,
    headingLevelOffset,
    imageBaseDir,
    inlineCodeFileLinkMetaByText,
    isStreaming,
    linkTargetPreference,
    previewMarkdownFences,
    mathMacros,
    markdownFileLinkMetaByHref,
    codeWrapOverrides,
    setCodeWrapOverride,
    detailsOpenOverrides,
    setDetailsOpenOverride,
    onTaskListChange,
    onUseArtifactTemplate,
    onRunShellCommand,
    openChangeRequestLink,
    openDeferredMarkdownLink,
    openExternalLinkInPreview,
    openMarkdownMedia,
    projects,
    pullRequestRepositoryUrl,
    linkedThreadPullRequestFor,
    resolveThreadPullRequest,
    resolvedTheme,
    serverConfig,
    skills,
    text,
    userMessage: extensions?.userMessage === true,
    threadRef,
    updateThreadPullRequestLink,
  };
  return {
    componentState,
    handleCopy,
    markdownRef,
    markdownUrlTransform,
    localMediaPreview,
    setLocalMediaPreview,
  };
}
export const ChatMarkdownRendererContext = React.createContext<ChatMarkdownComponentState | null>(
  null,
);

export function useChatMarkdownRendererState(): ChatMarkdownComponentState {
  const state = React.use(ChatMarkdownRendererContext);
  if (state === null) throw new Error("Chat markdown components require a renderer context.");
  return state;
}
