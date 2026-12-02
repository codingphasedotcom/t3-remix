import type { BoardRoutine, BoardRoutineSchedule } from "@t3tools/contracts";
import * as Mac from "effect/crypto/Mac";
import * as DateTime from "effect/DateTime";

import { WEBHOOK_ROUTE_PREFIX } from "../scheduledTasks/ScheduledTaskService.ts";
import { renderWebhookPrompt, type WebhookRequest } from "../scheduledTasks/webhookTemplate.ts";

/** Routine ids start with this, so they can share the `/api/hooks` route with scheduled tasks. */
const ROUTINE_ID_PREFIX = "board-routine:";

const TITLE_LIMIT = 120;
const BODY_FALLBACK_LIMIT = 16 * 1024;
const ROUTINE_HOOK_DESCRIPTION_LIMIT = 64 * 1024;

export interface RoutineHookRequest extends WebhookRequest {
  readonly hookId: string;
  readonly token: string;
  /** The raw bytes, which a signature is checked against. */
  readonly body: Uint8Array;
  readonly relayDeliveryId?: string;
}

export type RoutineHookResult =
  | {
      readonly _tag: "accepted";
      readonly deliveryId: string;
      readonly outcome: "accepted" | "duplicate" | "filtered" | "prompt_too_long";
    }
  | { readonly _tag: "not_found" }
  | { readonly _tag: "rejected_signature" }
  | { readonly _tag: "disabled" }
  | { readonly _tag: "blocked_by_policy" }
  | { readonly _tag: "rate_limited"; readonly outcome: "rate_limited" };

export const isBoardRoutineHookId = (hookId: string) => hookId.startsWith(ROUTINE_ID_PREFIX);

export const routineHookPath = (routineId: string, token: string) =>
  `${WEBHOOK_ROUTE_PREFIX}/${encodeURIComponent(routineId)}/${token}`;

const utf8 = (value: string) => new TextEncoder().encode(value);

/** Tokens all have one length, so comparing the bytes directly leaks nothing useful. */
export const routineHookTokenMatches = (expected: string, given: string) =>
  Mac.timingSafeEqual(utf8(expected), utf8(given));

/** In the server's time zone, so a routine keeps its time of day across daylight saving. */
const local = (iso: string) =>
  DateTime.makeZonedUnsafe(iso, { timeZone: DateTime.zoneMakeLocal() });
const weekdayOf = (time: DateTime.Zoned) => DateTime.toParts(time).weekDay;

/** The next `time` (HH:MM) after `now` in the server's time zone, today or tomorrow. */
export function nextTimeOfDay(time: string, now: string): string {
  const [hour = 9, minute = 0] = time.split(":").map(Number);
  const today = DateTime.setParts(local(now), { hour, minute, second: 0, millisecond: 0 });
  const passed = DateTime.toEpochMillis(today) <= DateTime.toEpochMillis(DateTime.makeUnsafe(now));
  return DateTime.formatIso(passed ? DateTime.add(today, { days: 1 }) : today);
}

/** The first run at or after `requested` that the schedule allows; null for a webhook. */
export function firstRoutineRunAt(
  schedule: BoardRoutineSchedule,
  requested: string,
): string | null {
  if (schedule.type === "webhook") return null;
  let next = local(requested);
  if (schedule.type === "weekdays") {
    const weekdays = new Set(schedule.weekdays);
    for (let day = 0; day < 7 && !weekdays.has(weekdayOf(next)); day += 1) {
      next = DateTime.add(next, { days: 1 });
    }
  }
  return DateTime.formatIso(next);
}

/**
 * The run after `due` that is later than `now`, at `due`'s time of day. Runs missed while the
 * server was down collapse into this one.
 */
export function nextRoutineRunAt(
  schedule: BoardRoutineSchedule,
  due: string,
  now: string,
): string | null {
  if (schedule.type === "webhook") return null;
  const step = schedule.type === "every" ? schedule.days : 1;
  const weekdays = schedule.type === "weekdays" ? new Set(schedule.weekdays) : null;
  const allowed = (time: DateTime.Zoned) => weekdays === null || weekdays.has(weekdayOf(time));
  const end = DateTime.toEpochMillis(DateTime.makeUnsafe(now));
  let next = DateTime.add(local(due), { days: step });
  while (DateTime.toEpochMillis(next) <= end || !allowed(next)) {
    next = DateTime.add(next, { days: step });
  }
  return DateTime.formatIso(next);
}

/**
 * The task a webhook call adds, and `update`, what a later call adds to it while it is open.
 * Request values are framed as untrusted data. A description without placeholders gets the
 * request body, so a plain routine still sees what arrived. Null when the text would be too
 * long to give an agent.
 */
export function renderRoutineHook(
  routine: Pick<BoardRoutine, "title" | "description">,
  request: WebhookRequest,
  frameId: string,
): {
  readonly title: string;
  readonly description: string;
  readonly update: string;
} | null {
  const title =
    renderWebhookPrompt(routine.title, request, frameId, true)
      .prompt.replace(/\s+/g, " ")
      .trim()
      .slice(0, TITLE_LIMIT) || routine.title;
  const body = request.bodyText.trim();
  const bodyPart =
    body === ""
      ? ""
      : body.length > BODY_FALLBACK_LIMIT
        ? `The request body was too large to include (${body.length} characters).`
        : "The request body:\n{{body}}";
  const filled = routine.description.includes("{{");
  const render = (template: string) =>
    renderWebhookPrompt(template.trim(), request, frameId).prompt;
  const description = render(
    filled ? routine.description : `${routine.description}\n\n${bodyPart}`,
  );
  const update = filled ? description : render(bodyPart || "The request had no body.");
  return description.length > ROUTINE_HOOK_DESCRIPTION_LIMIT
    ? null
    : { title, description, update };
}
