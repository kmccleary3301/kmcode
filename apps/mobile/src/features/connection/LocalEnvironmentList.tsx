import { T } from "gt-react-native";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ComponentProps } from "react";
import { View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { RaisedSurface } from "../../components/ui/RaisedSurface";
import { ConnectionEnvironmentRow } from "./ConnectionEnvironmentRow";

type EnvironmentRowProps = ComponentProps<typeof ConnectionEnvironmentRow>;

export function LocalEnvironmentList({
  environments,
  expandedId,
  onToggle,
  draftUrls,
  ...rowActions
}: Pick<
  EnvironmentRowProps,
  | "onDraftUrlChange"
  | "onReconnect"
  | "onRemove"
  | "onSetEnabled"
  | "onSetPinned"
  | "onUpdate"
  | "opensDetails"
> & {
  readonly environments: ReadonlyArray<EnvironmentRowProps["environment"]>;
  readonly expandedId: EnvironmentId | null;
  readonly onToggle: (environmentId: EnvironmentId) => void;
  readonly draftUrls?: Readonly<Partial<Record<EnvironmentId, string>>>;
}) {
  if (environments.length === 0) {
    return (
      <RaisedSurface collapsable={false} className="items-center gap-3 px-6 py-8">
        <View className="h-12 w-12 items-center justify-center rounded-[16px] bg-subtle">
          <SymbolView
            name="point.3.connected.trianglepath.dotted"
            size={20}
            tintColorClassName="accent-icon-muted"
            type="monochrome"
          />
        </View>
        <Text className="text-center text-sm leading-normal text-foreground-muted">
          <T>No environments connected yet.</T>
          {"\n"}
          <T>
            Tap <Text className="font-t3-medium text-foreground">+</Text> to add one.
          </T>
        </Text>
      </RaisedSurface>
    );
  }

  return (
    <View collapsable={false} className="gap-3">
      {environments.map((environment) => (
        <RaisedSurface
          key={environment.environmentId}
          collapsable={false}
          className="overflow-hidden"
        >
          <ConnectionEnvironmentRow
            environment={environment}
            expanded={expandedId === environment.environmentId}
            draftUrl={draftUrls?.[environment.environmentId]}
            onToggle={() => onToggle(environment.environmentId)}
            {...rowActions}
          />
        </RaisedSurface>
      ))}
    </View>
  );
}
