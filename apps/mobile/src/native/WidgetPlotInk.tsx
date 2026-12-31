import { useId } from "react";
import { Circle, Defs, Line, LinearGradient, Path, Rect, Stop, Svg } from "react-native-svg";
import type { PlotInkProps } from "@stream-mdx/react-native";

/** Geometry and selection belong to Stream-MDX. Draw in one native SVG rather than
 * stacking a view per sample, which leaves visible seams along area charts. */
export function WidgetPlotInk({
  points,
  width,
  height,
  color,
  rule,
  kind,
  cursor,
  baseline,
  guides,
}: PlotInkProps) {
  const gradient = useId().replace(/:/g, "");
  const current = cursor ?? points.length - 1;
  const first = points[0]!;
  const last = points[points.length - 1]!;
  const compact = kind === "sparkline";
  const slot = width / points.length;
  const path =
    kind === "bar" ? "" : points.map(({ x, y }, i) => `${i ? "L" : "M"}${x} ${y}`).join(" ");
  return (
    <Svg width={width} height={height} accessible={false}>
      {guides.map((y) => (
        <Line key={y} x1={0} x2={width} y1={y} y2={y} stroke={rule} strokeDasharray="3 4" />
      ))}
      {kind === "bar" ? (
        points.map(({ x, y, emphasis }, i) => (
          <Rect
            key={x}
            x={x - slot * 0.34}
            y={Math.min(y, baseline)}
            width={slot * 0.68}
            height={Math.abs(y - baseline)}
            rx={Math.min(3, slot * 0.15)}
            fill={emphasis ?? color}
            opacity={i === current || emphasis ? 1 : 0.42}
          />
        ))
      ) : (
        <>
          {kind === "area" && (
            <>
              <Defs>
                <LinearGradient id={gradient} x1="0%" y1="0%" x2="0%" y2="100%">
                  <Stop offset="0%" stopColor={color} stopOpacity={0.21} />
                  <Stop offset="100%" stopColor={color} stopOpacity={0} />
                </LinearGradient>
              </Defs>
              <Path
                d={`${path} L${last.x} ${baseline} L${first.x} ${baseline} Z`}
                fill={`url(#${gradient})`}
              />
            </>
          )}
          <Path
            d={path}
            fill="none"
            stroke={color}
            strokeWidth={compact ? 1.55 : 2}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
          {points.map(({ x, y, emphasis }, i) => {
            if (i !== current && !emphasis) return null;
            const ink = emphasis ?? color;
            return (
              <PointMarker
                key={x}
                x={x}
                y={y}
                color={ink}
                compact={compact}
                guide={cursor === i ? height : 0}
              />
            );
          })}
        </>
      )}
    </Svg>
  );
}

function PointMarker({
  x,
  y,
  color,
  compact,
  guide,
}: {
  x: number;
  y: number;
  color: string;
  compact: boolean;
  guide: number;
}) {
  return (
    <>
      {guide > 0 && (
        <Line
          x1={x}
          x2={x}
          y1={0}
          y2={guide}
          stroke={color}
          strokeOpacity={0.45}
          strokeDasharray="3 3"
        />
      )}
      {!compact && <Circle cx={x} cy={y} r={8} fill={color} fillOpacity={0.16} />}
      <Circle cx={x} cy={y} r={compact ? 2.3 : 3.6} fill={color} />
    </>
  );
}
