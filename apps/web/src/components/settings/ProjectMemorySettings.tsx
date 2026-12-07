import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  MAX_PROJECT_MEMORY_CHARS,
  type EnvironmentId,
  type ProjectId,
  type ProjectMemoryCommand,
  type ProjectMemoryNote,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { T, useGT, useMessages } from "gt-react";
import { Trash2Icon } from "lucide-react";
import { useState } from "react";

import type { SidebarProjectGroupMember } from "../../sidebarProjectGrouping";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import {
  projectMemoryCommand,
  projectMemoryLive,
  projectMemorySearch,
} from "../../state/projectMemory";
import { useDebouncedValue } from "../../state/queries";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { SettingsRow, SettingsSection } from "./settingsLayout";

const SEARCH_DEBOUNCE_MS = 200;
const SEARCH_LIMIT = 50;

/** The memory every new thread in a checkout starts with, and the archive agents search. */
export function ProjectMemorySettings({
  members,
}: {
  members: ReadonlyArray<SidebarProjectGroupMember>;
}) {
  return members.map((member) => (
    <CheckoutMemory
      key={`${member.environmentId}:${member.id}`}
      member={member}
      showCheckout={members.length > 1}
    />
  ));
}

function useRunMemoryCommand(environmentId: EnvironmentId) {
  const gt = useGT();
  const command = useAtomCommand(projectMemoryCommand, { reportFailure: false });
  return async (input: ProjectMemoryCommand, failureTitle: string) => {
    const result = await command({ environmentId, input });
    if (result._tag === "Success") return result.value;
    if (!Cause.hasInterruptsOnly(result.cause)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: failureTitle,
        description: error instanceof Error ? error.message : gt("Try again."),
      });
    }
    return null;
  };
}

function CheckoutMemory({
  member,
  showCheckout,
}: {
  member: SidebarProjectGroupMember;
  showCheckout: boolean;
}) {
  const gt = useGT();
  const environmentId = member.environmentId;
  const projectId = member.id;
  const canEdit = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const live = useEnvironmentQuery(projectMemoryLive({ environmentId, input: { projectId } }));
  const run = useRunMemoryCommand(environmentId);
  // The version the edit started from, so an agent's save in between is never overwritten unseen.
  const [draft, setDraft] = useState<{ text: string; base: string | null } | null>(null);
  const [saving, setSaving] = useState(false);
  const snapshot = live.data;
  const checkout = showCheckout ? (
    <span className="mt-1 block truncate">
      {member.environmentLabel ?? gt("Environment")} · {member.workspaceRoot}
    </span>
  ) : null;

  if (snapshot === null) {
    return (
      <SettingsSection
        id="project-memory"
        title={gt("Memory", { $context: "noun, lessons agents keep about a project" })}
      >
        <SettingsRow
          title={live.error === null ? gt("Loading memory…") : gt("Could not load memory")}
          description={
            <>
              {live.error}
              {checkout}
            </>
          }
          control={
            live.error === null ? null : (
              <Button size="xs" variant="outline" onClick={live.refresh}>
                <T>Retry</T>
              </Button>
            )
          }
        />
      </SettingsSection>
    );
  }

  const text = draft?.text ?? snapshot.memory;
  const changedUnderneath = draft !== null && draft.base !== snapshot.updatedAt;
  const tooLong = text.trim().length > MAX_PROJECT_MEMORY_CHARS;

  const save = async () => {
    if (draft === null) return;
    setSaving(true);
    const saved = await run(
      { type: "set-memory", projectId, memory: draft.text, expectedUpdatedAt: draft.base },
      gt("Could not save memory"),
    );
    setSaving(false);
    if (saved === null) return;
    setDraft(null);
    const archived = saved.archivedNotes - snapshot.archivedNotes;
    if (archived > 0) {
      toastManager.add({
        type: "success",
        title: gt("Memory saved"),
        description: gt(
          "{count, plural, one {{count} removed line moved to the archive.} other {{count} removed lines moved to the archive.}}",
          { count: archived },
        ),
      });
    }
  };

  return (
    <SettingsSection
      id="project-memory"
      title={gt("Memory", { $context: "noun, lessons agents keep about a project" })}
    >
      <SettingsRow
        title={gt("Project memory")}
        description={
          <>
            <T>
              Every new thread in this project starts with these lessons. Agents add to it when you
              correct them or they learn something lasting, and lines removed from it move to the
              archive.
            </T>
            {checkout}
          </>
        }
      >
        <div className="mt-3 pb-3.5">
          <Textarea
            aria-label={gt("Project memory")}
            aria-invalid={tooLong || undefined}
            rows={6}
            value={text}
            disabled={!canEdit || saving}
            placeholder={gt("- Use pnpm, not npm, in this repository.")}
            onChange={(event) =>
              setDraft({ text: event.target.value, base: draft?.base ?? snapshot.updatedAt })
            }
          />
          {changedUnderneath ? (
            <Alert className="mt-2" variant="warning">
              <AlertDescription>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="min-w-0 flex-1">
                    <T>This memory changed while you were editing.</T>
                  </span>
                  <Button size="xs" variant="outline" onClick={() => setDraft(null)}>
                    <T>Load latest</T>
                  </Button>
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => setDraft({ text: draft.text, base: snapshot.updatedAt })}
                  >
                    <T>Keep mine</T>
                  </Button>
                </div>
              </AlertDescription>
            </Alert>
          ) : null}
          <div className="mt-2 flex items-center gap-2">
            <span
              className={
                tooLong
                  ? "text-xs text-destructive tabular-nums"
                  : "text-xs text-muted-foreground tabular-nums"
              }
            >
              {text.trim().length.toLocaleString()} / {MAX_PROJECT_MEMORY_CHARS.toLocaleString()}
            </span>
            {draft === null ? null : (
              <div className="ms-auto flex gap-2">
                <Button size="xs" variant="ghost" disabled={saving} onClick={() => setDraft(null)}>
                  <T>Discard</T>
                </Button>
                <Button
                  size="xs"
                  disabled={saving || tooLong || changedUnderneath}
                  onClick={() => void save()}
                >
                  <T>Save</T>
                </Button>
              </div>
            )}
          </div>
        </div>
      </SettingsRow>
      <ArchivedNotes
        environmentId={environmentId}
        projectId={projectId}
        count={snapshot.archivedNotes}
        canEdit={canEdit}
      />
    </SettingsSection>
  );
}

function ArchivedNotes({
  environmentId,
  projectId,
  count,
  canEdit,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  count: number;
  canEdit: boolean;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const debouncedQuery = useDebouncedValue(query.trim(), SEARCH_DEBOUNCE_MS);
  const search = useEnvironmentQuery(
    open && count > 0
      ? projectMemorySearch({
          environmentId,
          input: { projectId, query: debouncedQuery, limit: SEARCH_LIMIT },
        })
      : null,
  );
  const run = useRunMemoryCommand(environmentId);
  const notes = search.data?.notes ?? [];

  return (
    <SettingsRow
      title={gt("Archive", { $context: "noun, where older memory notes are kept" })}
      description={
        count === 0
          ? gt(
              "Empty. Long how-tos and lines removed from memory land here; agents search it when they need them.",
            )
          : gt(
              "{count, plural, one {{count} note agents search when they need it.} other {{count} notes agents search when they need them.}}",
              { count },
            )
      }
      control={
        count === 0 ? null : (
          <Button size="xs" variant="outline" onClick={() => setOpen(!open)}>
            {open
              ? gt("Hide", { $context: "verb, hides the archived notes" })
              : gt("Show", { $context: "verb, shows the archived notes" })}
          </Button>
        )
      }
    >
      {open && count > 0 ? (
        <div className="mt-3 space-y-2 pb-3.5">
          <Input
            type="search"
            size="sm"
            aria-label={gt("Search the archive")}
            placeholder={gt("Search the archive")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          {search.error !== null && search.data === null ? (
            <p className="text-xs text-destructive">{search.error}</p>
          ) : search.data === null ? (
            <p className="text-xs text-muted-foreground">
              <T>Searching…</T>
            </p>
          ) : notes.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              <T>No notes match.</T>
            </p>
          ) : (
            <ul className="divide-y rounded-lg border">
              {notes.map((note) => (
                <ArchivedNote
                  key={note.id}
                  note={note}
                  canDelete={canEdit}
                  onDelete={() =>
                    void run(
                      { type: "delete-note", projectId, noteId: note.id },
                      gt("Could not delete the note"),
                    )
                  }
                />
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </SettingsRow>
  );
}

function ArchivedNote({
  note,
  canDelete,
  onDelete,
}: {
  note: ProjectMemoryNote;
  canDelete: boolean;
  onDelete: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const source =
    note.source.kind === "user" ? gt("Saved by you") : note.source.title || gt("A thread");
  return (
    <li className="flex items-start gap-2 px-3 py-2">
      <div className="min-w-0 flex-1">
        <p className="text-xs whitespace-pre-wrap wrap-anywhere">{note.text}</p>
        <p className="mt-1 truncate text-2xs text-muted-foreground">
          {source} · {formatRelativeTimeLabel(note.createdAt, undefined, messages)}
        </p>
      </div>
      {canDelete ? (
        <Button size="icon-xs" variant="ghost" aria-label={gt("Delete note")} onClick={onDelete}>
          <Trash2Icon />
        </Button>
      ) : null}
    </li>
  );
}
