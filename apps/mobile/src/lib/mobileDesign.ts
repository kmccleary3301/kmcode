import { MOBILE_TYPOGRAPHY } from "./typography";
import { MOBILE_MOTION } from "./designTokens";

export const mobileDesign = {
  space: { xs: 4, sm: 8, md: 12, lg: 16, xl: 24 },
  radius: { sm: 12, md: 14, lg: 20, sheet: 28 },
  icon: { inline: 16, control: 20 },
  touch: 48,
  motion: {
    press: MOBILE_MOTION.press,
    release: MOBILE_MOTION.exit,
    disclose: MOBILE_MOTION.enter,
  },
  type: {
    caption: MOBILE_TYPOGRAPHY.label.fontSize,
    body: MOBILE_TYPOGRAPHY.body.fontSize,
    title: MOBILE_TYPOGRAPHY.headline.fontSize,
  },
} as const;
