import {
  IsoDateTime,
  MessageId,
  OrchestrationThreadSearchSource,
  OrchestrationV2ThreadOpens,
  type OrchestrationSearchThreadsInput,
  type OrchestrationSearchThreadsResult,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import {
  foldSearchQuery,
  messageMatcher,
  messageSearchTokens,
  rankMessageMatches,
  type ThreadSearchSubject,
} from "@t3tools/shared/paletteSearch";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlSchema from "effect/sql/SqlSchema";

import {
  indexedMessageCondition,
  searchableThreadCondition,
  unaccentedMessageSearchText,
} from "./messageSearchIndex.ts";

// Bound recent index hits and fallback scans before scoring messages in memory.
const MESSAGE_CANDIDATE_LIMIT = 10_000;
const MESSAGE_SCAN_LIMIT = 20_000;
const MARKDOWN_LINK = /!?\[([^\]\n]*)\]\([^)\s]*\)/g;
const SNIPPET_LENGTH = 240;
const SNIPPET_LEAD = 24;
const SNIPPET_MARKS = /`+|\*\*|\n[^\S\n]*\n/g;
const snippetGraphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const decodeThreadOpens = Schema.decodeUnknownOption(
  Schema.fromJsonString(OrchestrationV2ThreadOpens),
);
const NON_ASCII = /[\u0080-\uffff]/;
const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;
// Marks, joiners, presentation selectors and skin tones draw on the character before them.
const ATTACHED = /^[\p{Mark}\p{Emoji_Modifier}\u200d]/u;

// ASCII, the Katakana block, and basic Han break between one another, except for CRLF.
const isSimpleGrapheme = (code: number) =>
  code < 0x80 || (code >= 0x30a0 && code <= 0x30ff) || (code >= 0x4e00 && code <= 0x9fff);

function hasSimpleGraphemesAround(text: string, index: number): boolean {
  return isSimpleGrapheme(text.charCodeAt(index - 1)) && isSimpleGrapheme(text.charCodeAt(index));
}

// Latin-1 Supplement and Extended-A/B/Additional letters that fold to ASCII,
// including Romanian and Vietnamese letters SQLite's lower() leaves alone.
const accentedForms = Map.groupBy(
  [
    ...Array.from({ length: 0x250 - 0xc0 }, (_, offset) => String.fromCharCode(0xc0 + offset)),
    ...Array.from({ length: 0x1f00 - 0x1e00 }, (_, offset) => String.fromCharCode(0x1e00 + offset)),
  ].filter((char) => /^[a-z]$/.test(foldSearchQuery(char))),
  (char) => foldSearchQuery(char),
);
const ACCENTED_LATIN = new Set([...accentedForms.values()].flat());
const isLatinSubstringToken = (token: string) =>
  Array.from(token).every((char) => !NON_ASCII.test(char) || ACCENTED_LATIN.has(char));
// Only an accented token, or text that may hold one of those letters (by UTF-8
// lead byte), needs the GLOB: lower() already folds ASCII case.
const MESSAGE_HOLDS_ACCENTED_LATIN = [
  ...new Set(Array.from(ACCENTED_LATIN, (char) => Buffer.from(char).toString("hex", 0, 1))),
]
  .map((lead) => `instr(CAST(message.text AS BLOB), x'${lead}') > 0`)
  .join(" OR ");

/** SQLite's lower() folds ASCII only, so a short word is checked as each spelling it can match. */
function shortTokenSpellings(token: string): ReadonlyArray<string> {
  const chars = Array.from(token);
  const forms = (char: string, index: number) => {
    // messageMatcher folds ς into σ. ς only ends a word, and a short word must start
    // one, so only a last letter after the first gains ς; elsewhere it matches mid-word.
    if (char === "σ" || char === "ς") {
      return index > 0 && index === chars.length - 1 ? ["σ", "ς", "Σ"] : [char, "Σ"];
    }
    const plain = char.normalize("NFD").replace(/\p{M}/gu, "");
    // A plain letter also matches its accented forms, as Turkish "İ" for "i".
    const accented = /^[a-z]$/.test(char) ? (accentedForms.get(char) ?? []) : [];
    return [char, char.toUpperCase(), plain, plain.toUpperCase(), ...accented];
  };
  const spellings = chars.reduce<ReadonlyArray<string>>(
    (prefixes, char, index) =>
      prefixes.flatMap((prefix) => forms(char, index).map((form) => prefix + form)),
    [""],
  );
  // Lowercasing "İ" splits it into "i\u0307", so include NFC forms to match precomposed "İ".
  return [...new Set(spellings.flatMap((spelling) => [spelling, spelling.normalize("NFC")]))];
}

/** A GLOB pattern for `token` anywhere, in any case and with or without Latin accents. */
function accentInsensitiveGlob(token: string): string {
  const pattern = Array.from(token, (char) => {
    const letter = foldSearchQuery(char);
    if (/^[a-z]$/.test(letter)) {
      return `[${letter}${letter.toUpperCase()}${accentedForms.get(letter)?.join("") ?? ""}]`;
    }
    return /[*?[]/.test(char) ? `[${char}]` : char;
  });
  return `*${pattern.join("")}*`;
}

/** Carries no query text: search input is user content. */
export class ThreadSearchError extends Schema.TaggedError<ThreadSearchError>()(
  "ThreadSearchError",
  {
    operation: Schema.Literals(["query", "decode"]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Thread search ${this.operation} failed.`;
  }
}

const StringArrayJson = Schema.fromJsonString(Schema.Array(Schema.String));
const encodeStringArray = Schema.encodeEffect(StringArrayJson);
const SearchRequest = Schema.Struct({
  ftsMatch: Schema.NullOr(Schema.String),
  substrings: Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({
        token: Schema.String,
        accentInsensitive: Schema.String,
        accented: Schema.Boolean,
      }),
    ),
  ),
  shortSpellings: Schema.fromJsonString(Schema.Array(Schema.Array(Schema.String))),
  limit: Schema.Int,
});
const SearchRow = Schema.Struct({
  messageId: MessageId,
  threadId: ThreadId,
  projectId: ProjectId,
  source: OrchestrationThreadSearchSource,
  matchText: Schema.String,
  messageCreatedAt: Schema.NullOr(IsoDateTime),
});
const ThreadActivityRequest = Schema.Struct({ threadIds: Schema.String });
const ThreadActivityRow = Schema.Struct({
  threadId: ThreadId,
  latestUserMessageAt: Schema.NullOr(IsoDateTime),
  hasAnyUserRoleMessage: Schema.Number,
  createdAt: IsoDateTime,
  opens: Schema.NullOr(Schema.String),
  createdBy: Schema.NullOr(Schema.String),
  settledOverride: Schema.NullOr(Schema.String),
  pinnedAt: Schema.NullOr(Schema.String),
});

const isUntouchedAutomated = (
  createdBy: string | null | undefined,
  latestUserMessageAt: string | null,
  hasAnyUserRoleMessage: number,
  opens: ThreadSearchSubject["opens"],
): boolean =>
  latestUserMessageAt === null &&
  opens === null &&
  ((createdBy !== null && createdBy !== undefined && createdBy !== "user") ||
    hasAnyUserRoleMessage > 0);

/**
 * `text` from `start` to `end` without the bold and code marks a thread hides. Stars that are
 * not a bold pair stay: inside a code span, with a space on the wrong side, or unpaired.
 * Marks pair over the whole paragraphs around the range, because the excerpt can hold only
 * one end of a span.
 */
function sliceWithoutMarks(text: string, start: number, end: number): string {
  // A missed blank line only widens the context; the scan below finds every paragraph break.
  const from = Math.max(0, text.lastIndexOf("\n\n", start), text.lastIndexOf("\n\r\n", start));
  const breaks = [text.indexOf("\n\n", end - 1), text.indexOf("\n\r\n", end - 1)];
  const to = Math.max(end, Math.min(text.length, ...breaks.filter((index) => index !== -1)));
  const context = text.slice(from, to);
  const marks = Array.from(context.matchAll(SNIPPET_MARKS), (found) => ({
    at: found.index,
    mark: found[0],
  }));
  const codeClosers = new Map<number, number>();
  const laterRuns = new Map<string, number>();
  for (let index = marks.length - 1; index >= 0; index--) {
    const mark = marks[index]!.mark;
    if (mark.startsWith("\n")) {
      laterRuns.clear();
    } else if (mark.startsWith("`")) {
      const closer = laterRuns.get(mark);
      if (closer !== undefined) codeClosers.set(index, closer);
      laterRuns.set(mark, index);
    }
  }
  const hidden = new Set<number>();
  let opener: number | undefined;
  for (let index = 0; index < marks.length; index++) {
    const { at, mark } = marks[index]!;
    if (mark.startsWith("\n")) {
      opener = undefined;
    } else if (mark.startsWith("`")) {
      hidden.add(index);
      const closer = codeClosers.get(index);
      if (closer !== undefined) {
        hidden.add(closer);
        index = closer;
      }
    } else if (opener !== undefined && /\S/.test(context[at - 1] ?? " ")) {
      hidden.add(opener).add(index);
      opener = undefined;
    } else if (/\S/.test(context[at + 2] ?? " ")) {
      opener = index;
    }
  }
  const last = end - from;
  let cursor = start - from;
  let shown = "";
  for (const index of Array.from(hidden).sort((a, b) => a - b)) {
    const { at, mark } = marks[index]!;
    if (at >= last) break;
    if (at + mark.length <= cursor) continue;
    shown += context.slice(cursor, Math.max(cursor, at));
    cursor = at + mark.length;
  }
  return shown + context.slice(cursor, last);
}

/**
 * Up to 240 characters starting a few words before the match at `matchStart`,
 * whitespace collapsed, with ellipses where the text was cut. The client finds
 * the highlights again in the result.
 */
export function buildSearchSnippet(text: string, matchStart: number): string {
  let start = Math.max(0, matchStart - SNIPPET_LEAD);
  const wordStart = text.slice(start, matchStart).search(/\s/);
  if (start > 0 && wordStart !== -1) start += wordStart + 1;
  // Cut between characters, not inside an emoji's surrogate pair or before a detached mark.
  while (
    start < matchStart &&
    (isLowSurrogate(text.charCodeAt(start)) || ATTACHED.test(text.slice(start, start + 2)))
  )
    start++;
  if (start > 0 && start < text.length && !hasSimpleGraphemesAround(text, start)) {
    // Start at a pair that resets flag pairing. Starting at LF also resets it.
    let segmentStart = start;
    while (segmentStart > 0 && !hasSimpleGraphemesAround(text, segmentStart)) {
      segmentStart--;
    }
    const segmentEnd = Math.min(text.length, start + SNIPPET_LENGTH * 2);
    const grapheme = snippetGraphemes
      .segment(text.slice(segmentStart, segmentEnd))
      .containing(start - segmentStart);
    if (grapheme && grapheme.index < start - segmentStart) {
      const graphemeStart = segmentStart + grapheme.index;
      const afterGrapheme = graphemeStart + grapheme.segment.length;
      if (afterGrapheme <= matchStart) {
        start = afterGrapheme;
      } else if (matchStart - graphemeStart <= SNIPPET_LEAD) {
        start = graphemeStart;
      }
    }
  }
  // Collapsing whitespace shortens the text, so read more of it.
  let rawEnd = Math.min(text.length, start + SNIPPET_LENGTH * 2);
  if (rawEnd < text.length) {
    if (text[rawEnd - 1] === "\r" && text[rawEnd] === "\n") {
      rawEnd++;
    } else if (!hasSimpleGraphemesAround(text, rawEnd)) {
      const lastRaw = snippetGraphemes
        .segment(text.slice(start, rawEnd + SNIPPET_LENGTH))
        .containing(rawEnd - start - 1);
      if (lastRaw) rawEnd = start + lastRaw.index + lastRaw.segment.length;
    }
  }
  const shown = sliceWithoutMarks(text, start, rawEnd).replace(/\s+/g, " ").trim();
  // Stop between grapheme clusters: half a flag or a joined emoji draws as another character.
  let end = Math.min(shown.length, SNIPPET_LENGTH - 2);
  if (end < shown.length && !hasSimpleGraphemesAround(shown, end)) {
    end = snippetGraphemes.segment(shown).containing(end)?.index ?? end;
  }
  const cut = end < shown.length || rawEnd < text.length;
  return `${start > 0 ? "…" : ""}${shown.slice(0, end)}${cut ? "…" : ""}`;
}

/**
 * Searches the finished user and assistant messages of active V2 threads in
 * active projects. Legacy V1 transcripts that have not been imported yet are
 * not searched.
 */
export class ThreadSearch extends Context.Service<
  ThreadSearch,
  {
    readonly search: (
      input: OrchestrationSearchThreadsInput,
    ) => Effect.Effect<OrchestrationSearchThreadsResult, ThreadSearchError>;
  }
>()("t3/orchestration-v2/ThreadSearch") {}

/** @public Service construction is part of the canonical Effect module API. */
export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const index = yield* sql`
    SELECT 1 FROM sqlite_master WHERE name = 'orchestration_v2_message_search'
  `;
  const hasSearchIndex = index.length > 0;

  const searchRows = SqlSchema.findAll({
    Request: SearchRequest,
    Result: SearchRow,
    execute: ({ ftsMatch, substrings, shortSpellings, limit }) => {
      const everyWord = sql`
        NOT EXISTS (
          -- The text read once, not once per check.
          SELECT 1 FROM (SELECT ${unaccentedMessageSearchText(sql)} AS text) AS message,
            json_each(${substrings}) AS substring
          WHERE instr(lower(message.text), json_extract(substring.value, '$.token')) = 0
            AND NOT (
              (json_extract(substring.value, '$.accented') OR ${sql.literal(MESSAGE_HOLDS_ACCENTED_LATIN)})
              AND message.text GLOB json_extract(substring.value, '$.accentInsensitive')
            )
        )
        AND NOT EXISTS (
          SELECT 1 FROM (SELECT ${unaccentedMessageSearchText(sql)} AS text) AS message,
            json_each(${shortSpellings}) AS token
          WHERE NOT EXISTS (
            SELECT 1 FROM json_each(token.value) AS spelling
            WHERE instr(message.text, spelling.value) > 0
          )
        )
      `;
      const messageFilter =
        ftsMatch === null
          ? sql`
              messages.rowid > (
                SELECT coalesce(max(rowid), 0)
                FROM orchestration_v2_projection_messages
              ) - ${MESSAGE_SCAN_LIMIT}
              AND ${everyWord}
            `
          : sql`
              messages.rowid IN (
                SELECT orchestration_v2_message_search.rowid
                FROM orchestration_v2_message_search
                INNER JOIN orchestration_v2_projection_messages AS candidate_messages
                  ON candidate_messages.rowid = orchestration_v2_message_search.rowid
                INNER JOIN orchestration_v2_projection_threads AS candidate_threads
                  ON candidate_threads.thread_id = candidate_messages.thread_id
                INNER JOIN projection_projects AS candidate_projects
                  ON candidate_projects.project_id = candidate_threads.project_id
                WHERE orchestration_v2_message_search MATCH ${ftsMatch}
                  AND ${searchableThreadCondition(sql, "candidate_threads")}
                  AND candidate_projects.deleted_at IS NULL
                  AND candidate_messages.message_id NOT LIKE 'async-answer:%'
                  AND ${indexedMessageCondition(sql, "candidate_messages")}
                ORDER BY orchestration_v2_message_search.rowid DESC
                LIMIT ${MESSAGE_CANDIDATE_LIMIT}
              )
              AND ${everyWord}
            `;
      return sql`
        SELECT
          messages.message_id AS "messageId",
          threads.thread_id AS "threadId",
          threads.project_id AS "projectId",
          messages.role AS source,
          json_extract(messages.payload_json, '$.text') AS "matchText",
          messages.created_at AS "messageCreatedAt"
        FROM orchestration_v2_projection_messages AS messages
        INNER JOIN orchestration_v2_projection_threads AS threads
          ON threads.thread_id = messages.thread_id
        INNER JOIN projection_projects AS projects
          ON projects.project_id = threads.project_id
        WHERE ${searchableThreadCondition(sql, "threads")}
          AND projects.deleted_at IS NULL
          AND messages.message_id NOT LIKE 'async-answer:%'
          AND ${indexedMessageCondition(sql, "messages")}
          AND ${messageFilter}
        ORDER BY messages.rowid DESC
        LIMIT ${limit}
      `;
    },
  });
  const threadActivityRows = SqlSchema.findAll({
    Request: ThreadActivityRequest,
    Result: ThreadActivityRow,
    execute: ({ threadIds }) => sql`
      SELECT
        threads.thread_id AS "threadId",
        (
          SELECT user_messages.updated_at
          FROM orchestration_v2_projection_messages AS user_messages
          WHERE user_messages.thread_id = threads.thread_id
            AND user_messages.role = 'user'
            AND COALESCE(json_extract(user_messages.payload_json, '$.createdBy'), 'user') = 'user'
            AND json_extract(user_messages.payload_json, '$.scheduledTaskId') IS NULL
          ORDER BY user_messages.updated_at DESC, user_messages.message_id DESC
          LIMIT 1
        ) AS "latestUserMessageAt",
        EXISTS (
          SELECT 1
          FROM orchestration_v2_projection_messages AS user_messages
          WHERE user_messages.thread_id = threads.thread_id
            AND user_messages.role = 'user'
        ) AS "hasAnyUserRoleMessage",
        threads.created_at AS "createdAt",
        json_extract(threads.payload_json, '$.opens') AS opens,
        json_extract(threads.payload_json, '$.createdBy') AS "createdBy",
        json_extract(threads.payload_json, '$.settledOverride') AS "settledOverride",
        json_extract(threads.payload_json, '$.pinnedAt') AS "pinnedAt"
      FROM orchestration_v2_projection_threads AS threads
      WHERE threads.thread_id IN (SELECT value FROM json_each(${threadIds}))
    `,
  });
  const search: ThreadSearch["Service"]["search"] = Effect.fn("ThreadSearch.search")(
    function* (input) {
      const tokens = messageSearchTokens(input.query);
      if (tokens.long.length === 0) return { matches: [] };

      const canUseTrigram =
        hasSearchIndex && tokens.long.every((token) => Array.from(token).length >= 3);
      const ftsMatch = canUseTrigram
        ? tokens.long.map((token) => `"${token.replaceAll('"', '""')}"`).join(" ")
        : null;
      const narrowing = tokens.short.filter(isLatinSubstringToken);
      const substrings = (canUseTrigram ? narrowing : [...tokens.long, ...narrowing]).map(
        (token) => ({
          token,
          accentInsensitive: accentInsensitiveGlob(token),
          accented: Array.from(token).some((char) => ACCENTED_LATIN.has(char)),
        }),
      );
      const shortSpellings = tokens.short
        .filter((token) => !isLatinSubstringToken(token))
        .map(shortTokenSpellings);
      const rows = yield* searchRows({
        ftsMatch,
        substrings,
        shortSpellings,
        limit: canUseTrigram ? MESSAGE_CANDIDATE_LIMIT : MESSAGE_SCAN_LIMIT,
      }).pipe(
        Effect.mapError(
          (cause) =>
            new ThreadSearchError({
              operation: Schema.isSchemaError(cause) ? "decode" : "query",
              cause,
            }),
        ),
      );
      type Hit = {
        readonly row: typeof SearchRow.Type;
        readonly text: string;
        readonly quality: number;
        readonly offset: number;
      };
      const best = new Map<ThreadId, Hit>();
      const hitCounts = new Map<ThreadId, number>();
      const matchMessage = messageMatcher(input.query);
      const newer = (left: Hit, right: Hit) =>
        (right.row.messageCreatedAt ?? "").localeCompare(left.row.messageCreatedAt ?? "");
      const compareHits = (left: Hit, right: Hit) =>
        right.quality - left.quality ||
        Number(left.row.source !== "user") - Number(right.row.source !== "user") ||
        newer(left, right);

      for (const row of rows) {
        const text = row.matchText.replace(MARKDOWN_LINK, "$1");
        const match = matchMessage(text);
        if (match === null) continue;
        const hit = { row, text, ...match };
        const current = best.get(row.threadId);
        if (current === undefined || hit.quality > current.quality) {
          best.set(row.threadId, hit);
          hitCounts.set(row.threadId, 1);
        } else if (hit.quality === current.quality) {
          hitCounts.set(row.threadId, (hitCounts.get(row.threadId) ?? 1) + 1);
          if (compareHits(hit, current) < 0) best.set(row.threadId, hit);
        }
      }

      const encodedThreadIds =
        best.size === 0
          ? null
          : yield* encodeStringArray([...best.keys()]).pipe(
              Effect.mapError((cause) => new ThreadSearchError({ operation: "query", cause })),
            );
      const activityRows =
        encodedThreadIds === null
          ? []
          : yield* threadActivityRows({
              threadIds: encodedThreadIds,
            }).pipe(
              Effect.mapError(
                (cause) =>
                  new ThreadSearchError({
                    operation: Schema.isSchemaError(cause) ? "decode" : "query",
                    cause,
                  }),
              ),
            );
      const subjects = new Map<ThreadId, ThreadSearchSubject>();
      for (const row of activityRows) {
        const activityAt = Date.parse(row.latestUserMessageAt ?? row.createdAt);
        const opens = row.opens === null ? null : Option.getOrNull(decodeThreadOpens(row.opens));
        subjects.set(row.threadId, {
          title: "",
          activityAt: Number.isFinite(activityAt) ? activityAt : null,
          opens,
          untouchedAutomated: isUntouchedAutomated(
            row.createdBy,
            row.latestUserMessageAt,
            row.hasAnyUserRoleMessage,
            opens,
          ),
          settled: row.settledOverride === "settled",
          pinned: row.pinnedAt !== null,
        });
      }
      const ranked = rankMessageMatches(
        [...best.values()].map((hit) => ({
          ...hit,
          source: hit.row.source,
          hits: hitCounts.get(hit.row.threadId) ?? 1,
          messageCreatedAt: hit.row.messageCreatedAt,
        })),
        (hit) => subjects.get(hit.row.threadId),
        foldSearchQuery(input.query),
        DateTime.toEpochMillis(yield* DateTime.now),
      );
      return {
        matches: ranked.slice(0, input.limit ?? 50).map((hit) => ({
          threadId: hit.row.threadId,
          projectId: hit.row.projectId,
          messageId: hit.row.messageId,
          source: hit.row.source,
          snippet: buildSearchSnippet(hit.text, hit.offset),
          messageCreatedAt: hit.messageCreatedAt,
          quality: hit.quality,
          hits: hit.hits,
        })),
      };
    },
  );

  return ThreadSearch.of({ search });
});

export const layer = Layer.effect(ThreadSearch, make);
