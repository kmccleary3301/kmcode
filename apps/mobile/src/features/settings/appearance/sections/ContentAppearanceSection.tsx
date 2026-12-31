import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { SegmentedControl } from "../../../../components/ui/SegmentedControl";

import { AppText } from "../../../../components/ui/AppText";
import { resolveMarkdownFontSizes } from "../../../../lib/appearancePreferences";
import { StreamMdxMarkdownView } from "../../../../native/StreamMdxMarkdownView";
import type { NativeMarkdownTextStyle } from "../../../../native/SelectableMarkdownText.types";
import { useAppearancePreferences } from "../AppearancePreferencesProvider";

export function ContentAppearanceSection() {
  const gt = useGT();
  const { appearance, messageFontFamily, messageBoldFontFamily, monoFontFamily, themeVariables } =
    useAppearancePreferences();
  const sizes = resolveMarkdownFontSizes(appearance.baseFontSize);
  const [example, setExample] = useState<"run" | "budget" | "forecast" | "math">("run");
  const [rate, setRate] = useState(4);
  const projection = Math.round(6840 * (1 + rate / 100) ** 6);
  const examples = {
    run: () => {
      const samples = [
        144, 128, 131, 120, 113, 119, 106, 98, 110, 97, 95, 102, 173, 127, 100, 92, 88, 96, 90, 83,
        87, 85, 80, 82,
      ];
      const points = samples.map((value, i) => ({
        label: `14:${String(i).padStart(2, "0")}`,
        value,
        ...(i === 12 && { tone: "warning" }),
      }));
      const metrics = [
        {
          label: gt`Requests / sec`,
          value: "1,426",
          delta: "+18.8%",
          tone: "positive",
          trend: [1200, 1240, 1190, 1245, 1325, 1290, 1350, 1365, 1345, 1390, 1426],
        },
        {
          label: gt`Errors`,
          value: "0.03%",
          delta: "−0.05 pp",
          trend: [8, 8, 7, 9, 6, 5, 6, 4, 4, 5, 3],
        },
      ];
      return [
        `<Widget title={${JSON.stringify(gt`Release check`)}} status={${JSON.stringify(gt`Canary · 10%`)}}>`,
        `<AreaChart title={${JSON.stringify(gt`Response time · p95`)}} unit="ms" data={${JSON.stringify(points)}} />`,
        `<MetricGroup items={${JSON.stringify(metrics)}} />`,
        `<Progress label={${JSON.stringify(gt`24 of 30 minutes sampled`)}} value={24} max={30} segments={30} />`,
        `</Widget>`,
        gt`Requests are faster under load. Only one sample crossed the 150 ms target.`,
      ];
    },
    budget: () => {
      const metrics = [
        { label: gt`Spent`, value: "$6,840" },
        { label: gt`Remaining`, value: "$3,160" },
      ];
      const columns = [
        { key: "name", label: gt`Category`, role: "identifier" },
        { key: "value", label: gt`Spend`, role: "primary" },
      ];
      const rows = [
        { name: gt`Compute`, value: "$4,120" },
        { name: gt`Storage`, value: "$2,720" },
      ];
      return [
        `<Widget title={${JSON.stringify(gt`Monthly budget`)}}>`,
        `<MetricGroup items={${JSON.stringify(metrics)}} />`,
        `<Progress label={${JSON.stringify(gt`Share of $10,000 spent`)}} value={6840} max={10000} />`,
        `<DataTable columns={${JSON.stringify(columns)}} rows={${JSON.stringify(rows)}} />`,
        `</Widget>`,
        gt`Compute accounts for 60% of spending so far.`,
      ];
    },
    forecast: () => [
      `### ${gt`Spending forecast`}`,
      gt`Start at $6,840 and adjust the monthly growth rate to see how costs change.`,
      `<AreaChart title={${JSON.stringify(gt`Projected spend`)}} format="currency" data={${JSON.stringify(
        Array.from({ length: 7 }, (_, i) => ({
          label: i ? gt`+${i} mo` : gt`Now`,
          value: Math.round(6840 * (1 + rate / 100) ** i),
        })),
      )}} />`,
    ],
    math: () => [
      `### ${gt`Compound growth`}`,
      gt`At ${rate}% monthly growth, the cost after six months is:`,
      `$$B_6 = 6840(1+${rate / 100})^6 \\approx ${projection}$$`,
    ],
  };
  const galleryMarkdown = examples[example]().join("\n\n");
  const textStyle: NativeMarkdownTextStyle = {
    color: themeVariables["--color-foreground"],
    strongColor: themeVariables["--color-foreground"],
    mutedColor: themeVariables["--color-foreground-muted"],
    linkColor: themeVariables["--color-primary-text"],
    inlineCodeColor: themeVariables["--color-primary-text"],
    codeColor: themeVariables["--color-foreground"],
    codeBackgroundColor: themeVariables["--color-subtle"],
    codeBlockBackgroundColor: themeVariables["--color-card-alt"],
    fileTextColor: themeVariables["--color-primary-text"],
    quoteMarkerColor: themeVariables["--color-border"],
    dividerColor: themeVariables["--color-separator"],
    selectionColor: themeVariables["--color-primary"],
    fontSize: sizes.m,
    lineHeight: sizes.bodyLineHeight,
    fontFamily: messageFontFamily,
    headingFontFamily: messageBoldFontFamily,
    boldFontFamily: messageBoldFontFamily,
    monoFontFamily,
    headingFontSizes: [sizes.h1, sizes.h2, sizes.h3, sizes.h4, sizes.h5, sizes.h6],
  };

  return (
    <View className="gap-5">
      <SegmentedControl
        options={[
          { label: gt`Run`, value: "run" },
          { label: gt`Budget`, value: "budget" },
          { label: gt`Forecast`, value: "forecast" },
          { label: gt`Math`, value: "math" },
        ]}
        selected={example}
        onSelect={setExample}
      />
      <StreamMdxMarkdownView key={example} markdown={galleryMarkdown} textStyle={textStyle} />
      {(example === "forecast" || example === "math") && (
        <View className="gap-2">
          <AppText
            className="font-t3-medium text-foreground-muted"
            textRole="footnote"
          >{gt`Monthly growth`}</AppText>
          <SegmentedControl
            options={[0, 2, 4, 6, 8, 12].map((value) => ({ value, label: `${value}%` }))}
            selected={rate}
            onSelect={setRate}
          />
        </View>
      )}
    </View>
  );
}
