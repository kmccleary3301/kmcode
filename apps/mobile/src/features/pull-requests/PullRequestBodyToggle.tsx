import { useGT } from "gt-react-native";
import { Pressable, View } from "react-native";
import Animated from "react-native-reanimated";
import { SymbolView } from "../../components/ui/AppSymbol";
import { EdgeFade } from "../../components/ui/EdgeFade";
import { AppText as Text } from "../../components/ui/AppText";
import { FADE_OUT } from "../../components/ui/Motion";

export function PullRequestBodyToggle(props: {
  readonly expanded: boolean;
  readonly fadeColor: string;
  readonly accessibilityLabel?: string;
  readonly onPress: () => void;
}) {
  const gt = useGT();
  const { expanded, fadeColor } = props;
  return (
    <>
      {!expanded ? (
        <Animated.View
          pointerEvents="none"
          exiting={FADE_OUT}
          className="absolute inset-x-0 bottom-0 h-20"
        >
          <EdgeFade edge="bottom" color={fadeColor} className="flex-1" />
        </Animated.View>
      ) : null}
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        accessibilityLabel={props.accessibilityLabel}
        onPress={props.onPress}
        style={expanded ? undefined : { position: "absolute", bottom: 0 }}
        className="min-h-[44px] self-center justify-center active:opacity-70"
      >
        <View className="flex-row items-center gap-1.5 rounded-full border border-foreground/15 bg-grouped-card px-3 py-1">
          <SymbolView
            name={expanded ? "arrow.up" : "arrow.down"}
            size={12}
            tintColorClassName="accent-foreground"
          />
          <Text className="text-sm font-t3-medium text-foreground">
            {expanded ? gt`Show less` : gt`Show more`}
          </Text>
        </View>
      </Pressable>
    </>
  );
}
