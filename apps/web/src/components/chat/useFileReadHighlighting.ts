import {
  getFiletypeFromFileName,
  type DiffsHighlighter,
  type SupportedLanguages,
} from "@pierre/diffs";
import type { FileReadExcerpt } from "@t3tools/client-runtime/work-log/item-detail";
import { startTransition, useCallback, useState } from "react";

import { useTheme } from "../../hooks/useTheme";
import { resolveDiffThemeName } from "../../lib/diffRendering";
import { getSyntaxHighlighterPromise } from "../../lib/syntaxHighlighting";

export const FILE_READ_HIGHLIGHT_CHUNK_SIZE = 24;

const MAX_HIGHLIGHT_LINE_LENGTH = 1_000;

export interface FileReadToken {
  readonly content: string;
  readonly offset: number;
  readonly color?: string | undefined;
}

export type FileReadHighlightedChunk = ReadonlyArray<ReadonlyArray<FileReadToken> | undefined>;

interface FileReadHighlight {
  readonly excerpt: FileReadExcerpt;
  readonly theme: string;
  readonly chunks: ReadonlyArray<FileReadHighlightedChunk>;
}

export function useFileReadHighlighting(excerpt: FileReadExcerpt) {
  const { resolvedTheme } = useTheme();
  const theme = resolveDiffThemeName(resolvedTheme);
  const [highlight, setHighlight] = useState<FileReadHighlight>();

  const attachViewport = useCallback(
    (root: HTMLDivElement | null) => {
      const language = getFiletypeFromFileName(excerpt.path);
      if (!root || language === "text") return;

      const source = excerpt.lines;
      const chunkSize = FILE_READ_HIGHLIGHT_CHUNK_SIZE;
      const chunks: FileReadHighlightedChunk[] = [];
      let lineCount = 0;
      let requestedLineCount = Math.min(chunkSize, source.length);
      let frame: number | undefined;
      let highlighter: DiffsHighlighter | undefined;
      let stopped = false;
      const observer = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            const end = Number(entry.target.getAttribute("data-file-read-chunk-end"));
            requestedLineCount = Math.max(requestedLineCount, end);
            observer.unobserve(entry.target);
          }
          schedule();
        },
        { root },
      );

      function stop() {
        if (stopped) return;
        stopped = true;
        if (frame !== undefined) cancelAnimationFrame(frame);
        observer.disconnect();
      }

      function schedule() {
        const activeHighlighter = highlighter;
        if (
          stopped ||
          !activeHighlighter ||
          frame !== undefined ||
          lineCount >= requestedLineCount
        ) {
          return;
        }
        frame = requestAnimationFrame(() => {
          highlightChunk(activeHighlighter);
        });
      }

      function highlightChunk(activeHighlighter: DiffsHighlighter) {
        const start = lineCount;
        const end = Math.min(start + chunkSize, requestedLineCount);
        try {
          const slice = source.slice(start, end);
          const batchText = slice
            .map((line) => (line.length > MAX_HIGHLIGHT_LINE_LENGTH ? "" : line))
            .join("\n");
          const loaded = activeHighlighter.getLoadedLanguages();
          const lang: SupportedLanguages = loaded.includes(language) ? language : "text";
          const { tokens } = activeHighlighter.codeToTokens(batchText, { lang, theme });
          if (stopped) return;
          if (tokens.length !== end - start) {
            stop();
            return;
          }
          const lines: Array<FileReadHighlightedChunk[number]> = tokens.map((lineTokens, idx) => {
            const rawLine = slice[idx];
            if (rawLine === undefined || rawLine.length > MAX_HIGHLIGHT_LINE_LENGTH) {
              return undefined;
            }
            return lineTokens.map((part) => part.content).join("") === rawLine
              ? lineTokens
              : undefined;
          });
          lineCount = end;
          chunks.push(lines);
          const next = { excerpt, theme, chunks: chunks.slice() };
          startTransition(() => setHighlight(next));
          if (end === source.length) stop();
        } catch {
          stop();
          return;
        }
        frame = undefined;
        schedule();
      }

      for (const chunk of root.querySelectorAll("[data-file-read-chunk-end]")) {
        observer.observe(chunk);
      }
      void getSyntaxHighlighterPromise(language, theme)
        .then((loadedHighlighter) => {
          if (stopped) return;
          highlighter = loadedHighlighter;
          schedule();
        })
        .catch(stop);
      return stop;
    },
    [excerpt, theme],
  );

  return {
    attachViewport,
    highlighted:
      highlight?.excerpt === excerpt && highlight.theme === theme ? highlight.chunks : undefined,
  };
}
