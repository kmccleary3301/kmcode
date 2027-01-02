import { mediaKindFromPath } from "./mediaPreview.ts";
import { collectToolFilePaths } from "./toolActivity.ts";

/** How a model took in a file it was handed as media rather than as text. */
export type ToolMediaKind = "image" | "video" | "audio";

export interface ToolMedia {
  readonly kind: ToolMediaKind;
  /** The file it opened; absent when the harness only passes an upload reference. */
  readonly path: string | undefined;
}

const FILE_READING_TOOLS = new Set(["read", "readfile", "readmediafile", "view", "viewfile"]);
/** Ranges and modes a harness lets an agent append to a path: `clip.mp4:raw`, `clip.mp4:0-2.5`. */
const PATH_SELECTOR = /(?<=\.[a-z0-9]+)(?::(?:raw|conflicts|[-+\d.,]+))+$/iu;

function onlyAudio(input: Record<string, unknown> | undefined): boolean {
  const modalities = input?.modalities;
  return (
    input?.mode === "audio" ||
    (Array.isArray(modalities) && modalities.length === 1 && modalities[0] === "audio")
  );
}

/** The media a tool call showed or played to the model, or undefined for every other call. */
export function toolMedia(toolName: string | undefined, input: unknown): ToolMedia | undefined {
  // Codex and MCP servers prefix the tool with its app: `codex_apps.video_understanding.video_view`.
  const name = toolName
    ?.trim()
    .split(/\.|__/u)
    .at(-1)!
    .replace(/[_\s-]/gu, "")
    .toLowerCase();
  if (name === undefined) return undefined;
  const isVideoTool = name === "videoview";
  const isImageTool = name === "viewimage";
  if (!isVideoTool && !isImageTool && !FILE_READING_TOOLS.has(name)) return undefined;
  const path = collectToolFilePaths({ input })[0]?.trim().replace(PATH_SELECTOR, "");
  const fileKind = path ? mediaKindFromPath(path) : null;
  if (isImageTool) return { kind: "image", path };
  if (isVideoTool) {
    const record =
      input !== null && typeof input === "object" ? (input as Record<string, unknown>) : undefined;
    return { kind: fileKind === "audio" || onlyAudio(record) ? "audio" : "video", path };
  }
  // An SVG is read as its source.
  return fileKind === null || /\.svg$/iu.test(path!) ? undefined : { kind: fileKind, path };
}
