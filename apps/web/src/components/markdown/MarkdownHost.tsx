import {
  MarkdownBlocksRenderer,
  StreamingMarkdown,
  type StreamingMarkdownHandle,
} from "@stream-mdx/react";
import type { Block, UrlTransform } from "@stream-mdx/core";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ReactElement,
} from "react";
import { RenderErrorBoundary } from "../RenderErrorBoundary";
import { CHAT_MARKDOWN_PRESENTATIONS } from "./presentations";
import {
  compileKmMarkdownSnapshot,
  createKmMarkdownAppendStream,
  createKmMarkdownWorker,
  kmMarkdownSnapshotCache,
  kmMarkdownSnapshotCacheKey,
  useKmMarkdownRenderConfig,
  type KmMarkdownRenderConfig,
  type KmMarkdownRenderOptions,
} from "./markdownRuntime";
import { WIDGET_CONTENT_COMPONENTS } from "./widgetContentComponents";

export interface MarkdownHostProps extends KmMarkdownRenderOptions {
  readonly text: string;
  readonly fallback: ReactElement;
  readonly urlTransform?: UrlTransform;
  /** The whole of a text that came in live is on screen. */
  readonly onDrawn?: () => void;
}

const widgetStart = new RegExp(`<(${Object.keys(WIDGET_CONTENT_COMPONENTS).join("|")})(?=[\\s/>])`);

export function MarkdownHost({
  text,
  urlTransform,
  fallback,
  onDrawn,
  ...options
}: MarkdownHostProps) {
  const config = useKmMarkdownRenderConfig({
    ...options,
    widgets: !!options.widgets && widgetStart.test(text),
    ...(urlTransform === undefined ? {} : { urlTransform }),
  });
  const [streamingAtMount] = useState(options.isStreaming);

  return (
    <RenderErrorBoundary fallback={fallback} resetKeys={[text]}>
      {streamingAtMount ? (
        <StreamingMarkdownHost
          text={text}
          config={config}
          isStreaming={options.isStreaming}
          fallback={fallback}
          onDrawn={onDrawn}
        />
      ) : (
        <SnapshotMarkdownHost text={text} config={config} fallback={fallback} />
      )}
    </RenderErrorBoundary>
  );
}

function StreamingMarkdownHost({
  text,
  config,
  isStreaming,
  fallback,
  onDrawn,
}: {
  readonly text: string;
  readonly config: KmMarkdownRenderConfig;
  readonly isStreaming: boolean;
  readonly fallback: ReactElement;
  readonly onDrawn: (() => void) | undefined;
}) {
  const [failed, setFailed] = useState(false);
  const workerAvailable = typeof window !== "undefined" && typeof Worker !== "undefined";
  const [storedStream, setStoredStream] = useState(() =>
    createKmMarkdownAppendStream(text, !isStreaming),
  );
  const renderer = useRef<StreamingMarkdownHandle>(null);
  const pending = useRef<HTMLDivElement>(null);
  const [previousBlocks, setPreviousBlocks] = useState<readonly Block[] | null>(null);
  const [settledSnapshot, setSettledSnapshot] = useState<{
    readonly key: string;
    readonly blocks: Block[];
  } | null>(null);
  let stream = storedStream;
  if (!text.startsWith(stream.sent) || (stream.closed && text !== stream.sent)) {
    stream = createKmMarkdownAppendStream(text, !isStreaming);
    setStoredStream(stream);
    if (!text.trim()) setPreviousBlocks(null);
  }
  const wasStreaming = useRef(isStreaming);
  const lastStream = useRef(stream);
  const finalTextPending = !isStreaming && text !== stream.sent;
  const snapshotKey = kmMarkdownSnapshotCacheKey(text, config);
  const cachedSnapshot = finalTextPending ? kmMarkdownSnapshotCache.get(snapshotKey) : undefined;
  const finalBlocks = finalTextPending
    ? (cachedSnapshot ??
      (settledSnapshot?.key === snapshotKey ? settledSnapshot.blocks : undefined))
    : undefined;

  // A correction restarts the append-only worker. Keep the last rendered blocks
  // in place until the new ones commit, without re-parsing the reply on the main thread.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Capture the renderer before its passive stream reset.
  useLayoutEffect(() => {
    if (lastStream.current === stream) return;
    lastStream.current = stream;
    if (!stream.sent.trim()) return;
    const blocks = renderer.current?.getState().blocks;
    if (blocks?.length) setPreviousBlocks(blocks);
  }, [stream]);

  // The worker reports a flush before React commits the replacement blocks.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Drop the snapshot on the first insertion, not the reset that removes the old blocks.
  useLayoutEffect(() => {
    if (!previousBlocks) return;
    const output = pending.current?.nextElementSibling;
    if (!output) return;
    const observer = new MutationObserver(() => {
      if (output.hasChildNodes()) setPreviousBlocks(null);
    });
    observer.observe(output, { childList: true });
    return () => observer.disconnect();
  }, [previousBlocks]);

  const requestFinalSnapshot = useEffectEvent((key: string) => {
    const request = new AbortController();
    void compileKmMarkdownSnapshot(text, config, request.signal, key).then(
      (blocks) => {
        if (!request.signal.aborted) setSettledSnapshot({ key, blocks });
      },
      (error: unknown) => {
        if (request.signal.aborted) return;
        setFailed(true);
        if (!(error instanceof Error && error.name === "AbortError")) {
          console.error("[chat-markdown] final snapshot compilation failed", error);
        }
      },
    );
    return () => request.abort();
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Requests a final worker snapshot before replacing the visible stream.
  useEffect(() => {
    if (!finalTextPending || finalBlocks !== undefined) return;
    return requestFinalSnapshot(snapshotKey);
  }, [finalBlocks, finalTextPending, snapshotKey]);

  // Keep the live stream untouched until a complete final snapshot can replace it.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Updates the worker stream resource as Markdown text arrives.
  useLayoutEffect(() => {
    if (isStreaming) stream.push(text.slice(stream.sent.length));
    else if (!finalTextPending || finalBlocks !== undefined || failed) stream.close();
    if (wasStreaming.current && !isStreaming && !finalTextPending) {
      // The row mounts again when it scrolls back in, and then draws from this snapshot.
      void compileKmMarkdownSnapshot(text, config).catch((error: unknown) => {
        console.error("[chat-markdown] snapshot cache seed failed", error);
      });
    }
    wasStreaming.current = isStreaming;
  }, [config, failed, finalBlocks, finalTextPending, isStreaming, stream, text]);

  const reportDrawn = useEffectEvent(() => onDrawn?.());
  const drawn = failed || finalBlocks !== undefined;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Reports the commit, or the worker's last patch, that drew the finished text.
  useLayoutEffect(() => {
    if (isStreaming) return;
    if (drawn) reportDrawn();
    else if (!finalTextPending) void renderer.current?.waitForIdle().then(reportDrawn, reportDrawn);
  }, [drawn, finalTextPending, isStreaming]);

  if (failed) return fallback;
  if (finalBlocks !== undefined) {
    return (
      <MarkdownBlocksRenderer
        blocks={finalBlocks}
        components={CHAT_MARKDOWN_PRESENTATIONS}
        {...(config.contentComponents && { contentComponents: WIDGET_CONTENT_COMPONENTS })}
        urlTransform={config.urlTransform}
        animated={config.animated}
        engines={config.engines}
      />
    );
  }
  return (
    <>
      {previousBlocks ? (
        <div ref={pending} data-markdown-pending="" aria-busy="true" inert>
          <MarkdownBlocksRenderer
            blocks={previousBlocks}
            components={CHAT_MARKDOWN_PRESENTATIONS}
            {...(config.contentComponents && { contentComponents: WIDGET_CONTENT_COMPONENTS })}
            urlTransform={config.urlTransform}
            engines={config.engines}
          />
        </div>
      ) : null}
      <StreamingMarkdown
        ref={renderer}
        {...(previousBlocks ? { style: { display: "none" } } : {})}
        onError={() => setFailed(true)}
        engine={workerAvailable ? "worker" : "main"}
        {...(workerAvailable
          ? { worker: createKmMarkdownWorker }
          : { engineExtensions: config.engineExtensions })}
        stream={stream}
        components={CHAT_MARKDOWN_PRESENTATIONS}
        {...(config.contentComponents && { contentComponents: WIDGET_CONTENT_COMPONENTS })}
        features={config.features}
        mathOptions={config.mathOptions}
        linkDestinations={config.linkDestinations}
        html={config.html}
        themes={config.themes}
        highlightEngine={config.highlightEngine}
        extensionId={config.extensionId}
        {...(config.syntax === undefined ? {} : { syntax: config.syntax })}
        urlTransform={config.urlTransform}
        animated={config.animated}
        engines={config.engines}
        caret={false}
      />
    </>
  );
}

function SnapshotMarkdownHost({
  text,
  config,
  fallback,
}: {
  readonly text: string;
  readonly config: KmMarkdownRenderConfig;
  readonly fallback: ReactElement;
}) {
  const cacheKey = kmMarkdownSnapshotCacheKey(text, config);
  const cached = kmMarkdownSnapshotCache.get(cacheKey);
  const [compiled, setCompiled] = useState<Block[] | undefined>(cached);
  const [recoveryKey, setRecoveryKey] = useState<string | null>(null);
  // Keep the last snapshot visible until its replacement is ready, even after LRU eviction.
  const blocks = cached ?? compiled;

  const requestSnapshot = useEffectEvent((key: string) => {
    if (cached !== undefined && cached === compiled) return;
    const request = new AbortController();
    void compileKmMarkdownSnapshot(text, config, request.signal, key).then(
      (snapshot) => {
        if (request.signal.aborted) return;
        setCompiled(snapshot);
        setRecoveryKey(null);
      },
      (error: unknown) => {
        if (request.signal.aborted) return;
        setRecoveryKey(key);
        if (!(error instanceof Error && error.name === "AbortError")) {
          console.error("[chat-markdown] snapshot compilation failed", error);
        }
      },
    );
    return () => request.abort();
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Hold the worker request until its snapshot key changes or its host unmounts.
  useEffect(() => requestSnapshot(cacheKey), [cacheKey]);

  if (recoveryKey === cacheKey && cached === undefined) return fallback;
  if (blocks === undefined) {
    return (
      <div data-markdown-pending="" aria-busy="true">
        {fallback}
      </div>
    );
  }

  return (
    <MarkdownBlocksRenderer
      blocks={blocks}
      components={CHAT_MARKDOWN_PRESENTATIONS}
      {...(config.contentComponents && { contentComponents: WIDGET_CONTENT_COMPONENTS })}
      urlTransform={config.urlTransform}
      animated={config.animated}
      engines={config.engines}
    />
  );
}
