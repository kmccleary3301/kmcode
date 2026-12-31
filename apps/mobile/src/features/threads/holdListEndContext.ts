import { createContext } from "react";
import type { ViewInstance } from "react-native";

/**
 * Call it before a block inside a row animates its own height. For that many milliseconds a list
 * at its end keeps the bottom of the block still, though it learns of each height a frame late.
 */
export const HoldListEndContext = createContext<
  (block: ViewInstance | null, duration: number) => void
>(() => {});
