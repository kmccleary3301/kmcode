import { asRecord } from "@t3tools/client-runtime/work-log/presentation";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");

function sourceLink(raw: string) {
  try {
    const url = new URL(raw.startsWith("//") ? `https:${raw}` : raw);
    if (
      !["https:", "http:"].includes(url.protocol) ||
      !url.hostname ||
      url.username ||
      url.password
    )
      return null;
    return { href: url.href, host: url.host.replace(/^www\./i, "") };
  } catch {
    return null;
  }
}

// OMP can return a numbered list alone or an answer followed by a Sources heading.
// Require a URL for each entry so an ordinary citation in prose stays plain text.
function numberedSearch(output: string) {
  const lines = output.trim().split(/\r?\n/);
  const heading = lines.lastIndexOf("## Sources");
  let start = heading + 1;
  if (heading < 0) {
    while (lines[start]?.startsWith("Note: ")) start++;
  } else if (/^\d+ sources?$/.test(lines[start] ?? "")) start++;
  const answer = lines
    .slice(0, heading < 0 ? start : heading)
    .join("\n")
    .trim();
  const sources: { title: string; url: string; age: string | undefined; snippet: string }[] = [];
  for (let i = start; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line.trim()) continue;
    const prefix = `[${sources.length + 1}] `;
    if (!line.startsWith(prefix)) return null;
    const name = line.slice(prefix.length).trim();
    const age = / \((\d+(?:mo|[smhdwy]) ago)\)$/.exec(name);
    const title = age ? name.slice(0, age.index) : name;
    const link = /^\s+(https?:\/\/\S+)\s*$/i.exec(lines[i + 1] ?? "")?.[1];
    const url = link ?? title;
    if (!/^https?:\/\/\S+$/i.test(url)) return null;
    if (link) i++;
    const first = i + 1;
    while (i + 1 < lines.length && !/^\[\d+\] /.test(lines[i + 1]!)) i++;
    sources.push({
      title,
      url,
      age: age?.[1],
      snippet: lines
        .slice(first, i + 1)
        .join("\n")
        .trim(),
    });
  }
  return { answer, sources };
}

function dynamicSearch(
  item: Extract<OrchestrationV2TurnItem, { type: "dynamic_tool" }>,
  output: string,
) {
  if (![item.toolName, item.title].some((name) => /^web[ _-]?search$/i.test(name ?? "")))
    return null;
  const input = asRecord(item.input);
  const query = input?.query ?? input?.patterns;
  let result = asRecord(item.output);
  if (!result && output.trimStart().startsWith("{")) {
    try {
      result = asRecord(JSON.parse(output));
    } catch {
      return null;
    }
  }
  const response = asRecord(result?.response) ?? result;
  const sources = response?.sources ?? response?.results;
  const data = Array.isArray(sources)
    ? { answer: text(response?.answer), sources }
    : numberedSearch(output);
  if (!data) return null;
  return {
    ...data,
    query: Array.isArray(query) ? query.map(text).filter(Boolean).join(", ") : text(query),
    args: JSON.stringify(item.input, null, 2),
  };
}

export function webSearchDetail(item: OrchestrationV2TurnItem, output: string | null) {
  if (!output) return null;
  const data =
    item.type === "web_search"
      ? {
          query: item.patterns?.join(", "),
          sources: item.results,
          answer: "",
          args: item.patterns?.join("\n"),
        }
      : item.type === "dynamic_tool"
        ? dynamicSearch(item, output)
        : null;
  if (!data?.sources?.length) return null;
  const links = data.sources.flatMap((source, index) => {
    const record = asRecord(source);
    const url = text(record?.url);
    const link = sourceLink(url);
    if (!link) return [];

    return [
      {
        ...link,
        number: index + 1,
        title: text(record?.title) || url,
        age: text(record?.age) || text(record?.publishedDate),
        snippet: text(record?.snippet),
      },
    ];
  });
  return links.length
    ? {
        query: data.query,
        answer: data.answer,
        links,
        raw: data.args ? `${data.args}\n\n${output}` : output,
      }
    : null;
}
