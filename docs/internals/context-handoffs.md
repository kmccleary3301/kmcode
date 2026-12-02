# Context handoffs

Portable provider and fork handoffs are textual summaries. They do not claim native provider context
parity.

`ContextHandoffServiceV2` includes user messages, assistant messages, command executions, file
changes, checkpoints, and prior handoffs. It skips other turn item types. For text-bearing items,
`compactText` replaces every whitespace run with one space, trims the result, and returns at most
240 characters. A truncated value contains the first 237 characters followed by `...`. File changes
carry the filename, while checkpoints carry only the number of files.

Provider handoffs use either the full eligible app history or the delta since that provider last
participated. Fork merge-back handoffs summarize eligible delta items from the child. Neither path
reconstructs provider-native session state, tool state, approvals, or omitted text.

Legacy v1 continuation uses a separate algorithm. It considers only user and assistant messages,
walks backward from the newest message, and builds a transcript suffix within a 32,000-character
budget. Do not describe that migration budget as the limit for portable handoffs, and do not describe
the 240-character prefix as a migration rule.

## Fresh-context boundaries

The run's persisted `freshContext` marker records the latest application-context boundary. Handoff,
fork, and merge-back selection excludes older run activity; MCP app context applies the same
boundary. Fork source history is tracked by exact run membership so rewinding the source timeline
does not discard history the fork already inherited. Scheduled fresh-context runs are excluded from
the thread boundary. KM currently sets the marker only for a user message whose trimmed,
case-insensitive text is exactly `/clear`; provider-native session recreation is not a boundary.

`T3CODE_CONTEXT_HANDOFF_TOKEN_CAP` is converted to a four-byte-per-token history-size allowance,
bounded by the 64,000-byte ceiling. Existing provider context, the current request, attachments,
tools, and instructions are reserved separately; the request is never shortened.
