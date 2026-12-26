import type { ColorValue } from "react-native";
import Svg, { Path } from "react-native-svg";
import { withUniwind } from "uniwind";

const ThemedPath = withUniwind(Path);

/** The KM monogram. */
export function T3Wordmark(props: {
  readonly height: number;
  readonly color?: ColorValue;
  readonly colorClassName?: string;
}) {
  const aspectRatio = 152.5 / 72;
  return (
    <Svg
      accessibilityLabel="KM"
      height={props.height}
      width={props.height * aspectRatio}
      viewBox="-12.25 29.5 152.5 72"
    >
      <ThemedPath
        d="M3.7977 83.9321 2.9451 65.8061 35.5076 31.5000H53.0290L23.6886 63.0513L14.8902 72.3757ZM-10.2517 99.5000V31.5000H5.3688V99.5000ZM36.3098 99.5000 12.0780 69.9119 22.4274 58.6882 54.6821 99.5000ZM61.6341 99.5000V31.5000H74.6181L103.5766 79.5285H96.7161L125.1319 31.5000H138.1160L138.2517 99.5000H123.5207L123.3850 54.1818H126.1603L103.4024 92.2663H96.3476L73.1057 54.1818H76.3651V99.5000Z"
        color={props.color}
        colorClassName={props.colorClassName}
        fill="currentColor"
      />
    </Svg>
  );
}
