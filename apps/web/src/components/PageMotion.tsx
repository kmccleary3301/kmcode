import { Component } from "react";
import { enterPage, leavePage } from "~/lib/pageTransitions";

interface PageMotionProps {
  readonly page: { readonly pathname: string };
  /** Names the history entry that is on its way in. */
  readonly entry: () => string | undefined;
}

/** Keeps what a page showed until the next one is ready, then lets the two pass each other. */
export class PageMotion extends Component<PageMotionProps> {
  override shouldComponentUpdate(next: PageMotionProps) {
    return next.page !== this.props.page;
  }
  override getSnapshotBeforeUpdate(previous: PageMotionProps) {
    const { page, entry } = this.props;
    return leavePage(document, previous.page.pathname, page.pathname, entry());
  }
  override componentDidUpdate(
    _previous: PageMotionProps,
    _state: unknown,
    left: ReturnType<typeof leavePage>,
  ) {
    enterPage(document, this.props.page.pathname, this.props.entry(), left);
  }
  override render() {
    return null;
  }
}
