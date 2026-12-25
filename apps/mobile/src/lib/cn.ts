import { type ClassValue, clsx } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

// Without these it reads our border utilities as border colors and drops one of the two.
const twMerge = extendTailwindMerge<"border-curve">({
  extend: {
    classGroups: {
      "border-curve": ["border-continuous", "border-circular"],
      "border-w-t": ["border-t-hairline"],
      "border-w-b": ["border-b-hairline"],
    },
  },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
