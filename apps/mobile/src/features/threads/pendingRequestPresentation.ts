import type { ProviderRequestKind } from "@t3tools/contracts/providerPolicy";
import { msg, type Msg } from "gt-react-native";

const approvalQuestionTitles = {
  command: msg`Run this command?`,
  "file-read": msg`Read this file?`,
  "file-change": msg`Edit this file?`,
  "mcp-elicitation": msg`Answer this MCP request?`,
  permission: msg`Allow this access?`,
} satisfies Record<ProviderRequestKind, string | Msg>;

export function approvalQuestionTitle(requestKind: string): string | Msg | null {
  switch (requestKind) {
    case "command":
      return approvalQuestionTitles.command;
    case "file-read":
      return approvalQuestionTitles["file-read"];
    case "file-change":
      return approvalQuestionTitles["file-change"];
    case "mcp-elicitation":
      return approvalQuestionTitles["mcp-elicitation"];
    case "permission":
      return approvalQuestionTitles.permission;
    default:
      return null;
  }
}
