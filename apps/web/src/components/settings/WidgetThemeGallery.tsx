import { useEffect, useRef, useState } from "react";
import { WidgetFrame } from "../markdown/WidgetFrame";
import {
  Widget,
  MetricGroup,
  Metric,
  AreaChart,
  Progress,
  Slider,
} from "@stream-mdx/widget-theme/react";
import ChatMarkdownStream from "../ChatMarkdownStream";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { useGT } from "gt-react";
import {
  htmlRenderThemeMessage,
  injectHtmlRenderBootstrap,
  readHtmlRenderContentHeight,
} from "@t3tools/shared/htmlRender";
import { useHtmlRenderTheme } from "~/hooks/useHtmlRenderTheme";

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    switch (character) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      case "'":
        return "&#39;";
      default:
        return character;
    }
  });
}

function BudgetPreview() {
  const gt = useGT();
  const theme = useHtmlRenderTheme();
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(220);
  const title = escapeHtml(gt`Monthly budget`);
  const spentLabel = escapeHtml(gt`Spent`);
  const remainingLabel = escapeHtml(gt`Remaining`);
  const budgetLabel = escapeHtml(gt`Budget`);
  const categoryLabel = escapeHtml(gt`Category`);
  const spendLabel = escapeHtml(gt`Spend`);
  const computeLabel = escapeHtml(gt`Compute`);
  const storageLabel = escapeHtml(gt`Storage`);

  const document = injectHtmlRenderBootstrap(`<!doctype html>
<html><head><title>${title}</title></head><body>
<article>
<h2>${title}</h2>
<dl>
<div data-primary><dt>${spentLabel}</dt><dd>$6,840</dd></div>
<div><dt>${remainingLabel}</dt><dd>$3,160</dd></div>
<div><dt>${budgetLabel}</dt><dd>$10,000</dd></div>
</dl>
<label for="budget">${escapeHtml(gt`Monthly budget used`)} <strong>68%</strong></label>
<progress id="budget" value="6840" max="10000">68%</progress>
<table>
<caption>${escapeHtml(gt`Spend by category`)}</caption>
<thead><tr><th scope="col">${categoryLabel}</th><th scope="col" data-numeric>${spendLabel}</th></tr></thead>
<tbody><tr><th scope="row">${computeLabel}</th><td data-numeric>$4,120</td></tr><tr><th scope="row">${storageLabel}</th><td data-numeric>$2,720</td></tr></tbody>
</table>
</article>
</body></html>`);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Mirrors the app theme into the iframe's independent document.
  useEffect(() => {
    frameRef.current?.contentWindow?.postMessage(htmlRenderThemeMessage(theme), "*");
  }, [theme]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Listens for content-height reports from the iframe so its frame follows rendered content.
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const frame = frameRef.current;
      if (frame === null || event.source !== frame.contentWindow) return;
      const contentHeight = readHtmlRenderContentHeight(event.data);
      if (contentHeight !== undefined) setHeight(Math.ceil(contentHeight));
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  return (
    <section className="overflow-hidden" aria-label={gt`Widget theme gallery`}>
      <iframe
        ref={frameRef}
        title={gt`Theme-aware widget examples`}
        srcDoc={document}
        sandbox="allow-scripts"
        onLoad={() =>
          frameRef.current?.contentWindow?.postMessage(htmlRenderThemeMessage(theme), "*")
        }
        style={{ height }}
        className="block w-full border-0"
      />
    </section>
  );
}

const latency = [
  144, 128, 131, 120, 113, 119, 106, 98, 110, 97, 95, 102, 173, 127, 100, 92, 88, 96, 90, 83, 87,
  85, 80, 82,
].map((value, i) => ({
  label: `14:${String(i).padStart(2, "0")}`,
  value,
  ...(i === 12 && { tone: "warning" as const }),
}));

function RunPreview() {
  const gt = useGT();
  return (
    <Widget title={gt`Release check`} status={gt`Canary · 10%`}>
      <AreaChart title={gt`Response time · p95`} unit="ms" data={latency} />
      <MetricGroup>
        <Metric
          label={gt`Requests / sec`}
          value="1,426"
          delta="+18.8%"
          tone="positive"
          trend={[1200, 1240, 1190, 1245, 1325, 1290, 1350, 1365, 1345, 1390, 1426]}
        />
        <Metric
          label={gt`Errors`}
          value="0.03%"
          delta="−0.05 pp"
          trend={[8, 8, 7, 9, 6, 5, 6, 4, 4, 5, 3]}
        />
      </MetricGroup>
      <Progress label={gt`24 of 30 minutes sampled`} value={24} max={30} segments={30} />
    </Widget>
  );
}

function ChartPreview({ run }: { run: boolean }) {
  const gt = useGT();
  const [rate, setRate] = useState(4);
  const data = Array.from({ length: 7 }, (_, i) => ({
    label: i === 0 ? gt`Now` : gt`+${{ month: i }} mo`,
    value: Math.round(6840 * (1 + rate / 100) ** i),
  }));
  return (
    <WidgetFrame title={run ? gt`Release check` : gt`Interactive forecast`}>
      {run ? (
        <RunPreview />
      ) : (
        <Widget title={gt`Spending forecast`}>
          <AreaChart data={data} format="currency" />
          <label>
            {gt`Monthly growth`} · {rate}%
            <Slider
              aria-label={gt`Monthly growth`}
              value={rate}
              min={0}
              max={12}
              step={1}
              onChange={(event) => setRate(event.currentTarget.valueAsNumber)}
            />
          </label>
        </Widget>
      )}
    </WidgetFrame>
  );
}

export function WidgetThemeGallery() {
  const gt = useGT();
  const [example, setExample] = useState("budget");
  return (
    <div className="grid min-w-0 gap-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-medium">{gt`Rendered content`}</span>
        <ToggleGroup
          aria-label={gt`Preview example`}
          variant="segmented"
          value={[example]}
          onValueChange={([next]) => {
            if (next) setExample(next);
          }}
        >
          <Toggle value="run">{gt`Run`}</Toggle>
          <Toggle value="budget">{gt`Budget`}</Toggle>
          <Toggle value="forecast">{gt`Forecast`}</Toggle>
          <Toggle value="math">{gt`Math`}</Toggle>
        </ToggleGroup>
      </div>
      {example === "budget" ? (
        <BudgetPreview />
      ) : example === "forecast" || example === "run" ? (
        <ChartPreview run={example === "run"} />
      ) : (
        <ChatMarkdownStream
          cwd={undefined}
          text={[
            `### ${gt`Compound growth`}`,
            gt`With monthly growth of 4%, the projected spend after six months is:`,
            String.raw`$$B_6 = 6840(1+0.04)^6 \approx 8655$$`,
          ].join("\n\n")}
        />
      )}
    </div>
  );
}
