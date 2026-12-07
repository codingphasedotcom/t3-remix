import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
  TrimmedString,
} from "./baseSchemas.ts";
import { clampedPositiveInt } from "./orchestratorMcp.ts";

/** The memory rides along with every turn, so it stays a short, curated list. */
export const MAX_PROJECT_MEMORY_CHARS = 8_000;
/** Archived notes are read only on request, so one can hold a whole how-to. */
export const MAX_PROJECT_MEMORY_NOTE_CHARS = 8_000;

export const ProjectMemoryNoteId = TrimmedNonEmptyString.pipe(Schema.brand("ProjectMemoryNoteId"));
export type ProjectMemoryNoteId = typeof ProjectMemoryNoteId.Type;

export const ProjectMemorySource = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("user") }),
  Schema.Struct({ kind: Schema.Literal("thread"), threadId: ThreadId, title: Schema.String }),
]);
export type ProjectMemorySource = typeof ProjectMemorySource.Type;

export const ProjectMemoryNote = Schema.Struct({
  id: ProjectMemoryNoteId,
  text: Schema.String,
  source: ProjectMemorySource,
  createdAt: IsoDateTime,
});
export type ProjectMemoryNote = typeof ProjectMemoryNote.Type;

export const ProjectMemorySnapshot = Schema.Struct({
  projectId: ProjectId,
  memory: Schema.String,
  updatedAt: Schema.NullOr(IsoDateTime),
  archivedNotes: NonNegativeInt,
});
export type ProjectMemorySnapshot = typeof ProjectMemorySnapshot.Type;

export const ProjectMemorySubscribeInput = Schema.Struct({ projectId: ProjectId });
export type ProjectMemorySubscribeInput = typeof ProjectMemorySubscribeInput.Type;

export const ProjectMemorySearchInput = Schema.Struct({
  projectId: ProjectId,
  query: TrimmedString.annotate({
    description: "Words every note must contain. Empty lists the newest.",
  }),
  limit: Schema.optional(clampedPositiveInt(100)),
});
export type ProjectMemorySearchInput = typeof ProjectMemorySearchInput.Type;

export const ProjectMemorySearchResult = Schema.Struct({
  notes: Schema.Array(ProjectMemoryNote),
});
export type ProjectMemorySearchResult = typeof ProjectMemorySearchResult.Type;

export const ProjectMemoryCommand = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("set-memory"),
    projectId: ProjectId,
    memory: Schema.String,
    /** The version the edit started from, so a change an agent made meanwhile is not lost. */
    expectedUpdatedAt: Schema.NullOr(IsoDateTime),
  }),
  Schema.Struct({
    type: Schema.Literal("delete-note"),
    projectId: ProjectId,
    noteId: ProjectMemoryNoteId,
  }),
]);
export type ProjectMemoryCommand = typeof ProjectMemoryCommand.Type;

export class ProjectMemoryTooLongError extends Schema.TaggedError<ProjectMemoryTooLongError>()(
  "ProjectMemoryTooLongError",
  {
    projectId: ProjectId,
    length: NonNegativeInt,
    limit: NonNegativeInt,
  },
) {
  override get message(): string {
    return `Project memory can hold ${this.limit} characters; this would make it ${this.length}.`;
  }
}

export class ProjectMemoryConflictError extends Schema.TaggedError<ProjectMemoryConflictError>()(
  "ProjectMemoryConflictError",
  { projectId: ProjectId },
) {
  override get message(): string {
    return "Project memory changed since you started editing. Review the latest version and save again.";
  }
}

export class ProjectMemoryStoreError extends Schema.TaggedError<ProjectMemoryStoreError>()(
  "ProjectMemoryStoreError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Could not read or save project memory.";
  }
}

export const ProjectMemoryError = Schema.Union([
  ProjectMemoryTooLongError,
  ProjectMemoryConflictError,
  ProjectMemoryStoreError,
]);
export type ProjectMemoryError = typeof ProjectMemoryError.Type;
