import {
  parsePullRequestAnchor,
  pullRequestAnchorMatchesUrl,
} from "@t3tools/shared/pullRequestAnchor";
import { TimelineEvent } from "./PullRequestTimelineEvent";
import { PullRequestBodyToggle } from "./PullRequestBodyToggle";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import {
  pullRequestConversationThreads,
  type PullRequestActivity,
  type PullRequestComment,
} from "@t3tools/contracts/pullRequest";
import type { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import { StackActions, type NavigationProp } from "@react-navigation/native";
import { msg, T, useGT, useMessages, Var } from "gt-react-native";
import { useMemo, useState, type ComponentProps } from "react";
import { View } from "react-native";
import Animated from "react-native-reanimated";
import { parseMarkdownDocument } from "../../lib/markdownDocument";
import { AppText as Text } from "../../components/ui/AppText";
import { PressScale } from "../../components/ui/PressScale";
import { RaisedSurface } from "../../components/ui/RaisedSurface";
import { SymbolView } from "../../components/ui/AppSymbol";
import { isGitLabApprovalWithdrawal } from "@t3tools/client-runtime/pull-request-activity-filter";
import { orderByTime } from "@t3tools/client-runtime/time-order";
import { formatCompactRelativeTime } from "@t3tools/client-runtime/relative-time";
import { PullRequestAvatar } from "./PullRequestPresentation";
import { PullRequestMarkdown } from "./PullRequestMarkdown";
import { PullRequestCommentFooter } from "./PullRequestReactions";
import { collapsedTimelineCommentMarkdown } from "./PullRequestTimeline.logic";
import { useDisclosureLayout } from "../../components/ui/ListMotion";
import { pullRequestDescriptionContent } from "./pullRequestDescriptionContent";
import { discussionCommentCountLabel } from "./pullRequestDiffComments";
import { normalizedReviewState } from "./pullRequestStatus";
import type { PullRequestParams } from "./usePullRequestDiff";
import type { MessageResolver } from "../../i18n/messages";

type CommentActions = {
  readonly provider: SourceControlProviderKind | undefined;
  readonly permissions: ComponentProps<typeof PullRequestCommentFooter>["permissions"];
  readonly onChanged: () => void;
};

function TimelineComment({
  comment,
  params,
  actions,
}: {
  comment: PullRequestComment;
  params: PullRequestParams;
  actions: CommentActions;
}) {
  const target = parsePullRequestAnchor(params.navigationUrl);
  const linked =
    target?.kind === "timeline" && pullRequestAnchorMatchesUrl(target.anchor, comment.url);
  const [expanded, setExpanded] = useState(linked);
  const gt = useGT();
  const messages = useMessages();
  const { themeVariables: colors } = useAppearancePreferences();
  const long = comment.body.length > 450 || comment.body.split("\n").length > 8;
  const reveal = useDisclosureLayout();
  const content = useMemo(
    () => pullRequestDescriptionContent(parseMarkdownDocument(comment.body), [], messages),
    [comment.body, messages],
  );
  const preview = content.preview;
  const hasBody = Boolean(preview.trim() || content.attachments.length);
  const collapsed = hasBody && long && !expanded;
  const toggle =
    hasBody && long ? (
      <PullRequestBodyToggle
        expanded={expanded}
        fadeColor={colors["--color-grouped-card"]}
        onPress={() => setExpanded(!expanded)}
      />
    ) : null;
  const state = normalizedReviewState(comment.reviewState);
  const approved = state === "APPROVED";
  const historical = comment.approvalConfirmed === false;
  const changes = state === "CHANGES_REQUESTED";
  return (
    <TimelineEvent
      icon={approved ? "checkmark" : changes ? "doc.text" : "text.bubble"}
      tone={approved && !historical ? "success" : changes ? "danger" : undefined}
    >
      <RaisedSurface className="gap-2 p-3">
        <View accessible accessibilityRole="header" className="flex-row items-center gap-2">
          <PullRequestAvatar actor={comment.author} size={22} />
          <View className="min-w-0 flex-1">
            <Text className="text-sm">
              {historical ? (
                <T>
                  <Text className="font-t3-medium">
                    <Var>{comment.author?.login ?? gt`Unknown author`}</Var>
                  </Text>
                  <Text className="text-foreground-muted"> previously approved</Text>
                </T>
              ) : approved ? (
                <T>
                  <Text className="font-t3-medium">
                    <Var>{comment.author?.login ?? gt`Unknown author`}</Var>
                  </Text>
                  <Text className="text-foreground-muted"> approved</Text>
                </T>
              ) : isGitLabApprovalWithdrawal(comment, actions.provider) ? (
                <T>
                  <Text className="font-t3-medium">
                    <Var>{comment.author?.login ?? gt`Unknown author`}</Var>
                  </Text>
                  <Text className="text-foreground-muted"> withdrew approval</Text>
                </T>
              ) : changes ? (
                <T>
                  <Text className="font-t3-medium">
                    <Var>{comment.author?.login ?? gt`Unknown author`}</Var>
                  </Text>
                  <Text className="text-foreground-muted"> requested changes</Text>
                </T>
              ) : (
                <T>
                  <Text className="font-t3-medium">
                    <Var>{comment.author?.login ?? gt`Unknown author`}</Var>
                  </Text>
                  <Text className="text-foreground-muted"> commented</Text>
                </T>
              )}
            </Text>
          </View>
          <Text className="text-2xs text-foreground-tertiary">
            {formatCompactRelativeTime(comment.createdAt, messages)}
          </Text>
        </View>
        {comment.path ? (
          <Text className="font-mono text-2xs text-foreground-muted" numberOfLines={2}>
            {comment.path}
          </Text>
        ) : null}
        {hasBody ? (
          <Animated.View
            layout={expanded && long ? reveal : undefined}
            className={linked ? "gap-2 overflow-hidden rounded-xl bg-primary/10 p-3" : "gap-2"}
          >
            <View
              collapsable={false}
              style={collapsed ? { maxHeight: 240, overflow: "hidden" } : undefined}
            >
              <PullRequestMarkdown
                markdown={collapsed ? collapsedTimelineCommentMarkdown(comment.body) : comment.body}
                imageGroupMarkdown={comment.body}
              />
            </View>
            {collapsed ? toggle : null}
          </Animated.View>
        ) : null}
        <PullRequestCommentFooter
          collapsed={collapsed}
          params={params}
          comment={comment}
          permissions={actions.permissions}
          onChanged={actions.onChanged}
        />
        {expanded ? toggle : null}
      </RaisedSurface>
    </TimelineEvent>
  );
}

export function pullRequestTimelineRows(
  activity: PullRequestActivity,
  params: PullRequestParams,
  navigation: Pick<NavigationProp<ReactNavigation.RootParamList>, "navigate" | "dispatch">,
  actions: CommentActions,
  newestFirst: boolean,
  resolve: MessageResolver,
) {
  const linkTarget = parsePullRequestAnchor(params.navigationUrl);
  const threads = pullRequestConversationThreads(activity);
  const discussionIds = new Set(
    threads.flatMap((thread) => thread.comments.map((comment) => comment.id)),
  );
  const unordered = [
    ...activity.comments
      .filter((comment) => !discussionIds.has(comment.id))
      .map((comment) => ({
        key: `comment:${comment.id}`,
        date: comment.createdAt,
        content: (
          <TimelineComment
            key={
              linkTarget?.kind === "timeline" &&
              pullRequestAnchorMatchesUrl(linkTarget.anchor, comment.url)
                ? `${comment.id}:${params.navigationId ?? params.navigationUrl}`
                : comment.id
            }
            comment={comment}
            params={params}
            actions={actions}
          />
        ),
      })),
    ...threads.map((thread) => ({
      key: `discussion:${thread.id}`,
      date: thread.comments[0]?.createdAt ?? "",
      content: (
        <TimelineEvent icon="text.bubble" tone={thread.isResolved ? "success" : undefined}>
          <PressScale
            accessibilityRole="button"
            accessibilityLabel={
              thread.path === null
                ? thread.isResolved
                  ? resolve(msg("Open resolved discussion in the overview"))
                  : resolve(msg("Open unresolved discussion in the overview"))
                : thread.isResolved
                  ? resolve(msg`Open resolved discussion in ${{ path: thread.path }}`)
                  : resolve(msg`Open unresolved discussion in ${{ path: thread.path }}`)
            }
            onPress={() =>
              navigation.navigate("PullRequestDiscussion", { ...params, discussionId: thread.id })
            }
            className="self-stretch"
            contentClassName="self-stretch"
          >
            <RaisedSurface className="gap-2 p-3">
              <View className="flex-row items-center gap-2">
                <PullRequestAvatar actor={thread.comments[0]?.author ?? null} size={22} />
                <Text className="flex-1 text-sm">
                  <T>
                    <Text className="font-t3-medium">
                      <Var>
                        {thread.comments[0]?.author?.login ?? resolve(msg("Unknown author"))}
                      </Var>
                    </Text>
                    <Text className="text-foreground-muted"> started a discussion</Text>
                  </T>
                </Text>
                {thread.comments[0] ? (
                  <Text className="text-2xs text-foreground-tertiary">
                    {formatCompactRelativeTime(thread.comments[0].createdAt, resolve)}
                  </Text>
                ) : null}
              </View>
              <View className="flex-row items-center gap-2">
                {thread.path === null ? (
                  <Text className="flex-1 text-xs">
                    <T>Overview</T>
                  </Text>
                ) : (
                  <>
                    <SymbolView name="doc.text" size={14} tintColorClassName="accent-icon-muted" />
                    <Text className="flex-1 font-mono text-xs" numberOfLines={2}>
                      {thread.path}
                      {thread.line ? `:${thread.line}` : ""}
                    </Text>
                  </>
                )}
                <SymbolView name="chevron.right" size={12} tintColorClassName="accent-icon-muted" />
              </View>
              <Text className="text-xs text-foreground-muted">
                {thread.isResolved
                  ? resolve(msg({ context: "review thread state" })`Resolved`)
                  : resolve(msg({ context: "review thread state" })`Unresolved`)}
                {thread.isOutdated
                  ? ` · ${resolve(msg({ context: "review thread state" })`Outdated`)}`
                  : ""}{" "}
                ·{" "}
                {discussionCommentCountLabel(
                  thread.commentCount ?? thread.comments.length,
                  resolve,
                )}
              </Text>
            </RaisedSurface>
          </PressScale>
        </TimelineEvent>
      ),
    })),
    ...activity.commits.map((commit) => ({
      key: `commit:${commit.oid}`,
      date: commit.committedDate,
      content: (
        <TimelineEvent icon="commit" compact>
          <PressScale
            accessibilityRole="button"
            accessibilityLabel={resolve(
              msg`View commit ${{ sha: commit.oid.slice(0, 7) }}, ${{ headline: commit.messageHeadline }}`,
            )}
            onPress={() =>
              navigation.dispatch(
                StackActions.push("PullRequestFile", { ...params, commit: commit.oid, path: "" }),
              )
            }
            contentClassName="min-h-12 flex-row items-center gap-2"
          >
            <PullRequestAvatar actor={commit.authors?.[0] ?? null} size={22} />
            <Text className="min-w-0 flex-1 text-sm" numberOfLines={1}>
              {commit.messageHeadline}
            </Text>
            <Text className="font-mono text-2xs text-foreground-muted">
              {commit.oid.slice(0, 7)}
            </Text>
          </PressScale>
        </TimelineEvent>
      ),
    })),
  ];
  const events = orderByTime(unordered, (event) => event.date, newestFirst);
  if (activity.commentsTruncated || activity.reviewThreadsTruncated)
    events.push({
      key: "truncated",
      date: "",
      content: (
        <Text className="py-3 text-xs text-foreground-muted">
          <T>More activity is available on the provider.</T>
        </Text>
      ),
    });
  return events;
}
