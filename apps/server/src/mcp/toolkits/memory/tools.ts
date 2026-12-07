import {
  OrchestratorMcpFailure,
  ProjectMemoryNote,
  TrimmedNonEmptyString,
  clampedPositiveInt,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
};

const SaveResult = Schema.Struct({
  remaining: Schema.Int.annotate({ description: "Characters left before the memory is full." }),
  archivedLines: Schema.Int.annotate({ description: "Lines dropped and kept in the archive." }),
});

const RememberTool = Tool.make("project_memory_remember", {
  ...shared,
  description:
    "Save a lasting lesson about this project for every later thread: a convention, a command, a gotcha, or a preference the user corrected you on. Not a log of this task; most tasks save nothing. archive: true keeps a long or rarely needed note, such as a release how-to, out of every thread's context; project_memory_search finds it.",
  parameters: Schema.Struct({
    note: TrimmedNonEmptyString.annotate({
      description: "One short, self-contained lesson; the date is added for you.",
    }),
    archive: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Union([SaveResult, Schema.Struct({ archived: ProjectMemoryNote })]),
}).annotate(Tool.Destructive, false);

const RewriteTool = Tool.make("project_memory_rewrite", {
  ...shared,
  description:
    "Replace the project memory with a condensed version when it is full or out of date: merge duplicates, fix what no longer holds. Lines you drop move to the archive.",
  parameters: Schema.Struct({
    content: Schema.String.annotate({ description: "The complete new memory." }),
  }),
  success: SaveResult,
}).annotate(Tool.Destructive, false);

const SearchTool = Tool.make("project_memory_search", {
  ...shared,
  description:
    "Search this project's archived memory notes: long how-tos and lessons dropped from the memory. Empty query lists the newest.",
  parameters: Schema.Struct({
    query: Schema.String.annotate({ description: "Words every note must contain." }),
    limit: Schema.optional(clampedPositiveInt(50)),
  }),
  success: Schema.Struct({ notes: Schema.Array(ProjectMemoryNote) }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

export const MemoryToolkit = Toolkit.make(RememberTool, RewriteTool, SearchTool);
