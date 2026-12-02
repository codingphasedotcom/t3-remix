import type {
  BoardRoutineCall,
  BoardRoutineCallOutcome,
  BoardRoutineId,
  BoardTaskId,
  ScheduledTaskWebhookSignature,
} from "@t3tools/contracts";
import { MAX_WEBHOOK_FILTERS } from "@t3tools/contracts";
import {
  emptyWebhookFilterDraft,
  removeWebhookFilterDraft,
  WEBHOOK_FILTER_OPS,
  type WebhookFilterDraft,
} from "@t3tools/client-runtime/scheduled-task-webhook";
import { PlusIcon, RefreshCwIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import { formatRelativeTimeLabel } from "../../timestampFormat";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import type { RunBoardCommand } from "./BoardPage";
import { WEBHOOK_SIGNATURE_PRESETS } from "./board.logic";
import { RemixButton, RemixChip, type RemixTone } from "./RemixSurface";

export type SignatureChoice = "none" | "custom" | (typeof WEBHOOK_SIGNATURE_PRESETS)[number]["id"];

export interface SignatureDraft {
  readonly choice: SignatureChoice;
  readonly header: string;
  readonly encoding: "hex" | "base64";
  readonly prefix: string;
}

export const NO_SIGNATURE: SignatureDraft = {
  choice: "none",
  header: "",
  encoding: "hex",
  prefix: "",
};

export function signatureDraft(
  signature: ScheduledTaskWebhookSignature | null | undefined,
): SignatureDraft {
  if (signature === null || signature === undefined) return NO_SIGNATURE;
  const preset = WEBHOOK_SIGNATURE_PRESETS.find(
    (candidate) =>
      candidate.header === signature.header.toLowerCase() &&
      candidate.encoding === signature.encoding &&
      candidate.prefix === signature.prefix,
  );
  return { choice: preset?.id ?? "custom", ...signature };
}

/** The signature check a draft asks for; null for none or an unfinished custom one. */
export function signatureFromDraft(draft: SignatureDraft): ScheduledTaskWebhookSignature | null {
  if (draft.choice === "none") return null;
  if (draft.choice === "custom") {
    const header = draft.header.trim();
    return header === "" ? null : { header, encoding: draft.encoding, prefix: draft.prefix.trim() };
  }
  const preset = WEBHOOK_SIGNATURE_PRESETS.find((candidate) => candidate.id === draft.choice);
  return preset === undefined
    ? null
    : { header: preset.header, encoding: preset.encoding, prefix: preset.prefix };
}

const SIGNATURE_CHOICES: ReadonlyArray<{
  readonly value: SignatureChoice;
  readonly label: string;
}> = [
  { value: "none", label: "Don't check" },
  ...WEBHOOK_SIGNATURE_PRESETS.map((preset) => ({ value: preset.id, label: preset.label })),
  { value: "custom", label: "Another service" },
];

export function WebhookSignatureField(props: {
  readonly value: SignatureDraft;
  readonly secret: string;
  readonly hasSecret: boolean;
  readonly onChange: (value: SignatureDraft) => void;
  readonly onSecretChange: (secret: string) => void;
}) {
  const { value } = props;
  return (
    <div className="flex flex-col gap-2">
      <Label>Check the signature</Label>
      <div className="flex flex-wrap items-center gap-2">
        <Select
          value={value.choice}
          onValueChange={(choice) => {
            const known = SIGNATURE_CHOICES.find((option) => option.value === choice);
            if (known !== undefined) props.onChange({ ...value, choice: known.value });
          }}
        >
          <div className="grid w-44 grid-cols-1">
            <SelectTrigger size="sm" aria-label="Signature check">
              <SelectValue>
                {SIGNATURE_CHOICES.find((option) => option.value === value.choice)?.label}
              </SelectValue>
            </SelectTrigger>
          </div>
          <SelectPopup>
            {SIGNATURE_CHOICES.map((option) => (
              <SelectItem key={option.value} value={option.value} label={option.label}>
                {option.label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
        {value.choice === "none" ? null : (
          <div className="grid min-w-0 flex-1 grid-cols-1">
            <Input
              size="sm"
              type="password"
              autoComplete="off"
              aria-label="Signing secret"
              value={props.secret}
              placeholder={
                props.hasSecret ? "Saved. Type a new one to replace it." : "Signing secret"
              }
              onChange={(event) => props.onSecretChange(event.target.value)}
            />
          </div>
        )}
      </div>
      {value.choice === "custom" ? (
        <div className="grid grid-cols-3 gap-2">
          <Input
            size="sm"
            aria-label="Signature header"
            placeholder="x-signature"
            value={value.header}
            onChange={(event) => props.onChange({ ...value, header: event.target.value })}
          />
          <Select
            value={value.encoding}
            onValueChange={(encoding) => {
              if (encoding === "hex" || encoding === "base64") {
                props.onChange({ ...value, encoding });
              }
            }}
          >
            <SelectTrigger size="sm" aria-label="Signature encoding">
              <SelectValue>{value.encoding}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value="hex" label="hex">
                hex
              </SelectItem>
              <SelectItem value="base64" label="base64">
                base64
              </SelectItem>
            </SelectPopup>
          </Select>
          <Input
            size="sm"
            aria-label="Signature prefix"
            placeholder="Prefix, such as sha256="
            value={value.prefix}
            onChange={(event) => props.onChange({ ...value, prefix: event.target.value })}
          />
        </div>
      ) : null}
      <p className="text-xs text-(--remix-text-muted)">
        {value.choice === "none"
          ? "Anyone with the URL can add tasks. Check the signature when the service signs its requests."
          : "Requests without a matching HMAC-SHA256 signature of the body are rejected."}
      </p>
    </div>
  );
}

/** Rows left blank are ignored rather than reported as mistakes. */
export const filledFilterDrafts = (drafts: ReadonlyArray<WebhookFilterDraft>) =>
  drafts.filter((draft) => draft.path.trim() !== "" || draft.value.trim() !== "");

export function WebhookFiltersField(props: {
  readonly filters: ReadonlyArray<WebhookFilterDraft>;
  readonly error: string | null;
  readonly onChange: (filters: ReadonlyArray<WebhookFilterDraft>) => void;
}) {
  const { filters } = props;
  const update = (index: number, patch: Partial<WebhookFilterDraft>) =>
    props.onChange(filters.map((filter, at) => (at === index ? { ...filter, ...patch } : filter)));
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <Label>Only when</Label>
        <RemixButton
          size="sm"
          disabled={filters.length >= MAX_WEBHOOK_FILTERS}
          onClick={() => props.onChange([...filters, emptyWebhookFilterDraft()])}
        >
          <PlusIcon />
          Add filter
        </RemixButton>
      </div>
      {filters.map((filter, index) => (
        <div key={filter.id} className="flex items-center gap-2">
          <div className="grid min-w-0 flex-1 grid-cols-1">
            <Input
              size="sm"
              aria-label={`Filter ${index + 1} path`}
              placeholder="headers.x-github-event"
              value={filter.path}
              onChange={(event) => update(index, { path: event.target.value })}
            />
          </div>
          <Select
            value={filter.op}
            onValueChange={(op) => {
              const known = WEBHOOK_FILTER_OPS.find((option) => option.op === op);
              if (known !== undefined) update(index, { op: known.op });
            }}
          >
            <div className="grid w-36 shrink-0 grid-cols-1">
              <SelectTrigger size="sm" aria-label={`Filter ${index + 1} test`}>
                <SelectValue>
                  {WEBHOOK_FILTER_OPS.find((option) => option.op === filter.op)?.label}
                </SelectValue>
              </SelectTrigger>
            </div>
            <SelectPopup>
              {WEBHOOK_FILTER_OPS.map((option) => (
                <SelectItem key={option.op} value={option.op} label={option.label}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
          {filter.op === "exists" ? null : (
            <div className="grid min-w-0 flex-1 grid-cols-1">
              <Input
                size="sm"
                aria-label={`Filter ${index + 1} value`}
                placeholder={filter.op === "in" ? "opened, reopened" : "issues"}
                value={filter.value}
                onChange={(event) => update(index, { value: event.target.value })}
              />
            </div>
          )}
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={`Remove filter ${index + 1}`}
            onClick={() => props.onChange(removeWebhookFilterDraft(filters, filter.id))}
          >
            <Trash2Icon />
          </Button>
        </div>
      ))}
      {props.error !== null ? (
        <p className="text-xs text-destructive">{props.error}</p>
      ) : filters.length > 0 ? (
        <p className="text-xs text-(--remix-text-muted)">
          Every filter must match, or the request is logged as filtered and adds nothing.
        </p>
      ) : null}
    </div>
  );
}

const CALL_OUTCOMES: Record<
  BoardRoutineCallOutcome,
  { readonly label: string; readonly tone: RemixTone }
> = {
  created: { label: "Added a task", tone: "green" },
  commented: { label: "Commented", tone: "blue" },
  filtered: { label: "Filtered out", tone: "gray" },
  rejected_signature: { label: "Bad signature", tone: "red" },
  disabled: { label: "Routine off", tone: "gray" },
  rate_limited: { label: "Too many calls", tone: "yellow" },
  too_long: { label: "Too long", tone: "yellow" },
};

/** The routine's latest webhook calls, so a person can see why one did or didn't add work. */
export function RoutineCalls(props: {
  readonly routineId: BoardRoutineId;
  readonly runCommand: RunBoardCommand;
  readonly onOpenTask: (taskId: BoardTaskId) => void;
}) {
  const [calls, setCalls] = useState<ReadonlyArray<BoardRoutineCall> | null>(null);
  const load = async () => {
    const result = await props.runCommand({ type: "routine.calls", id: props.routineId });
    setCalls(result?.routineCalls ?? []);
  };

  if (calls === null) {
    return (
      <div>
        <RemixButton size="sm" onClick={() => void load()}>
          Show recent calls
        </RemixButton>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <Label>Recent calls</Label>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label="Refresh recent calls"
          onClick={() => void load()}
        >
          <RefreshCwIcon />
        </Button>
      </div>
      {calls.length === 0 ? (
        <p className="text-xs text-(--remix-text-muted)">No calls yet.</p>
      ) : (
        <ul className="flex max-h-56 flex-col gap-1.5 overflow-y-auto">
          {calls.map((call) => (
            <li key={call.id} className="flex flex-col gap-1 text-xs">
              <span className="flex flex-wrap items-center gap-2">
                <RemixChip tone={CALL_OUTCOMES[call.outcome].tone} variant="wash">
                  {CALL_OUTCOMES[call.outcome].label}
                </RemixChip>
                <span className="text-(--remix-text-muted)">
                  {formatRelativeTimeLabel(call.receivedAt)}
                </span>
                {call.taskId !== null ? (
                  <Button size="xs" variant="link" onClick={() => props.onOpenTask(call.taskId!)}>
                    Open task
                  </Button>
                ) : null}
              </span>
              {call.detail !== null ? (
                <span className="text-(--remix-text-muted)">{call.detail}</span>
              ) : null}
              {call.bodyPreview.trim() !== "" ? (
                <details>
                  <summary className="cursor-pointer text-(--remix-text-muted)">
                    Request body
                  </summary>
                  <pre className="max-h-32 overflow-auto rounded-md bg-muted p-2 text-2xs whitespace-pre-wrap">
                    {call.bodyPreview}
                  </pre>
                </details>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
