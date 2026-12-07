import {
  MAX_PROJECT_MEMORY_CHARS,
  MAX_PROJECT_MEMORY_NOTE_CHARS,
  ProjectMemoryConflictError,
  ProjectMemoryNoteId,
  ProjectMemoryStoreError,
  ProjectMemoryTooLongError,
  ThreadId,
  type IsoDateTime,
  type ProjectId,
  type ProjectMemoryCommand,
  type ProjectMemoryError,
  type ProjectMemoryNote,
  type ProjectMemorySnapshot,
  type ProjectMemorySource,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

type WriteError = ProjectMemoryTooLongError | ProjectMemoryStoreError;

export interface ProjectMemorySaveResult {
  readonly memory: string;
  /** Characters left before the memory is full. */
  readonly remaining: number;
  /** Lines the change took out of the memory, now kept in the archive. */
  readonly archivedLines: number;
}

export class ProjectMemory extends Context.Service<
  ProjectMemory,
  {
    readonly read: (
      projectId: ProjectId,
    ) => Effect.Effect<ProjectMemorySnapshot, ProjectMemoryStoreError>;
    readonly subscribe: (
      projectId: ProjectId,
    ) => Stream.Stream<ProjectMemorySnapshot, ProjectMemoryStoreError>;
    /** Adds one dated line to the memory every later turn starts with. */
    readonly remember: (input: {
      readonly projectId: ProjectId;
      readonly note: string;
      readonly source: ProjectMemorySource;
    }) => Effect.Effect<ProjectMemorySaveResult, WriteError>;
    /** Keeps a note in the archive only, where searches find it. */
    readonly archive: (input: {
      readonly projectId: ProjectId;
      readonly note: string;
      readonly source: ProjectMemorySource;
    }) => Effect.Effect<ProjectMemoryNote, WriteError>;
    /**
     * Replaces the memory. Lines it drops move to the archive. With `expectedUpdatedAt`, refuses
     * when the memory changed after that version.
     */
    readonly replace: (input: {
      readonly projectId: ProjectId;
      readonly memory: string;
      readonly source: ProjectMemorySource;
      readonly expectedUpdatedAt?: IsoDateTime | null;
    }) => Effect.Effect<ProjectMemorySaveResult, WriteError | ProjectMemoryConflictError>;
    readonly search: (input: {
      readonly projectId: ProjectId;
      readonly query: string;
      readonly limit: number;
    }) => Effect.Effect<ReadonlyArray<ProjectMemoryNote>, ProjectMemoryStoreError>;
    readonly deleteNote: (input: {
      readonly projectId: ProjectId;
      readonly noteId: ProjectMemoryNoteId;
    }) => Effect.Effect<void, ProjectMemoryStoreError>;
    /** A person's edit from a client; returns the memory as it now stands. */
    readonly runCommand: (
      command: ProjectMemoryCommand,
    ) => Effect.Effect<ProjectMemorySnapshot, ProjectMemoryError>;
  }
>()("t3/project/ProjectMemory") {}

interface NoteRow {
  readonly noteId: number;
  readonly text: string;
  readonly sourceThreadId: string | null;
  readonly sourceTitle: string;
  readonly createdAt: string;
}

const toNote = (row: NoteRow): ProjectMemoryNote => ({
  id: ProjectMemoryNoteId.make(String(row.noteId)),
  text: row.text,
  source:
    row.sourceThreadId === null
      ? { kind: "user" }
      : { kind: "thread", threadId: ThreadId.make(row.sourceThreadId), title: row.sourceTitle },
  createdAt: row.createdAt,
});

const sourceColumns = (source: ProjectMemorySource) =>
  source.kind === "user"
    ? { threadId: null, title: "" }
    : { threadId: source.threadId, title: source.title };

/** A line is the unit of memory: dropping one keeps it findable in the archive. */
const memoryLines = (memory: string) =>
  memory
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

const droppedLines = (before: string, after: string) => {
  const kept = new Set(memoryLines(after));
  return memoryLines(before).filter((line) => !kept.has(line));
};

const likePattern = (term: string) =>
  `%${term.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_")}%`;

/** The memory a provider turn starts with; a failed read sends none rather than failing the turn. */
export const forProvider = Effect.fn("ProjectMemory.forProvider")(function* (
  memory: ProjectMemory["Service"],
  projectId: ProjectId,
) {
  const snapshot = yield* memory.read(projectId).pipe(
    Effect.catchTags({
      ProjectMemoryStoreError: (cause) =>
        Effect.logWarning("Failed to read project memory.", { cause }).pipe(Effect.as(null)),
    }),
  );
  return snapshot?.memory ?? "";
});

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const changes = yield* PubSub.unbounded<ProjectId>();
  // Every write reads the memory first, so two agents saving at once must not interleave.
  const writeLock = yield* Semaphore.make(1);

  // Fork-owned tables live outside the shared migration sequence, as the board's do: the
  // migrator skips ids below the highest recorded, so a fork id would hide a later upstream one.
  yield* sql`
    CREATE TABLE IF NOT EXISTS project_memory (
      project_id TEXT PRIMARY KEY,
      memory TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS project_memory_notes (
      note_id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id TEXT NOT NULL,
      text TEXT NOT NULL,
      source_thread_id TEXT,
      source_title TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_project_memory_notes_project
    ON project_memory_notes(project_id)
  `;

  const fail = (cause: unknown) => new ProjectMemoryStoreError({ cause });
  const now = DateTime.now.pipe(Effect.map(DateTime.formatIso));

  const read = Effect.fn("ProjectMemory.read")(function* (projectId: ProjectId) {
    const [row] = yield* sql<{ readonly memory: string; readonly updatedAt: string }>`
        SELECT memory, updated_at AS "updatedAt" FROM project_memory WHERE project_id = ${projectId}
      `.pipe(NodeSqliteClient.readOnly);
    const [count] = yield* sql<{ readonly notes: number }>`
        SELECT COUNT(*) AS notes FROM project_memory_notes WHERE project_id = ${projectId}
      `.pipe(NodeSqliteClient.readOnly);
    return {
      projectId,
      memory: row?.memory ?? "",
      updatedAt: row?.updatedAt ?? null,
      archivedNotes: count?.notes ?? 0,
    } satisfies ProjectMemorySnapshot;
  }, Effect.mapError(fail));

  const subscribe: ProjectMemory["Service"]["subscribe"] = (projectId) =>
    Stream.unwrap(
      Effect.gen(function* () {
        // Subscribe before the first read so a change in between is not lost.
        const subscription = yield* PubSub.subscribe(changes);
        return Stream.concat(
          Stream.fromEffect(read(projectId)),
          Stream.fromSubscription(subscription).pipe(
            Stream.filter((changed) => changed === projectId),
            Stream.mapEffect(() => read(projectId)),
          ),
        );
      }),
    );

  const insertNote = Effect.fn("ProjectMemory.insertNote")(function* (input: {
    readonly projectId: ProjectId;
    readonly text: string;
    readonly source: ProjectMemorySource;
    readonly createdAt: string;
  }) {
    const source = sourceColumns(input.source);
    // Callers map the failure, so a transaction around several inserts wraps it once.
    const [row] = yield* sql<{ readonly noteId: number }>`
      INSERT INTO project_memory_notes
        (project_id, text, source_thread_id, source_title, created_at)
      VALUES
        (${input.projectId}, ${input.text}, ${source.threadId}, ${source.title}, ${input.createdAt})
      RETURNING note_id AS "noteId"
    `;
    return {
      id: ProjectMemoryNoteId.make(String(row?.noteId)),
      text: input.text,
      source: input.source,
      createdAt: input.createdAt,
    } satisfies ProjectMemoryNote;
  });

  const currentMemory = (projectId: ProjectId) =>
    sql<{ readonly memory: string; readonly updatedAt: string }>`
      SELECT memory, updated_at AS "updatedAt" FROM project_memory WHERE project_id = ${projectId}
    `.pipe(
      Effect.map(([row]) => row ?? null),
      Effect.mapError(fail),
    );

  /** Writes `next` and archives what it dropped; the caller holds the write lock. */
  const save = Effect.fn("ProjectMemory.save")(function* (input: {
    readonly projectId: ProjectId;
    readonly before: string;
    readonly next: string;
    readonly source: ProjectMemorySource;
  }) {
    if (input.next.length > MAX_PROJECT_MEMORY_CHARS) {
      return yield* new ProjectMemoryTooLongError({
        projectId: input.projectId,
        length: input.next.length,
        limit: MAX_PROJECT_MEMORY_CHARS,
      });
    }
    const updatedAt = yield* now;
    const dropped = droppedLines(input.before, input.next);
    yield* Effect.gen(function* () {
      for (const line of dropped) {
        yield* insertNote({
          projectId: input.projectId,
          // The bullet only made it a list item in the memory.
          text: line.replace(/^[-*]\s+/, ""),
          source: input.source,
          createdAt: updatedAt,
        });
      }
      yield* sql`
        INSERT INTO project_memory (project_id, memory, updated_at)
        VALUES (${input.projectId}, ${input.next}, ${updatedAt})
        ON CONFLICT(project_id) DO UPDATE SET memory = excluded.memory, updated_at = excluded.updated_at
      `;
    }).pipe(sql.withTransaction, Effect.mapError(fail));
    yield* PubSub.publish(changes, input.projectId);
    return {
      memory: input.next,
      remaining: MAX_PROJECT_MEMORY_CHARS - input.next.length,
      archivedLines: dropped.length,
    } satisfies ProjectMemorySaveResult;
  });

  const remember: ProjectMemory["Service"]["remember"] = Effect.fn("ProjectMemory.remember")(
    function* (input) {
      const day = (yield* now).slice(0, 10);
      const line = `- ${day}: ${input.note.trim().replaceAll(/\s*\n\s*/g, " ")}`;
      return yield* writeLock.withPermits(1)(
        Effect.gen(function* () {
          const before = (yield* currentMemory(input.projectId))?.memory ?? "";
          const next = before.trim().length === 0 ? line : `${before.trimEnd()}\n${line}`;
          return yield* save({ projectId: input.projectId, before, next, source: input.source });
        }),
      );
    },
  );

  const archive: ProjectMemory["Service"]["archive"] = Effect.fn("ProjectMemory.archive")(
    function* (input) {
      const text = input.note.trim();
      if (text.length > MAX_PROJECT_MEMORY_NOTE_CHARS) {
        return yield* new ProjectMemoryTooLongError({
          projectId: input.projectId,
          length: text.length,
          limit: MAX_PROJECT_MEMORY_NOTE_CHARS,
        });
      }
      const note = yield* insertNote({
        projectId: input.projectId,
        text,
        source: input.source,
        createdAt: yield* now,
      }).pipe(Effect.mapError(fail));
      yield* PubSub.publish(changes, input.projectId);
      return note;
    },
  );

  const replace: ProjectMemory["Service"]["replace"] = Effect.fn("ProjectMemory.replace")(
    function* (input) {
      return yield* writeLock.withPermits(1)(
        Effect.gen(function* () {
          const current = yield* currentMemory(input.projectId);
          if (
            input.expectedUpdatedAt !== undefined &&
            input.expectedUpdatedAt !== (current?.updatedAt ?? null)
          ) {
            return yield* new ProjectMemoryConflictError({ projectId: input.projectId });
          }
          return yield* save({
            projectId: input.projectId,
            before: current?.memory ?? "",
            next: input.memory.trim(),
            source: input.source,
          });
        }),
      );
    },
  );

  const search: ProjectMemory["Service"]["search"] = Effect.fn("ProjectMemory.search")(
    function* (input) {
      const terms = input.query.split(/\s+/).filter((term) => term.length > 0);
      const rows = yield* sql<NoteRow>`
        SELECT note_id AS "noteId", text, source_thread_id AS "sourceThreadId",
          source_title AS "sourceTitle", created_at AS "createdAt"
        FROM project_memory_notes
        WHERE ${sql.and([
          sql`project_id = ${input.projectId}`,
          ...terms.map((term) => sql`text LIKE ${likePattern(term)} ESCAPE '\\'`),
        ])}
        ORDER BY note_id DESC
        LIMIT ${input.limit}
      `.pipe(NodeSqliteClient.readOnly, Effect.mapError(fail));
      return rows.map(toNote);
    },
  );

  const deleteNote: ProjectMemory["Service"]["deleteNote"] = Effect.fn("ProjectMemory.deleteNote")(
    function* (input) {
      yield* sql`
        DELETE FROM project_memory_notes
        WHERE project_id = ${input.projectId} AND note_id = ${Number(input.noteId)}
      `.pipe(Effect.mapError(fail));
      yield* PubSub.publish(changes, input.projectId);
    },
  );

  const runCommand: ProjectMemory["Service"]["runCommand"] = Effect.fn("ProjectMemory.runCommand")(
    function* (command) {
      switch (command.type) {
        case "set-memory":
          yield* replace({
            projectId: command.projectId,
            memory: command.memory,
            source: { kind: "user" },
            expectedUpdatedAt: command.expectedUpdatedAt,
          });
          break;
        case "delete-note":
          yield* deleteNote({ projectId: command.projectId, noteId: command.noteId });
          break;
      }
      return yield* read(command.projectId);
    },
  );

  return ProjectMemory.of({
    read,
    subscribe,
    remember,
    archive,
    replace,
    search,
    deleteNote,
    runCommand,
  });
});

export const layer = Layer.effect(ProjectMemory, make);

/** A project without memory, for harnesses that run turns without the database. */
export const layerEmpty = Layer.mock(ProjectMemory)({
  read: (projectId) => Effect.succeed({ projectId, memory: "", updatedAt: null, archivedNotes: 0 }),
});
