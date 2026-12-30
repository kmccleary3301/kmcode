import { requireOptionalNativeModule } from "expo";
import { Component } from "react";
import { Platform } from "react-native";

import { keyboardPageChange } from "../layout/workspace/page-input";

const native =
  Platform.OS === "android"
    ? requireOptionalNativeModule<{
        coverSession(length: number): boolean;
        sessionMounted(): Promise<void>;
        uncoverSession(): Promise<void>;
      }>("T3ListEase")
    : null;

export const sessionKey = (environmentId: string, threadId: string) =>
  `${environmentId}:${threadId}`;

let sent: string | null = null;

/** Tells the page which session its draft becomes. Its first message flies in, so nothing fades. */
export function draftSentTo(session: string) {
  sent = session;
}

interface SessionFadeProps {
  /** The session this page shows, or null for a draft. */
  readonly session: string | null;
  readonly enabled: boolean;
  /** How long the fade takes against its times at normal speed. */
  readonly length: number;
}

/**
 * Fades one session into the next where both use the same page. The feed lets go of the last one
 * once its own rows are up. A class, because only it is told before the page changes.
 */
export class SessionFade extends Component<SessionFadeProps> {
  override shouldComponentUpdate(next: SessionFadeProps) {
    return (
      next.session !== this.props.session ||
      next.enabled !== this.props.enabled ||
      next.length !== this.props.length
    );
  }
  override getSnapshotBeforeUpdate(previous: SessionFadeProps) {
    if (previous.session === this.props.session) return false;
    const becomesSession = sent !== null && sent === this.props.session;
    sent = null;
    if (becomesSession) return false;
    const { enabled, length } = this.props;
    return enabled && !keyboardPageChange() && native?.coverSession(length) === true;
  }
  override componentDidUpdate(_previous: SessionFadeProps, _state: unknown, covered: boolean) {
    if (!covered) return;
    // A draft has no rows to wait for.
    if (this.props.session === null) void native?.uncoverSession();
    // The new page reaches the screen when this task ends, which can be long after the commit.
    else setTimeout(() => void native?.sessionMounted(), 0);
  }
  override render() {
    return null;
  }
}
