export {
  AxTreeDiffStore,
  applyAnchoredDiff,
  computeAnchoredDiff,
  renderAnchoredDiffText,
  renderFullTreeText,
  type AnchoredTreeDelta,
  type AxDiffFallbackReason,
  type AxNode,
  type AxNodeBounds,
  type AxNodeUpdate,
  type AxOptionalField,
  type AxTreeDiffStoreOptions,
  type AxTreeObservationResult,
  type AxTreeSnapshot,
  type ObserveTreeOptions,
} from "./AnchoredTreeDiff.ts";

export {
  settleAfterAction,
  type OutcomeSettleOptions,
  type OutcomeSettleResult,
  type OutcomeSettlerClock,
  type SettleReason,
} from "./OutcomeSettler.ts";

export {
  OUTPUT_SHEDDING_PRIORITY,
  fenceUntrusted,
  formatActionReceipt,
  sanitizeSurrogates,
  shedOutputToBudget,
  utf8ByteLength,
  type ActionReceiptMeta,
  type OutputSectionName,
  type OutputSectionsInput,
  type ShedOutputOptions,
  type ShedOutputResult,
} from "./OutputHygiene.ts";
