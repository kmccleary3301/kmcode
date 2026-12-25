import { trimAsciiWhitespace } from "@t3tools/contracts/baseSchemas";
import { resolveCheckoutBranch } from "@t3tools/client-runtime/checkout-branch";
import { sanitizeNewRefName } from "@t3tools/shared/git";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { SheetHeader } from "../../../components/ui/SheetHeader";
import { FitSheet } from "../../../components/ui/FitSheet";
import { FormField, FormSection } from "../../../components/ui/FormSection";
import { ListChoiceRow } from "../../../components/ui/ListChoiceRow";
import { ListSection } from "../../../components/ui/ListSection";
import { ListToggleRow } from "../../../components/ui/ListToggleRow";
import { useEnvironmentQuery } from "../../../state/query";
import { usePaginatedBranches } from "../../../state/queries";
import { useThreadSelection } from "../../../state/use-thread-selection";
import { useSelectedThreadGitActions } from "../../../state/use-selected-thread-git-actions";
import { useSelectedThreadGitState } from "../../../state/use-selected-thread-git-state";
import { useSelectedThreadWorktree } from "../../../state/use-selected-thread-worktree";
import { vcsEnvironment } from "../../../state/vcs";
import { useRefreshBranchesOnFocus } from "../use-refresh-branches-on-focus";
import { SheetActionButton } from "./gitSheetComponents";

type GitBranchesSheetProps = StaticScreenProps<{
  readonly environmentId: string;
  readonly threadId: string;
}>;

export function GitBranchesSheet(_props: GitBranchesSheetProps) {
  const gt = useGT();
  const navigation = useNavigation();
  const { selectedThread } = useThreadSelection();
  const { selectedThreadCwd } = useSelectedThreadWorktree();
  useRefreshBranchesOnFocus(selectedThread?.environmentId, selectedThreadCwd);
  const gitState = useSelectedThreadGitState();
  const gitActions = useSelectedThreadGitActions();
  const { canChangeThreadBranch } = gitActions;

  const gitStatus = useEnvironmentQuery(
    selectedThread !== null && selectedThreadCwd !== null
      ? vcsEnvironment.branch({
          environmentId: selectedThread.environmentId,
          input: { cwd: selectedThreadCwd },
        })
      : null,
  );

  const currentWorktreePath = selectedThreadCwd;
  const branchPages = usePaginatedBranches({
    environmentId: selectedThread?.environmentId ?? null,
    cwd: selectedThreadCwd,
    query: null,
    refKind: "local",
  });
  // The saved first page shows until the live pages answer, including offline.
  // Servers older than refKind return remote refs too.
  const availableBranches =
    branchPages.data === null
      ? gitState.selectedThreadBranches
      : branchPages.refs.filter((branch) => !branch.isRemote);
  // Live ref pages stay waiting for changes, so only an unanswered first page is loading.
  const branchesLoading =
    branchPages.data === null && branchPages.isPending && availableBranches.length === 0;
  const busy = gitState.gitOperationLabel !== null;
  const currentBranch = resolveCheckoutBranch(
    gitStatus.data,
    availableBranches.find((branch) => branch.current)?.name ?? selectedThread?.branch ?? null,
  );

  const [newBranchName, setNewBranchName] = useState("");
  const [worktreeBaseBranchOverride, setWorktreeBaseBranchOverride] = useState<string | null>(null);
  const worktreeBaseBranch =
    worktreeBaseBranchOverride ?? currentBranch ?? selectedThread?.branch ?? "main";
  const baseBranch = trimAsciiWhitespace(worktreeBaseBranch);
  const [inWorktree, setInWorktree] = useState(false);
  const createBranch = () => {
    const created = inWorktree
      ? gitActions.onCreateSelectedThreadWorktree({ baseBranch, newBranch: newBranchName.trim() })
      : gitActions.onCreateSelectedThreadBranch(sanitizeNewRefName(newBranchName));
    void created.then((result) => {
      if (result === null || !navigation.isFocused()) return;
      setNewBranchName("");
      navigation.goBack();
    });
  };

  const isThisCheckout = (branch: (typeof availableBranches)[number]) =>
    branch.current || branch.worktreePath === currentWorktreePath;
  const disabledExistingBranchNames: Array<string> = [];
  for (const branch of availableBranches) {
    if (branch.worktreePath !== null && !isThisCheckout(branch)) {
      disabledExistingBranchNames.push(branch.name);
    }
  }
  const disabledExistingBranches = new Set(disabledExistingBranchNames);

  return (
    <FitSheet
      header={<SheetHeader title={gt`Branches & worktrees`} onClose={() => navigation.goBack()} />}
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
    >
      <ListSection
        title={gt`Branches`}
        footer={
          branchesLoading
            ? gt`Loading branches...`
            : availableBranches.length === 0
              ? gt`No local branches found.`
              : undefined
        }
      >
        {availableBranches.map((branch, index) => {
          const disabled = disabledExistingBranches.has(branch.name);
          const subtitle = branch.worktreePath
            ? isThisCheckout(branch)
              ? gt`Checked out in this thread`
              : gt`Checked out in another worktree`
            : branch.isDefault
              ? gt`Default branch`
              : undefined;

          return (
            <ListChoiceRow
              key={branch.name}
              label={branch.name}
              description={subtitle}
              selected={branch.current}
              separated={index > 0}
              disabled={!canChangeThreadBranch || busy || disabled}
              onPress={() => {
                void gitActions.onCheckoutSelectedThreadBranch(branch.name).then((result) => {
                  if (result === null || !navigation.isFocused()) return;
                  navigation.goBack();
                });
              }}
            />
          );
        })}
      </ListSection>
      {branchPages.data?.nextCursor != null ? (
        <SheetActionButton
          icon="arrow.down.circle"
          label={gt`Load more`}
          disabled={branchPages.isFetchingNextPage}
          onPress={branchPages.loadNext}
        />
      ) : null}

      <FormSection title={gt`New branch`}>
        <FormField
          value={newBranchName}
          onChangeText={setNewBranchName}
          placeholder="feature/mobile-polish"
          autoCapitalize="none"
          autoCorrect={false}
          accessibilityLabel={gt`New branch name`}
        />
        <View className="-mx-4">
          <ListToggleRow
            label={gt`Create in a new worktree`}
            value={inWorktree}
            onValueChange={setInWorktree}
          />
        </View>
        {inWorktree ? (
          <FormField
            label={gt`Base branch`}
            value={worktreeBaseBranch}
            onChangeText={setWorktreeBaseBranchOverride}
            placeholder="main"
            autoCapitalize="none"
            autoCorrect={false}
            accessibilityLabel={gt`Worktree base branch`}
          />
        ) : null}
        <SheetActionButton
          label={inWorktree ? gt`Create worktree` : gt`Create & checkout`}
          tone="primary"
          disabled={
            !canChangeThreadBranch ||
            busy ||
            newBranchName.trim().length === 0 ||
            (inWorktree && baseBranch.length === 0)
          }
          onPress={createBranch}
        />
      </FormSection>
    </FitSheet>
  );
}
