import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { EdgeFadeScroll } from "../../components/ui/EdgeFadeScroll";
import { tryOpenWebLink } from "../../lib/openExternalUrl";
import { CopyTextButton } from "./CopyTextButton";
import type { webSearchDetail } from "./webSearchDetail";

export function ThreadWebSearchDetail({
  search,
}: {
  readonly search: NonNullable<ReturnType<typeof webSearchDetail>>;
}) {
  const gt = useGT();
  const [raw, setRaw] = useState(false);
  const toggle = raw ? gt`Search results` : gt`Raw output`;
  return (
    <View>
      <View className="flex-row items-center gap-2">
        <SymbolView name="globe" size={16} tintColorClassName="accent-icon-subtle" />
        <Text className="min-w-0 flex-1 font-t3-medium text-xs" numberOfLines={2}>
          {search.query || gt`Web search`}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={toggle}
          className="min-h-11 max-w-[45%] justify-center rounded-lg px-1 active:bg-subtle-strong"
          onPress={() => setRaw(!raw)}
        >
          <Text className="font-t3-medium text-xs text-primary-text">{toggle}</Text>
        </Pressable>
      </View>
      <EdgeFadeScroll
        key={raw ? "raw" : "links"}
        className="max-h-80"
        keyboardShouldPersistTaps="handled"
        directionalLockEnabled
        showsVerticalScrollIndicator
      >
        {raw ? (
          <Text selectable className="font-mono text-2xs leading-normal text-foreground-secondary">
            {search.raw}
          </Text>
        ) : (
          <>
            {search.answer ? (
              <Text selectable className="pb-2 text-sm leading-normal">
                {search.answer}
              </Text>
            ) : null}
            {search.links.map((source) => (
              <View
                key={source.number}
                className="flex-row items-start gap-1 border-t-hairline border-border"
              >
                <Pressable
                  accessibilityRole="link"
                  accessibilityLabel={`${source.title}, ${source.host}`}
                  accessibilityHint={source.snippet || undefined}
                  className="min-h-11 min-w-0 flex-1 justify-center gap-1 rounded-lg py-2 active:bg-subtle-strong"
                  onPress={() => void tryOpenWebLink(source.href)}
                >
                  <View className="flex-row items-center gap-1.5">
                    <Text className="text-2xs tabular-nums text-foreground-muted">
                      [{source.number}]
                    </Text>
                    <Text numberOfLines={1} className="shrink text-xs text-foreground-secondary">
                      {source.host}
                    </Text>
                    {source.age ? (
                      <Text className="text-2xs text-foreground-muted" numberOfLines={1}>
                        {source.age}
                      </Text>
                    ) : null}
                    <SymbolView
                      name="arrow.up.right"
                      size={12}
                      tintColorClassName="accent-icon-subtle"
                    />
                  </View>
                  <Text numberOfLines={3} className="font-t3-medium text-sm text-primary-text">
                    {source.title}
                  </Text>
                  {source.snippet ? (
                    <Text
                      numberOfLines={3}
                      className="text-xs leading-normal text-foreground-secondary"
                    >
                      {source.snippet}
                    </Text>
                  ) : null}
                </Pressable>
                <CopyTextButton
                  accessibilityLabel={gt`Copy link to ${{ title: source.title }}`}
                  text={source.href}
                  buttonSize={44}
                  iconSize={15}
                />
              </View>
            ))}
          </>
        )}
      </EdgeFadeScroll>
    </View>
  );
}
