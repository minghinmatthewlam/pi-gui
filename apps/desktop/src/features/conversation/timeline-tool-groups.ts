import type { DisplayTimelineItem, TimelineToolCall } from "../../../contracts/timeline-types";
import { toolUsageLabel } from "../../../contracts/tool-labels";
import { toolFilePath } from "./tool-file-path";
import { toolOutputImages } from "./tool-output-images";

export function groupCompletedTools(
  items: readonly DisplayTimelineItem[],
): readonly DisplayTimelineItem[] {
  const result: DisplayTimelineItem[] = [];
  let calls: TimelineToolCall[] = [];
  const flush = () => {
    const first = calls[0];
    if (first)
      result.push(calls.length === 1 ? first : { kind: "tool-group", id: first.id, calls });
    calls = [];
  };
  for (const item of items) {
    if (
      item.kind === "tool" &&
      item.status === "success" &&
      toolOutputImages(item.output).length === 0
    ) {
      // A skill or MCP call keeps its own row: grouping it would hide that it was used at all.
      if (toolUsageLabel(item.toolName, item.input)) {
        flush();
        result.push(item);
      } else {
        calls.push(item);
      }
    } else {
      flush();
      result.push(item);
    }
  }
  flush();
  return result;
}

export const toolGroupExpansionId = (callId: string): string => `tool-group:${callId}`;

export function toolGroupCounts(calls: readonly TimelineToolCall[]) {
  let commands = 0;
  let reads = 0;
  let explored = 0;
  let other = 0;
  const readFiles = new Set<string>();
  const files = new Set<string>();
  for (const call of calls) {
    if (["bash", "powershell", "shell", "exec", "terminal"].includes(call.toolName)) {
      commands += 1;
    } else if (call.toolName === "read") {
      const path = toolFilePath(call.input);
      if (path) readFiles.add(path.replaceAll("\\", "/").replace(/^\.\//, ""));
      else reads += 1;
    } else if (["grep", "find", "ls", "project_pointers", "tool_search"].includes(call.toolName)) {
      explored += 1;
    } else if (["edit", "write"].includes(call.toolName) && toolFilePath(call.input)) {
      files.add(toolFilePath(call.input).replaceAll("\\", "/").replace(/^\.\//, ""));
    } else {
      other += 1;
    }
  }
  return { commands, reads: readFiles.size + reads, explored, changed: files.size, other };
}
