import { OrchestratorMcpFailure, type ProjectMemoryError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as ProjectMemory from "../../../project/ProjectMemory.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { readCaller, unavailable } from "../../threadAccess.ts";
import { MemoryToolkit } from "./tools.ts";

// Memory steers every later thread in the project, so only a caller as trusted as those
// threads may write it; a sandboxed thread cannot plant instructions for a full-access one.
const WRITE_ACCESS = "save project memory";

const memoryFailure = (error: ProjectMemoryError) => {
  switch (error._tag) {
    case "ProjectMemoryTooLongError":
      return new OrchestratorMcpFailure({
        code: "invalid_request",
        message: `${error.message} Condense it with project_memory_rewrite, or keep a long note with archive: true.`,
      });
    case "ProjectMemoryConflictError":
      return new OrchestratorMcpFailure({ code: "invalid_request", message: error.message });
    case "ProjectMemoryStoreError":
      return unavailable();
  }
};

const make = Effect.gen(function* () {
  const memory = yield* ProjectMemory.ProjectMemory;

  const callingThread = Effect.fn("mcp.memory.callingThread")(function* () {
    const context = yield* readCaller();
    if (context.caller === undefined) {
      return yield* new OrchestratorMcpFailure({
        code: "thread_credential_required",
        message: "Project memory belongs to a project; call this from an agent in a T3 thread.",
      });
    }
    return context.caller;
  });

  return {
    project_memory_remember: McpToolAccess.writesOwnerWork(WRITE_ACCESS, (input) =>
      Effect.gen(function* () {
        const thread = yield* callingThread();
        const source = { kind: "thread", threadId: thread.id, title: thread.title } as const;
        if (input.archive === true) {
          const archived = yield* memory
            .archive({ projectId: thread.projectId, note: input.note, source })
            .pipe(Effect.mapError(memoryFailure));
          return { archived };
        }
        const saved = yield* memory
          .remember({ projectId: thread.projectId, note: input.note, source })
          .pipe(Effect.mapError(memoryFailure));
        return { remaining: saved.remaining, archivedLines: saved.archivedLines };
      }),
    ),

    project_memory_rewrite: McpToolAccess.writesOwnerWork(WRITE_ACCESS, (input) =>
      Effect.gen(function* () {
        const thread = yield* callingThread();
        const saved = yield* memory
          .replace({
            projectId: thread.projectId,
            memory: input.content,
            source: { kind: "thread", threadId: thread.id, title: thread.title },
          })
          .pipe(Effect.mapError(memoryFailure));
        return { remaining: saved.remaining, archivedLines: saved.archivedLines };
      }),
    ),

    project_memory_search: McpToolAccess.reads((input) =>
      Effect.gen(function* () {
        const thread = yield* callingThread();
        const notes = yield* memory
          .search({ projectId: thread.projectId, query: input.query, limit: input.limit ?? 20 })
          .pipe(Effect.mapError(memoryFailure));
        return { notes };
      }),
    ),
  } satisfies McpToolAccess.Handlers<typeof MemoryToolkit.tools>;
});

export const layer = McpToolAccess.toLayer(MemoryToolkit, make);
