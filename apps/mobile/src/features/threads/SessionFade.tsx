import { requireOptionalNativeModule } from "expo";
import { Component } from "react";
import { Platform } from "react-native";

import { keyboardPageChange } from "../layout/workspace/page-input";

const native =
  Platform.OS === "android"
    ? requireOptionalNativeModule<{
        coverSession(): boolean;
        uncoverSession(): Promise<void>;
      }>("T3ListEase")
    : null;

interface SessionFadeProps {
  /** The session this page shows, or null for a draft. */
  readonly session: string | null;
  readonly enabled: boolean;
}

/**
 * Fades one session into the next where both use the same page. The feed lets go of the last one
 * once its own rows are up. A class, because only it is told before the page changes.
 */
export class SessionFade extends Component<SessionFadeProps> {
  override shouldComponentUpdate(next: SessionFadeProps) {
    return next.session !== this.props.session || next.enabled !== this.props.enabled;
  }
  override getSnapshotBeforeUpdate(previous: SessionFadeProps) {
    // A draft becomes its session with the first message, which flies into the page by itself.
    if (previous.session === null || previous.session === this.props.session) return false;
    return this.props.enabled && !keyboardPageChange() && native?.coverSession() === true;
  }
  override componentDidUpdate(_previous: SessionFadeProps, _state: unknown, covered: boolean) {
    // A draft has no rows to wait for.
    if (covered && this.props.session === null) void native?.uncoverSession();
  }
  override render() {
    return null;
  }
}
