import { MorphIcon as BaseMorphIcon, type MorphIconProps } from "morphicons/react";

/** Renders Lucide icon data and morphs between shapes when the icon changes. */
export function MorphIcon({ reducedMotion = "user", ...props }: MorphIconProps) {
  return <BaseMorphIcon reducedMotion={reducedMotion} {...props} />;
}
