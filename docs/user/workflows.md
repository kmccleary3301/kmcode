# Workflows

Workflows are durable TypeScript scripts that coordinate agent steps, code, and questions for a person. Their runs keep progress across server restarts. Use a workflow for a multi-stage process; use a scheduled task for a single prompt on a timer.

## Enable and open Workflows

On the server that will run them, turn on **Settings → Labs → Workflows**. Workflows are server-specific, so enable them on each server where you need to run or manage them.

Open the command palette and choose **Open workflows**. The command appears when a connected server has workflows enabled. Choose **Needs you**, **Running**, or **All** to find a run. On **Needs you**, the question-kind filter narrows the open questions.

Select a run to review its steps, child runs, and references. Agent steps link to their conversation. The conversation's workflow breadcrumb returns to the run.

## Answer or withdraw a question

Select an answer and choose **Answer**. Some choices require a reason; the page marks those choices and won't submit until the reason is filled in. A question may also include links with context for deciding.

Choose **Withdraw question** to close the question without cancelling the run. The workflow receives no answer for that question and can decide what to do next. Use **Cancel run** to stop the run instead. A paused run can be continued with **Resume**.

## Edit workflow definitions

Choose **Definitions** on the Workflows page to browse the server's workflow files. Select a file to edit, or create a new file, then choose **Save**. The server validates definitions as it loads them and reports problems in the editor. Deleting a file removes it from that server's definitions.

## Link a run to an issue or pull request

Associate a run with the issue, pull request, or other item it works on by calling `subject` in the workflow. Provide a stable key, a JSON address, a title, and the item URL:

```ts
yield *
  subject({
    kind: "issue",
    key: `${owner}/${repo}#${issue.number}`,
    address: { owner, repo, number: issue.number },
    title: issue.title,
    url: issue.url,
  });
```

The subject is saved with the run. The workflow `about` MCP operation can find runs and open questions by subject URL; include a pull request reference when one is available.

Workflow runs only make progress while their server is online. Reconnect to that server to see current run status and continue managing its workflows.
