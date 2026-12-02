import type {
  BoardAgentId,
  BoardRoutine,
  BoardRoutineId,
  BoardRoutineSchedule,
  BoardRoutineWebhook,
  BoardSnapshot,
  BoardTaskId,
  EnvironmentId,
} from "@t3tools/contracts";
import {
  parseWebhookFilterDrafts,
  webhookFilterDrafts,
  type WebhookFilterDraft,
} from "@t3tools/client-runtime/scheduled-task-webhook";
import { webhookAddress } from "@t3tools/client-runtime/webhook-address";
import { CopyIcon, PencilIcon, PlayIcon, PlusIcon, RepeatIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { namedClipboardTarget, useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { cn } from "../../lib/utils";
import { useEnvironmentHttpBaseUrl } from "../../state/environments";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { ScrollArea } from "../ui/scroll-area";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { AgentName, YouName } from "./AgentAvatar";
import { AgentSelect } from "./AgentSelect";
import type { RunBoardCommand } from "./BoardPage";
import {
  agentById,
  boardStatusLabel,
  localDateTimeInput,
  nextTimeOfDay,
  repeatLabel,
  ROUTINE_REPEATS,
  scheduleLabel,
  WEEKDAY_NAMES,
  WORKDAYS,
} from "./board.logic";
import {
  REMIX_CARD,
  REMIX_INSET,
  REMIX_SHELL,
  RemixBubble,
  RemixButton,
  RemixHeading,
  RemixIconTile,
  RemixTitle,
} from "./RemixSurface";
import {
  filledFilterDrafts,
  NO_SIGNATURE,
  RoutineCalls,
  signatureDraft,
  signatureFromDraft,
  WebhookFiltersField,
  WebhookSignatureField,
  type SignatureDraft,
} from "./RoutineWebhookFields";

interface RoutineDraft {
  readonly id: BoardRoutineId | null;
  readonly title: string;
  readonly description: string;
  readonly assigneeAgentId: BoardAgentId | null;
  readonly assignedToUser: boolean;
  readonly repeat: BoardRoutineSchedule["type"];
  readonly everyDays: number;
  readonly weekdays: ReadonlyArray<number>;
  /** A `datetime-local` value in the viewer's time zone, for every-N-days routines. */
  readonly nextRun: string;
  /** HH:MM in the viewer's time zone, for weekday routines. */
  readonly time: string;
  readonly enabled: boolean;
  readonly webhook: BoardRoutineWebhook | null;
  readonly signature: SignatureDraft;
  /** A new signing secret; empty keeps the saved one. */
  readonly secret: string;
  readonly filters: ReadonlyArray<WebhookFilterDraft>;
}

const pad = (value: number) => String(value).padStart(2, "0");

function draftFromRoutine(routine: BoardRoutine): RoutineDraft {
  const next = routine.nextRunAt === null ? null : new Date(routine.nextRunAt);
  const { schedule } = routine;
  return {
    id: routine.id,
    title: routine.title,
    description: routine.description,
    assigneeAgentId: routine.assigneeAgentId,
    assignedToUser: routine.assignedToUser,
    repeat: schedule.type,
    everyDays: schedule.type === "every" ? schedule.days : 7,
    weekdays: schedule.type === "weekdays" ? schedule.weekdays : WORKDAYS,
    nextRun: localDateTimeInput(next ?? tomorrowAtNine()),
    time: next === null ? "09:00" : `${pad(next.getHours())}:${pad(next.getMinutes())}`,
    enabled: routine.enabled,
    webhook: routine.webhook,
    signature: signatureDraft(schedule.type === "webhook" ? schedule.signature : null),
    secret: "",
    filters: webhookFilterDrafts(schedule.type === "webhook" ? schedule.filters : undefined),
  };
}

// New routines start tomorrow at 9:00, a typical time for a recurring check-in.
function tomorrowAtNine(): Date {
  const start = new Date();
  start.setDate(start.getDate() + 1);
  start.setHours(9, 0, 0, 0);
  return start;
}

function draftSchedule(draft: RoutineDraft): {
  readonly schedule: BoardRoutineSchedule;
  readonly nextRunAt?: string;
} {
  switch (draft.repeat) {
    case "webhook": {
      const parsed = parseWebhookFilterDrafts(filledFilterDrafts(draft.filters));
      return {
        schedule: {
          type: "webhook",
          signature: signatureFromDraft(draft.signature),
          filters: "filters" in parsed ? parsed.filters : [],
        },
      };
    }
    case "weekdays":
      return {
        schedule: { type: "weekdays", weekdays: draft.weekdays },
        // The server moves this to the first listed weekday.
        nextRunAt: nextTimeOfDay(draft.time).toISOString(),
      };
    case "every":
      return {
        schedule: { type: "every", days: draft.everyDays },
        nextRunAt: new Date(draft.nextRun).toISOString(),
      };
  }
}

export function RoutinesView(props: {
  readonly environmentId: EnvironmentId;
  readonly snapshot: BoardSnapshot;
  readonly canOperate: boolean;
  readonly runCommand: RunBoardCommand;
  readonly onOpenCard: (taskId: BoardTaskId) => void;
}) {
  const { snapshot } = props;
  const company = snapshot.company;
  const [draft, setDraft] = useState<RoutineDraft | null>(null);
  if (company === null) return null;

  const save = (routine: BoardRoutine, changes: Partial<RoutineDraft>) =>
    props.runCommand({
      type: "routine.upsert",
      routine: {
        id: routine.id,
        companyId: company.id,
        title: routine.title,
        description: routine.description,
        assigneeAgentId: routine.assigneeAgentId,
        assignedToUser: routine.assignedToUser,
        schedule: routine.schedule,
        ...(routine.nextRunAt === null ? {} : { nextRunAt: routine.nextRunAt }),
        enabled: changes.enabled ?? routine.enabled,
      },
    });

  const remove = async (routine: BoardRoutine) => {
    const message = `Delete the "${routine.title}" routine?\nTasks it already created stay on the board.`;
    const confirmed =
      (await requestConfirmDialog(message, { variant: "destructive" })) ?? window.confirm(message);
    if (confirmed) await props.runCommand({ type: "routine.delete", id: routine.id });
  };

  const newDraft = (): RoutineDraft => ({
    id: null,
    title: "",
    description: "",
    assigneeAgentId: company.ceoAgentId,
    assignedToUser: false,
    repeat: "every",
    everyDays: 7,
    weekdays: WORKDAYS,
    nextRun: localDateTimeInput(tomorrowAtNine()),
    time: "09:00",
    enabled: true,
    webhook: null,
    signature: NO_SIGNATURE,
    secret: "",
    filters: [],
  });

  return (
    <ScrollArea className="min-h-0 flex-1">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 pt-1 pb-14">
        <div className={cn(REMIX_CARD, "p-3 shadow-(--remix-card-lift)")}>
          <RemixHeading
            icon={<RepeatIcon />}
            tone="teal"
            title={<RemixTitle>Routines</RemixTitle>}
            description="A routine adds a task on a schedule, such as a weekly review, or when another service calls its webhook. If the last one is still open, it waits for the next turn instead of adding another."
            actions={
              <RemixButton
                variant="go"
                disabled={!props.canOperate}
                onClick={() => setDraft(newDraft())}
              >
                <PlusIcon />
                New routine
              </RemixButton>
            }
          />
        </div>
        <div data-remix-tone="teal" className={cn(REMIX_SHELL, "gap-2.5 p-2.5 pb-3")}>
          <div className="flex pb-1">
            <RemixBubble tone="teal" size="sm">
              Routines: {snapshot.routines.length}
            </RemixBubble>
          </div>
          {snapshot.routines.length === 0 ? (
            <div className={cn(REMIX_CARD, "text-sm text-(--remix-text-muted)")}>
              No routines yet
            </div>
          ) : null}
          {snapshot.routines.map((routine) => {
            const assignee = agentById(snapshot.agents, routine.assigneeAgentId);
            const creator = agentById(snapshot.agents, routine.createdByAgentId);
            // The task it last created dates the last run; a routine keeps no other history.
            const lastTask = snapshot.tasks.find((task) => task.id === routine.lastTaskId) ?? null;
            return (
              <div
                key={routine.id}
                className={cn(
                  REMIX_CARD,
                  "flex-row items-start border-(--tone) shadow-(--tone-lift)",
                )}
              >
                <RemixIconTile tone={routine.enabled ? "teal" : "gray"}>
                  <RepeatIcon />
                </RemixIconTile>
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="text-sm leading-snug font-semibold">{routine.title}</span>
                  <span className="flex flex-wrap items-center gap-x-1 gap-y-0.5 text-xs text-(--remix-text-muted)">
                    {scheduleLabel(routine.schedule)} ·{" "}
                    {routine.assignedToUser ? (
                      <YouName />
                    ) : assignee !== null ? (
                      <AgentName agent={assignee} />
                    ) : (
                      "Ideas, unassigned"
                    )}
                    {routine.nextRunAt !== null ? (
                      <> · next {new Date(routine.nextRunAt).toLocaleString()}</>
                    ) : null}
                    {creator !== null ? (
                      <>
                        {" "}
                        · added by <AgentName agent={creator} />
                      </>
                    ) : null}
                  </span>
                  {routine.description ? (
                    <p className="line-clamp-2 whitespace-pre-wrap text-xs text-(--remix-text-muted)">
                      {routine.description}
                    </p>
                  ) : null}
                  <span className="text-xs text-(--remix-text-muted)">
                    {lastTask !== null ? (
                      <>
                        Last run {formatRelativeTimeLabel(lastTask.createdAt)}:{" "}
                        <Button
                          size="xs"
                          variant="link"
                          onClick={() => props.onOpenCard(lastTask.id)}
                        >
                          {lastTask.title}
                        </Button>{" "}
                        ({boardStatusLabel(lastTask.status)})
                      </>
                    ) : routine.lastTaskId !== null ? (
                      "The task it last created was deleted."
                    ) : (
                      "Hasn't run yet."
                    )}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {routine.webhook !== null ? (
                    <CopyWebhookButton
                      environmentId={props.environmentId}
                      webhook={routine.webhook}
                      title={routine.title}
                    />
                  ) : (
                    <RemixButton
                      size="sm"
                      disabled={!props.canOperate}
                      onClick={() => void props.runCommand({ type: "routine.run", id: routine.id })}
                    >
                      <PlayIcon />
                      Run now
                    </RemixButton>
                  )}
                  <Switch
                    aria-label={`${routine.enabled ? "Pause" : "Resume"} ${routine.title}`}
                    checked={routine.enabled}
                    disabled={!props.canOperate}
                    onCheckedChange={(enabled) => void save(routine, { enabled })}
                  />
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={`Edit ${routine.title}`}
                    disabled={!props.canOperate}
                    onClick={() => setDraft(draftFromRoutine(routine))}
                  >
                    <PencilIcon />
                  </Button>
                  <Button
                    size="icon-sm"
                    variant="ghost-destructive"
                    aria-label={`Delete ${routine.title}`}
                    disabled={!props.canOperate}
                    onClick={() => void remove(routine)}
                  >
                    <Trash2Icon />
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      </div>
      <Dialog
        open={draft !== null}
        onOpenChange={(open) => {
          if (!open) setDraft(null);
        }}
      >
        <DialogPopup className="max-w-xl">
          {draft !== null ? (
            <RoutineForm
              environmentId={props.environmentId}
              draft={draft}
              snapshot={snapshot}
              runCommand={props.runCommand}
              onOpenTask={(taskId) => {
                setDraft(null);
                props.onOpenCard(taskId);
              }}
              onClose={() => setDraft(null)}
              onSave={async (next, options) => {
                const saved = await props.runCommand({
                  type: "routine.upsert",
                  routine: {
                    ...(next.id === null ? {} : { id: next.id }),
                    companyId: company.id,
                    title: next.title.trim(),
                    description: next.description,
                    assigneeAgentId: next.assigneeAgentId,
                    assignedToUser: next.assignedToUser,
                    ...draftSchedule(next),
                    enabled: next.enabled,
                    ...(options?.newWebhookUrl ? { newWebhookUrl: true } : {}),
                    ...(next.repeat === "webhook" &&
                    next.signature.choice !== "none" &&
                    next.secret.trim() !== ""
                      ? { webhookSecret: next.secret.trim() }
                      : {}),
                  },
                });
                const routine = saved?.routine;
                if (routine === undefined) return;
                // A new webhook routine stays open so its URL can be copied right away.
                if (routine.webhook !== null && (next.webhook === null || options?.newWebhookUrl)) {
                  setDraft(draftFromRoutine(routine));
                } else {
                  setDraft(null);
                }
              }}
            />
          ) : null}
        </DialogPopup>
      </Dialog>
    </ScrollArea>
  );
}

const repeatValue = (draft: RoutineDraft) =>
  draft.repeat === "every" ? `every:${draft.everyDays}` : draft.repeat;

function RoutineForm(props: {
  readonly environmentId: EnvironmentId;
  readonly draft: RoutineDraft;
  readonly snapshot: BoardSnapshot;
  readonly runCommand: RunBoardCommand;
  readonly onOpenTask: (taskId: BoardTaskId) => void;
  readonly onClose: () => void;
  readonly onSave: (
    draft: RoutineDraft,
    options?: { readonly newWebhookUrl?: boolean },
  ) => Promise<void>;
}) {
  const [draft, setDraft] = useState(props.draft);
  const [saving, setSaving] = useState(false);
  const repeats = ROUTINE_REPEATS.includes(draft.everyDays)
    ? ROUTINE_REPEATS
    : [...ROUTINE_REPEATS, draft.everyDays];
  const repeatLabels = new Map<string, string>([
    ...repeats.map((days) => [`every:${days}`, repeatLabel(days)] as const),
    ["weekdays", "On chosen weekdays"],
    ["webhook", "When a webhook is called"],
  ]);
  const filters = parseWebhookFilterDrafts(filledFilterDrafts(draft.filters));
  const filterError = "error" in filters ? filters.error : null;
  const signing = draft.signature.choice !== "none";
  const webhookProblem =
    draft.repeat !== "webhook"
      ? null
      : filterError !== null
        ? filterError
        : signing && signatureFromDraft(draft.signature) === null
          ? "Enter the header the service puts its signature in."
          : signing && draft.secret.trim() === "" && props.draft.webhook?.hasSecret !== true
            ? "Add the signing secret from the service's webhook settings."
            : null;
  const validTime =
    draft.repeat === "webhook" ||
    (draft.repeat === "weekdays"
      ? draft.weekdays.length > 0 && /^\d{2}:\d{2}$/.test(draft.time)
      : !Number.isNaN(new Date(draft.nextRun).getTime()));
  const submit = async (options?: { readonly newWebhookUrl?: boolean }) => {
    setSaving(true);
    await props.onSave(draft, options);
    setSaving(false);
  };
  // A saved webhook routine's URL changes only through "New URL", never by editing the draft.
  const savedWebhook = props.draft.webhook !== null && draft.repeat === "webhook";
  return (
    <>
      <DialogHeader>
        <RemixHeading
          icon={<RepeatIcon />}
          tone="teal"
          title={<DialogTitle>{draft.id === null ? "New routine" : "Edit routine"}</DialogTitle>}
          description={
            <DialogDescription>
              Each time it comes due, the routine adds this task to the board and starts its
              assignee.
            </DialogDescription>
          }
        />
      </DialogHeader>
      <DialogPanel>
        <div className="flex flex-col gap-4">
          <div className={REMIX_INSET}>
            <div className="flex flex-col gap-2">
              <Label htmlFor="board-routine-title">Task title</Label>
              <Input
                id="board-routine-title"
                value={draft.title}
                autoFocus
                placeholder="Weekly numbers review"
                onChange={(event) => setDraft({ ...draft, title: event.target.value })}
              />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="board-routine-description">Description</Label>
              <Textarea
                id="board-routine-description"
                value={draft.description}
                rows={4}
                placeholder="What to check and what to report back"
                onChange={(event) => setDraft({ ...draft, description: event.target.value })}
              />
            </div>
          </div>
          <div className={REMIX_INSET}>
            <div className="grid grid-cols-2 gap-3">
              <div className="flex min-w-0 flex-col gap-2">
                <Label>Assignee</Label>
                <AgentSelect
                  agents={props.snapshot.agents}
                  value={draft.assigneeAgentId}
                  noneLabel="Nobody (Ideas)"
                  you={{
                    selected: draft.assignedToUser,
                    onSelect: () => setDraft({ ...draft, assignedToUser: true }),
                  }}
                  onChange={(assigneeAgentId) =>
                    setDraft({ ...draft, assigneeAgentId, assignedToUser: false })
                  }
                />
              </div>
              <div className="flex min-w-0 flex-col gap-2">
                <Label>Runs</Label>
                <Select
                  value={repeatValue(draft)}
                  onValueChange={(value) => {
                    if (value === null) return;
                    if (value === "weekdays" || value === "webhook") {
                      setDraft({ ...draft, repeat: value });
                    } else {
                      setDraft({ ...draft, repeat: "every", everyDays: Number(value.slice(6)) });
                    }
                  }}
                >
                  <SelectTrigger size="sm">
                    <SelectValue>{repeatLabels.get(repeatValue(draft))}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {[...repeatLabels].map(([value, label]) => (
                      <SelectItem key={value} value={value} label={label}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
            </div>
            {draft.repeat === "every" ? (
              <div className="flex flex-col gap-2">
                <Label htmlFor="board-routine-next">Next run</Label>
                <Input
                  id="board-routine-next"
                  size="sm"
                  type="datetime-local"
                  value={draft.nextRun}
                  onChange={(event) => setDraft({ ...draft, nextRun: event.target.value })}
                />
              </div>
            ) : draft.repeat === "weekdays" ? (
              <div className="flex flex-wrap items-end gap-3">
                <div className="flex flex-col gap-2">
                  <Label>Days</Label>
                  <ToggleGroup
                    multiple
                    aria-label="Days"
                    value={draft.weekdays.map(String)}
                    onValueChange={(days) =>
                      setDraft({ ...draft, weekdays: days.map(Number).toSorted((a, b) => a - b) })
                    }
                  >
                    {/* Monday first, the way most people read a week. */}
                    {[1, 2, 3, 4, 5, 6, 0].map((day) => (
                      <Toggle key={day} value={String(day)}>
                        {WEEKDAY_NAMES[day]}
                      </Toggle>
                    ))}
                  </ToggleGroup>
                </div>
                <div className="flex flex-col gap-2">
                  <Label htmlFor="board-routine-time">At</Label>
                  <Input
                    id="board-routine-time"
                    size="sm"
                    type="time"
                    value={draft.time}
                    onChange={(event) => setDraft({ ...draft, time: event.target.value })}
                  />
                </div>
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                <Label>Webhook URL</Label>
                {savedWebhook ? (
                  <WebhookUrlField
                    environmentId={props.environmentId}
                    webhook={props.draft.webhook!}
                    disabled={saving}
                    onNewUrl={async () => {
                      const message =
                        "Give this routine a new URL?\nThe current URL stops working.";
                      const confirmed =
                        (await requestConfirmDialog(message, { variant: "destructive" })) ??
                        window.confirm(message);
                      if (confirmed) await submit({ newWebhookUrl: true });
                    }}
                  />
                ) : (
                  <p className="text-xs text-(--remix-text-muted)">
                    The URL appears after you add the routine.
                  </p>
                )}
                <p className="text-xs text-(--remix-text-muted)">
                  Each request adds this task. Put {"{{body.field}}"}, {"{{headers.name}}"}, or{" "}
                  {"{{query.name}}"} in the title or description to fill in values from the request.
                  A description without them gets the request body.
                </p>
                <WebhookSignatureField
                  value={draft.signature}
                  secret={draft.secret}
                  hasSecret={props.draft.webhook?.hasSecret === true}
                  onChange={(signature) => setDraft({ ...draft, signature })}
                  onSecretChange={(secret) => setDraft({ ...draft, secret })}
                />
                <WebhookFiltersField
                  filters={draft.filters}
                  error={filterError}
                  onChange={(next) => setDraft({ ...draft, filters: next })}
                />
                {savedWebhook && draft.id !== null ? (
                  <RoutineCalls
                    routineId={draft.id}
                    runCommand={props.runCommand}
                    onOpenTask={props.onOpenTask}
                  />
                ) : null}
              </div>
            )}
            <div className="flex items-center justify-between gap-3">
              <Label htmlFor="board-routine-enabled">On</Label>
              <Switch
                id="board-routine-enabled"
                checked={draft.enabled}
                onCheckedChange={(enabled) => setDraft({ ...draft, enabled })}
              />
            </div>
          </div>
        </div>
      </DialogPanel>
      <DialogFooter variant="bare">
        <RemixButton onClick={props.onClose}>Cancel</RemixButton>
        <RemixButton
          variant="go"
          disabled={
            saving || draft.title.trim().length === 0 || !validTime || webhookProblem !== null
          }
          onClick={() => void submit()}
        >
          {draft.id === null ? "Add routine" : "Save"}
        </RemixButton>
      </DialogFooter>
    </>
  );
}

function WebhookUrlField(props: {
  readonly environmentId: EnvironmentId;
  readonly webhook: BoardRoutineWebhook;
  readonly disabled: boolean;
  readonly onNewUrl: () => Promise<void>;
}) {
  const httpBaseUrl = useEnvironmentHttpBaseUrl(props.environmentId);
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: namedClipboardTarget("webhook URL"),
  });
  const { address, copyable, note } = webhookAddress(
    { ...props.webhook, hasSecret: false },
    httpBaseUrl,
  );
  return (
    <>
      <div className="flex items-center gap-2">
        <Input
          readOnly
          size="sm"
          aria-label="Webhook URL"
          value={address}
          onFocus={(event) => event.currentTarget.select()}
        />
        <RemixButton
          size="sm"
          disabled={!copyable}
          onClick={() => copyToClipboard(address, undefined)}
        >
          <CopyIcon />
          {isCopied ? "Copied" : "Copy"}
        </RemixButton>
        <RemixButton size="sm" disabled={props.disabled} onClick={() => void props.onNewUrl()}>
          New URL
        </RemixButton>
      </div>
      {note !== null ? <p className="text-xs text-(--remix-text-muted)">{note}</p> : null}
    </>
  );
}

function CopyWebhookButton(props: {
  readonly environmentId: EnvironmentId;
  readonly webhook: BoardRoutineWebhook;
  readonly title: string;
}) {
  const httpBaseUrl = useEnvironmentHttpBaseUrl(props.environmentId);
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: namedClipboardTarget("webhook URL"),
  });
  const { address, copyable } = webhookAddress({ ...props.webhook, hasSecret: false }, httpBaseUrl);
  return (
    <RemixButton
      size="sm"
      aria-label={`Copy the webhook URL for ${props.title}`}
      disabled={!copyable}
      onClick={() => copyToClipboard(address, undefined)}
    >
      <CopyIcon />
      {isCopied ? "Copied" : "Copy URL"}
    </RemixButton>
  );
}
