import { ProjectId, ThreadId } from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ProjectMemory from "./ProjectMemory.ts";

const database = NodeSqliteClient.layer({ filename: ":memory:" });
const layer = it.layer(ProjectMemory.layer.pipe(Layer.provide(database)));

const app = ProjectId.make("project-app");
const other = ProjectId.make("project-other");
const thread = {
  kind: "thread",
  threadId: ThreadId.make("thread-memory"),
  title: "Fix the release script",
} as const;

layer("ProjectMemory", (it) => {
  it.effect("keeps lines a rewrite drops in a searchable archive, per project", () =>
    Effect.gen(function* () {
      const memory = yield* ProjectMemory.ProjectMemory;
      yield* memory.remember({ projectId: app, note: "Run vp check:changed.", source: thread });
      yield* memory.remember({
        projectId: app,
        note: "Ship with\n  the release workflow.",
        source: thread,
      });
      yield* memory.remember({ projectId: other, note: "Another project.", source: thread });
      assert.equal(
        (yield* memory.read(app)).memory,
        "- 1970-01-01: Run vp check:changed.\n- 1970-01-01: Ship with the release workflow.",
      );

      const saved = yield* memory.replace({
        projectId: app,
        memory: "- 1970-01-01: Run vp check:changed.",
        source: thread,
      });
      assert.equal(saved.archivedLines, 1);
      yield* memory.archive({
        projectId: app,
        note: "Release how-to:\n1. Bump the version.\n2. Run the release workflow.",
        source: { kind: "user" },
      });

      const texts = (query: string) =>
        memory
          .search({ projectId: app, query, limit: 10 })
          .pipe(Effect.map((notes) => notes.map((note) => note.text)));
      assert.deepEqual(yield* texts("RELEASE workflow"), [
        "Release how-to:\n1. Bump the version.\n2. Run the release workflow.",
        "1970-01-01: Ship with the release workflow.",
      ]);
      assert.deepEqual(yield* texts("100%"), []);
      const [dropped] = yield* memory.search({ projectId: app, query: "ship", limit: 10 });
      assert.deepEqual(dropped?.source, thread);

      // Another project's id cannot delete or see this project's notes.
      yield* memory.deleteNote({ projectId: other, noteId: dropped!.id });
      assert.equal((yield* memory.read(app)).archivedNotes, 2);
      yield* memory.deleteNote({ projectId: app, noteId: dropped!.id });
      assert.deepEqual(yield* texts("ship"), []);
      assert.equal((yield* memory.read(other)).memory, "- 1970-01-01: Another project.");
    }),
  );

  it.effect("refuses a memory over the cap and an edit started from an older version", () =>
    Effect.gen(function* () {
      const memory = yield* ProjectMemory.ProjectMemory;
      const projectId = ProjectId.make("project-limits");
      const start = yield* memory.runCommand({
        type: "set-memory",
        projectId,
        memory: "- Use pnpm.",
        expectedUpdatedAt: null,
      });

      const tooLong = yield* memory
        .remember({ projectId, note: "x".repeat(8_000), source: thread })
        .pipe(Effect.flip);
      assert.equal(tooLong._tag, "ProjectMemoryTooLongError");

      const stale = yield* memory
        .runCommand({ type: "set-memory", projectId, memory: "", expectedUpdatedAt: null })
        .pipe(Effect.flip);
      assert.equal(stale._tag, "ProjectMemoryConflictError");
      assert.equal((yield* memory.read(projectId)).memory, "- Use pnpm.");

      const cleared = yield* memory.runCommand({
        type: "set-memory",
        projectId,
        memory: "",
        expectedUpdatedAt: start.updatedAt,
      });
      assert.deepEqual(
        { memory: cleared.memory, archivedNotes: cleared.archivedNotes },
        { memory: "", archivedNotes: 1 },
      );
    }),
  );
});
