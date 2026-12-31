import {
  defineContentComponent,
  type ContentComponentHostProps,
  type ContentComponentProps,
} from "@stream-mdx/react";
import { widgetComponents as UI } from "@stream-mdx/widget-theme/react";
import * as S from "effect/Schema";
import type { ReactElement } from "react";
import { WidgetFrame } from "./WidgetFrame";

// Chat accepts data, not an executable MDX document. Keep this list separate
// from the full React preview API (which also includes user callbacks).
function register<const F extends S.Struct.Fields>(
  schema: S.Struct<F>,
  title: string | ((props: S.Struct.Type<F>) => string),
  render: (props: S.Struct.Type<F> & ContentComponentHostProps) => ReactElement,
) {
  const valid = S.is(schema);
  return defineContentComponent<S.Struct.Type<F>>({
    // Schema guards are structural. Reject extra keys before spreading into React.
    validateProps: (props): props is ContentComponentProps & S.Struct.Type<F> =>
      Object.keys(props).every((key) => Object.hasOwn(schema.fields, key)) && valid(props),
    renderWhen: "closed",
    component: (props) => (
      <WidgetFrame title={typeof title === "string" ? title : title(props)}>
        {render(props)}
      </WidgetFrame>
    ),
  });
}

const text = S.String.check(S.isBetweenLength(1, 240));
const value = S.Union([text, S.Finite]);
const tone = S.optionalKey(S.Literals(["positive", "negative", "warning", "neutral"]));
const max = S.optionalKey(S.Finite.check(S.isGreaterThan(0)));
const title = S.optionalKey(text);
const container = S.Struct({});
const series = S.mutable(S.Array(S.Finite)).check(S.isBetweenLength(1, 100));
const meter = S.Struct({
  label: S.optionalKey(text),
  value: S.Finite,
  max,
  segments: S.optionalKey(S.Int.check(S.isBetween({ minimum: 1, maximum: 20 }))),
});
const metric = S.Struct({
  label: text,
  value,
  max,
  delta: S.optionalKey(value),
  tone,
  trend: S.optionalKey(series),
});
const chart = S.Struct({
  title,
  unit: S.optionalKey(text),
  format: S.optionalKey(S.Literals(["percent", "number", "currency"])),
  data: S.mutable(S.Array(S.Struct({ label: text, value: S.Finite, tone }))).check(
    S.isBetweenLength(1, 100),
  ),
});
const chartTitle = ({ title }: typeof chart.Type) => title ?? "Chart";
const list = S.Struct({
  title,
  items: S.mutable(S.Array(S.Struct({ label: text, status: S.optionalKey(text) }))).check(
    S.isBetweenLength(1, 50),
  ),
});
const table = S.Struct({
  title,
  columns: S.mutable(
    S.Array(
      S.Struct({
        key: text,
        label: text,
        role: S.optionalKey(S.Literals(["identifier", "primary", "secondary", "status"])),
      }),
    ),
  ).check(S.isBetweenLength(1, 20)),
  rows: S.mutable(
    S.Array(S.Record(text, S.Union([S.String.check(S.isMaxLength(500)), S.Finite]))),
  ).check(S.isMaxLength(100)),
}).check(
  S.makeFilter(({ columns, rows }) => {
    const keys = new Set(columns.map(({ key }) => key));
    return (
      keys.size === columns.length &&
      rows.every((row) => Object.keys(row).every((key) => keys.has(key)))
    );
  }),
);
const heatmap = S.Struct({
  title,
  data: S.mutable(S.Array(series)).check(
    S.isBetweenLength(1, 52),
    S.makeFilter((rows) => rows.every((row) => row.length === rows[0]?.length)),
  ),
});

export const WIDGET_CONTENT_COMPONENTS = {
  Widget: register(
    S.Struct({ title, status: S.optionalKey(text) }),
    (p) => p.title ?? "Widget",
    (p) => <UI.Widget {...p} />,
  ),
  Stack: register(container, "Stack", ({ children }) => <UI.Stack>{children}</UI.Stack>),
  Split: register(container, "Comparison", ({ children }) => <UI.Split>{children}</UI.Split>),
  Grid: register(
    S.Struct({ columns: S.optionalKey(S.Int.check(S.isBetween({ minimum: 1, maximum: 6 }))) }),
    "Grid",
    (p) => <UI.Grid {...p} />,
  ),
  MetricGroup: register(
    S.Struct({
      items: S.optionalKey(S.mutable(S.Array(metric)).check(S.isBetweenLength(1, 50))),
    }),
    "Metrics",
    ({ items, children }) => (
      <UI.MetricGroup>
        {items?.map((item) => (
          <UI.Metric key={item.label} {...item} />
        ))}
        {children}
      </UI.MetricGroup>
    ),
  ),
  Metric: register(
    metric,
    (p) => p.label,
    (p) => <UI.Metric {...p} />,
  ),
  Delta: register(S.Struct({ value, tone }), "Change", (p) => <UI.Delta {...p} />),
  Progress: register(
    meter,
    (p) => p.label ?? "Progress",
    (p) => <UI.Progress {...p} />,
  ),
  Meter: register(
    meter,
    (p) => p.label ?? "Meter",
    (p) => <UI.Meter {...p} />,
  ),
  Sparkline: register(S.Struct({ data: series }), "Trend", (p) => <UI.Sparkline data={p.data} />),
  LineChart: register(chart, chartTitle, (p) => <UI.LineChart {...p} />),
  BarChart: register(chart, chartTitle, (p) => <UI.BarChart {...p} />),
  AreaChart: register(chart, chartTitle, (p) => <UI.AreaChart {...p} />),
  Heatmap: register(
    heatmap,
    (p) => p.title ?? "Heatmap",
    (p) => <UI.Heatmap data={p.data} />,
  ),
  DataTable: register(
    table,
    (p) => p.title ?? "Data table",
    (p) => <UI.DataTable columns={p.columns} rows={p.rows} />,
  ),
  Comparison: register(
    S.Struct({
      title,
      items: S.mutable(S.Array(S.Struct({ label: text, value }))).check(S.isBetweenLength(1, 50)),
    }),
    (p) => p.title ?? "Comparison",
    (p) => <UI.Comparison items={p.items} />,
  ),
  KeyValue: register(
    S.Struct({ label: text, value }),
    (p) => p.label,
    (p) => <UI.KeyValue label={p.label} value={p.value} />,
  ),
  Timeline: register(
    list,
    (p) => p.title ?? "Timeline",
    (p) => <UI.Timeline items={p.items} />,
  ),
  Stepper: register(
    list,
    (p) => p.title ?? "Steps",
    (p) => <UI.Stepper items={p.items} />,
  ),
  Callout: register(
    S.Struct({ title }),
    (p) => p.title ?? "Note",
    (p) => <UI.Callout {...p} />,
  ),
  Figure: register(
    S.Struct({ caption: S.optionalKey(text) }),
    (p) => p.caption ?? "Figure",
    (p) => <UI.Figure {...p} />,
  ),
  Footnote: register(container, "Note", ({ children }) => <UI.Footnote>{children}</UI.Footnote>),
  Disclosure: register(
    S.Struct({ title: text }),
    (p) => p.title,
    (p) => <UI.Disclosure {...p} />,
  ),
};

export const WIDGET_CONTENT_COMPONENT_DESCRIPTORS = Object.entries(WIDGET_CONTENT_COMPONENTS).map(
  ([name, { renderWhen }]) => ({ name, renderWhen }),
);
