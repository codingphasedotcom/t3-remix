import {
  BoardAgentId,
  BoardCompanyId,
  BoardDepartmentId,
  BoardError,
  BoardRoutineId,
  BoardSkillId,
  MAX_AGENT_MEMORY_CHARS,
  MAX_COMPANY_MEMORY_CHARS,
  boardShipBlocker,
  boardTaskWaitingOn,
  CommandId,
  MessageId,
  ThreadId,
  type BoardAgent,
  type BoardAgentUpsertInput,
  type BoardCommand,
  type BoardCommandResult,
  type BoardComment,
  type BoardCommentAddInput,
  type BoardCompany,
  type BoardCompanyCloneInput,
  type BoardCompanyCreateInput,
  type BoardCompanyFile,
  type BoardCompanyImportInput,
  type BoardCompanyUpdateInput,
  type BoardCompanyWorkspace,
  type BoardDashboard,
  type BoardTimeline,
  type BoardTimelineGit,
  type BoardDepartment,
  type BoardHire,
  type BoardHireDecisionInput,
  type BoardHireId,
  type BoardInboxItem,
  type BoardRunKind,
  type BoardSettings,
  type BoardSettingsUpdateInput,
  type BoardShipMethod,
  type BoardSkill,
  type BoardSkillRequest,
  type BoardSkillRequestId,
  type BoardSkillUpsertInput,
  type BoardSnapshot,
  type BoardSubscribeInput,
  type BoardTask,
  type BoardTaskCreateInput,
  type BoardTaskDetail,
  type BoardTaskId,
  type BoardTaskStatus,
  type BoardTaskUpdateInput,
  type BoardRoutine,
  type BoardRoutineCallOutcome,
  type BoardRoutineUpsertInput,
  type BoardUsage,
  type BoardWorkLink,
  type BoardWorkLinkId,
  type BoardWorkLinkKind,
  type BoardWorkLinkStatus,
  type ChatAttachment,
  managedPolicyDeniedMessage,
  type OrchestrationV2Run,
  type ProjectId,
  type ThreadPullRequestLink,
} from "@t3tools/contracts";
import { sanitizeBranchFragment } from "@t3tools/shared/git";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Mac from "effect/crypto/Mac";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import { createdPullRequestKey } from "../git/linkCreatedPullRequest.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import {
  ScheduledTaskWebhookOrigin,
  WEBHOOK_ROUTE_PREFIX,
} from "../scheduledTasks/ScheduledTaskService.ts";
import {
  describeFailedWebhookFilter,
  findFailedWebhookFilter,
} from "../scheduledTasks/webhookFilter.ts";
import { verifyWebhookSignature } from "../scheduledTasks/webhookVerification.ts";
import { forkParked } from "../serverActivation.ts";
import { sourceControlDefinitions } from "../sourceControl/sourceControlDefinitions.ts";
import * as BoardAttachments from "./BoardAttachments.ts";
import * as BoardStore from "./BoardStore.ts";
import {
  companyFile,
  companyFileProblem,
  installedSkills,
  type InstalledSkill,
} from "./boardCompanyFile.ts";
import { buildDashboard } from "./boardDashboard.ts";
import { companyInbox, inboxCandidates, type InboxTaskFacts } from "./boardInbox.ts";
import { DEFAULT_DEPARTMENT_NAMES, assignableBy, createsReportingCycle } from "./boardOrg.ts";
import {
  firstRoutineRunAt,
  nextRoutineRunAt,
  renderRoutineHook,
  routineHookTokenMatches,
  type RoutineHookRequest,
  type RoutineHookResult,
} from "./boardRoutineHook.ts";
import { makeMergeTaskBranch } from "./boardShip.ts";
import {
  makeReadGitTimeline,
  TIMELINE_DAYS,
  timelineEvents,
  timelineSpans,
} from "./boardTimeline.ts";
import {
  boardStatusLabel,
  buildMergePrompt,
  buildReReviewPrompt,
  buildReplyPrompt,
  buildReviewPrompt,
  buildReworkPrompt,
  buildUserCommentMessage,
  buildWorkPrompt,
  MAX_PROMPT_COMMENTS,
  type BlockedSubtask,
  type BoardInstruction,
  type BoardPromptContext,
  type BoardWorkspace,
  type CommentFile,
  type MergeWork,
} from "./boardPrompts.ts";

/** Who is changing the board. An agent is identified by the thread its MCP credential belongs to. */
export type BoardActor =
  | { readonly kind: "user" }
  | { readonly kind: "agent"; readonly threadId: ThreadId };

export interface BoardAssignment {
  readonly companyId: BoardCompanyId;
  readonly taskId: BoardTaskId;
  readonly agentId: BoardAgentId;
  readonly kind: BoardRunKind;
}

export interface BoardHireRequestInput {
  readonly companyId: BoardCompanyId;
  readonly name: string;
  readonly title: string;
  readonly departmentId: BoardDepartmentId | null;
  readonly reportsToAgentId: BoardAgentId | null;
  /** A pending request for their manager, so a manager and their team can be proposed together. */
  readonly reportsToHireId: BoardHireId | null;
  readonly skillIds: ReadonlyArray<BoardSkillId>;
  readonly instructions: string;
  readonly reason: string;
}

export interface BoardSkillRequestInput {
  readonly companyId: BoardCompanyId;
  /** Who gets the skill; defaults to the agent asking. */
  readonly agentId: BoardAgentId | null;
  /** A library skill's id or name, or an installed skill's name. */
  readonly skill: string;
  readonly reason: string;
}

/** What an agent can ask for: installed skills not yet in the library, and requests in flight. */
export interface BoardSkillCatalog {
  readonly installed: ReadonlyArray<InstalledSkill>;
  readonly pending: ReadonlyArray<BoardSkillRequest>;
}

export type BoardMemoryScope = "self" | "company";

export interface BoardCardMatch {
  readonly task: BoardTask;
  /** The last summary or review comment an agent left, which is usually the useful part. */
  readonly summary: string | null;
}

export class BoardService extends Context.Service<
  BoardService,
  {
    readonly snapshot: (
      companyId: BoardCompanyId | null,
    ) => Effect.Effect<BoardSnapshot, BoardError>;
    /** The board as it changes, with the dashboard and the inbox when the input asks for them. */
    readonly subscribe: (input: BoardSubscribeInput) => Stream.Stream<BoardSnapshot, BoardError>;
    readonly taskDetail: (taskId: BoardTaskId) => Effect.Effect<BoardTaskDetail, BoardError>;
    readonly subscribeTaskDetail: (
      taskId: BoardTaskId,
    ) => Stream.Stream<BoardTaskDetail, BoardError>;
    /** Run history, model mix, and token spend for one company. */
    readonly dashboard: (input: {
      readonly companyId: BoardCompanyId;
      readonly utcOffsetMinutes: number;
    }) => Effect.Effect<BoardDashboard, BoardError>;
    /** Companies whose agents work in `projectId`, for agents outside any company's card. */
    readonly companiesForProject: (
      projectId: ProjectId,
    ) => Effect.Effect<ReadonlyArray<BoardCompanyId>, BoardError>;
    readonly createTask: (
      input: BoardTaskCreateInput,
      actor: BoardActor,
    ) => Effect.Effect<BoardTask, BoardError>;
    readonly updateTask: (
      input: BoardTaskUpdateInput,
      actor: BoardActor,
    ) => Effect.Effect<BoardTask, BoardError>;
    readonly addComment: (
      input: BoardCommentAddInput,
      actor: BoardActor,
    ) => Effect.Effect<BoardComment, BoardError>;
    /** Records something a task produced, such as a pull request, or updates its status. */
    readonly linkWork: (
      input: {
        readonly taskId: BoardTaskId;
        readonly kind: BoardWorkLinkKind;
        readonly title: string;
        readonly url: string;
        readonly status: BoardWorkLinkStatus | null;
      },
      actor: BoardActor,
    ) => Effect.Effect<BoardWorkLink, BoardError>;
    /** An agent asks the board to add a teammate; a person approves it in the app. */
    readonly requestHire: (
      input: BoardHireRequestInput,
      actor: BoardActor,
    ) => Effect.Effect<BoardHire, BoardError>;
    /** An agent asks for a skill for itself or someone it manages; a person approves it. */
    readonly requestSkill: (
      input: BoardSkillRequestInput,
      actor: BoardActor,
    ) => Effect.Effect<BoardSkillRequest, BoardError>;
    readonly skillCatalog: (
      companyId: BoardCompanyId,
    ) => Effect.Effect<BoardSkillCatalog, BoardError>;
    /** Appends a dated note to the calling agent's memory or, for managers, the company's. */
    readonly remember: (
      input: { readonly scope: BoardMemoryScope; readonly note: string },
      actor: BoardActor,
    ) => Effect.Effect<{ readonly memory: string; readonly remaining: number }, BoardError>;
    /** Replaces a memory with a condensed version written by the agent. */
    readonly rewriteMemory: (
      input: { readonly scope: BoardMemoryScope; readonly content: string },
      actor: BoardActor,
    ) => Effect.Effect<{ readonly memory: string; readonly remaining: number }, BoardError>;
    readonly searchCards: (
      companyId: BoardCompanyId,
      query: string,
    ) => Effect.Effect<ReadonlyArray<BoardCardMatch>, BoardError>;
    /** A library skill by id or name; an installed one comes with its SKILL.md as instructions. */
    readonly readSkill: (
      companyId: BoardCompanyId,
      skill: string,
    ) => Effect.Effect<BoardSkill, BoardError>;
    /** Applies one client mutation; the RPC transport sends every board write through here. */
    readonly runCommand: (
      command: BoardCommand,
      actor: BoardActor,
    ) => Effect.Effect<BoardCommandResult, BoardError>;
    /** The card and role a board-launched thread is working on, if any. */
    readonly assignmentForThread: (
      threadId: ThreadId,
    ) => Effect.Effect<BoardAssignment | null, BoardError>;
    /** Adds or edits a routine. Agents may only manage scheduled routines in their reporting line. */
    readonly saveRoutine: (
      input: BoardRoutineUpsertInput,
      actor: BoardActor,
    ) => Effect.Effect<BoardRoutine, BoardError>;
    /** A request to a webhook routine's URL: adds its task, or comments on the one still open. */
    readonly triggerRoutineWebhook: (
      request: RoutineHookRequest,
    ) => Effect.Effect<RoutineHookResult, BoardError>;
  }
>()("t3/board/BoardService") {}

/** A readable branch per card; the thread id keeps a retried card off its earlier branch. */
function cardBranchName(task: BoardTask, threadId: ThreadId): string {
  const slug = sanitizeBranchFragment(task.title)
    .replaceAll("/", "-")
    .slice(0, 40)
    .replace(/[-_]+$/, "");
  const token = threadId
    .toLowerCase()
    .replace(/[^0-9a-f]/g, "")
    .slice(-8);
  return `board/${slug}-${token}`;
}

/**
 * Drivers that take pictures as images. Others only learn a picture's path, which the prompt
 * already gives: some ACP agents refuse image input, and the whole run would fail.
 */
const IMAGE_DRIVERS: ReadonlySet<string> = new Set(["claudeAgent", "codex"]);

function fileName(path: string): string {
  return path.split(/[\\/]/).findLast((part) => part.length > 0) ?? path;
}

/** "2026-10-20:" or "2026-10-20 (Grace):" at the start of a memory note. */
const LEADING_NOTE_DATE = /^\d{4}-\d{2}-\d{2}(?:\s*\([^)]*\))?\s*[:\u2013\u2014-]\s*/;

/** The tail of an installed skill's path; what is left names its folder. */
const INSTALLED_SKILL_FILE = /[\\/]SKILL\.md$/;

/** Review decisions older than this no longer shape an employee's model advice. */
const REVIEW_WINDOW_DAYS = 30;

function boardError(message: string, cause?: unknown): BoardError {
  return new BoardError({ message, ...(cause === undefined ? {} : { cause }) });
}

const make = Effect.gen(function* () {
  const store = yield* BoardStore.BoardStore;
  const fileSystem = yield* FileSystem.FileSystem;
  const files = yield* BoardAttachments.BoardAttachments;
  const providers = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  const threadLaunch = yield* ThreadLaunchService.ThreadLaunchService;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const projectFolders = yield* ManagedProjectFolders.ManagedProjectFolders;
  const projects = yield* ProjectService.ProjectService;
  const git = yield* GitWorkflowService.GitWorkflowService;
  const readWebhookOrigin = yield* ScheduledTaskWebhookOrigin;
  const mac = yield* Mac.Mac;
  const webhookPolicyOrganization = ManagedPolicy.deniedBy(
    yield* ManagedPolicy.ManagedPolicy,
    "webhookTasks",
  );
  const mergeTaskBranch = yield* makeMergeTaskBranch;
  const readGitTimeline = yield* makeReadGitTimeline;

  // `null` means the company list changed, which every subscriber shows.
  const changes = yield* PubSub.unbounded<BoardCompanyId | null>();
  const notify = (companyId: BoardCompanyId | null) =>
    PubSub.publish(changes, companyId).pipe(Effect.asVoid);
  // Dispatch decisions read and then write runs; serializing them keeps two passes from
  // starting the same card or overshooting the concurrency limit.
  const dispatchLock = yield* Semaphore.make(1);

  const requireCompany = Effect.fn("BoardService.requireCompany")(function* (id: BoardCompanyId) {
    const company = yield* store.getCompany(id);
    if (company === null) return yield* boardError(`Company ${id} was not found.`);
    return company;
  });

  const requireTask = Effect.fn("BoardService.requireTask")(function* (id: BoardTaskId) {
    const stored = yield* store.getTask(id);
    if (stored === null) return yield* boardError(`Board task ${id} was not found.`);
    return stored;
  });

  const systemComment = (taskId: BoardTaskId, body: string) =>
    store.insertComment({ taskId, authorKind: "system", authorAgentId: null, body });

  const quoted = (tasks: ReadonlyArray<BoardTask>) =>
    tasks.map((task) => `"${task.title}"`).join(", ");

  /** A task may wait only on other tasks in its company, and never in a circle. */
  const assertWaitsOn = Effect.fn("BoardService.assertWaitsOn")(function* (
    companyId: BoardCompanyId,
    taskId: BoardTaskId | null,
    parentTaskId: BoardTaskId | null,
    waitsOn: ReadonlyArray<BoardTaskId>,
  ) {
    if (waitsOn.length === 0) return;
    const tasks = (yield* store.listTasks(companyId)).map((stored) => stored.task);
    const ancestors = new Set<BoardTaskId>();
    for (let id = parentTaskId; id !== null && !ancestors.has(id);) {
      ancestors.add(id);
      id = tasks.find((task) => task.id === id)?.parentTaskId ?? null;
    }
    for (const id of waitsOn) {
      if (id === taskId) return yield* boardError("A task cannot wait on itself.");
      if (!tasks.some((task) => task.id === id)) {
        return yield* boardError(
          `Task ${id} is not on this company's board. board_list_tasks lists them.`,
        );
      }
      // A parent finishes after its subtasks, so a subtask waiting on it would wait forever.
      if (ancestors.has(id)) {
        return yield* boardError("A subtask cannot wait on a task above it.");
      }
    }
    if (taskId === null) return;
    const seen = new Set<BoardTaskId>();
    const queue = [...waitsOn];
    while (queue.length > 0) {
      const id = queue.pop()!;
      if (id === taskId) {
        return yield* boardError(
          "That task already waits on this one, so neither would ever start.",
        );
      }
      if (seen.has(id)) continue;
      seen.add(id);
      queue.push(...(tasks.find((task) => task.id === id)?.waitsOnTaskIds ?? []));
    }
  });

  /** Tells each task that waited on a task now done where it stands. */
  const releaseDependents = Effect.fn("BoardService.releaseDependents")(function* (
    done: BoardTask,
  ) {
    const tasks = (yield* store.listTasks(done.companyId)).map((stored) => stored.task);
    for (const dependent of tasks) {
      if (dependent.status === "done" || !dependent.waitsOnTaskIds.includes(done.id)) continue;
      const still = boardTaskWaitingOn(dependent, tasks);
      yield* systemComment(
        dependent.id,
        still.length === 0
          ? `"${done.title}" is done, so this task no longer waits.`
          : `"${done.title}" is done; still waiting on ${quoted(still)}.`,
      );
    }
  });

  const commentFiles = (attachments: ReadonlyArray<ChatAttachment>): ReadonlyArray<CommentFile> =>
    attachments.map((attachment) => ({ attachment, path: files.pathOf(attachment) }));

  /** The files to attach to a message for this agent; the rest it opens from their paths. */
  const attachableFor = Effect.fn("BoardService.attachableFor")(function* (
    agentId: BoardAgentId,
    attachments: ReadonlyArray<ChatAttachment>,
  ) {
    if (!attachments.some((attachment) => attachment.type === "image")) return attachments;
    const agent = yield* store.getAgent(agentId);
    const instance =
      agent === null ? undefined : yield* providers.getInstance(agent.modelSelection.instanceId);
    return instance !== undefined && IMAGE_DRIVERS.has(instance.driverKind)
      ? attachments
      : attachments.filter((attachment) => attachment.type !== "image");
  });

  /** The company agent behind an agent actor, or null for people and ordinary threads. */
  const actingAgent = Effect.fn("BoardService.actingAgent")(function* (
    actor: BoardActor,
    companyId: BoardCompanyId,
  ) {
    if (actor.kind === "user") return null;
    const running = yield* store.runForThread(actor.threadId);
    if (running === null || running.companyId !== companyId) return null;
    return yield* store.getAgent(running.run.agentId);
  });

  const actorLabel = (agent: BoardAgent | null, actor: BoardActor) =>
    actor.kind === "user" ? "The board" : (agent?.name ?? "An agent");

  const assertAgentsInCompany = Effect.fn("BoardService.assertAgentsInCompany")(function* (
    agents: ReadonlyArray<BoardAgent>,
    ids: ReadonlyArray<BoardAgentId | null | undefined>,
  ) {
    for (const id of ids) {
      if (id === null || id === undefined) continue;
      if (!agents.some((agent) => agent.id === id)) {
        return yield* boardError(
          `Agent ${id} is not in this company. board_list_agents lists the org chart.`,
        );
      }
    }
  });

  /** Agents may only hand work to themselves and the people beneath them. */
  const assertMayAssign = Effect.fn("BoardService.assertMayAssign")(function* (
    company: BoardCompany,
    agents: ReadonlyArray<BoardAgent>,
    actingAs: BoardAgent | null,
    ids: ReadonlyArray<BoardAgentId | null | undefined>,
  ) {
    if (actingAs === null) return;
    const allowed = assignableBy(company, agents, actingAs);
    for (const id of ids) {
      if (id === null || id === undefined || id === actingAs.id) continue;
      if (!allowed.some((agent) => agent.id === id)) {
        const names = allowed
          .filter((agent) => agent.id !== actingAs.id)
          .map((agent) => `${agent.name} (${agent.id})`);
        return yield* boardError(
          names.length > 0
            ? `You can only assign work within your reporting line: ${names.join(", ")}. Use board_request_hire if you need someone else.`
            : "You have no reports, so you can only assign work to yourself. Use board_request_hire to ask for a teammate.",
        );
      }
    }
  });

  /** This month's tokens; only read when a limit is set, since nothing else needs it live. */
  const monthlyUsage = Effect.fn("BoardService.monthlyUsage")(function* (
    companyId: BoardCompanyId,
    settings: BoardSettings,
    agents: ReadonlyArray<BoardAgent>,
  ) {
    if (
      settings.monthlyTokenLimit === null &&
      agents.every((agent) => agent.monthlyTokenLimit === null)
    ) {
      return null;
    }
    const monthStart = `${(yield* store.now).slice(0, 7)}-01T00:00:00.000Z`;
    const byAgent = yield* store.tokenUsageSince(companyId, monthStart);
    return {
      monthStart,
      companyTokens: byAgent.reduce((sum, row) => sum + row.tokens, 0),
      agents: byAgent,
    } satisfies BoardUsage;
  });

  /** Why an agent may not start this month, or null when it may. */
  const limitReached = (
    usage: BoardUsage | null,
    settings: BoardSettings,
    agent: BoardAgent,
  ): string | null => {
    if (usage === null) return null;
    if (settings.monthlyTokenLimit !== null && usage.companyTokens >= settings.monthlyTokenLimit) {
      return "The company reached its monthly token limit.";
    }
    const spent = usage.agents.find((row) => row.agentId === agent.id)?.tokens ?? 0;
    return agent.monthlyTokenLimit !== null && spent >= agent.monthlyTokenLimit
      ? `${agent.name} reached their monthly token limit.`
      : null;
  };

  const snapshot: BoardService["Service"]["snapshot"] = Effect.fn("BoardService.snapshot")(
    function* (companyId) {
      const companies = yield* store.listCompanySummaries();
      const company = companyId === null ? null : yield* store.getCompany(companyId);
      if (company === null) {
        return {
          companies,
          company: null,
          settings: null,
          agents: [],
          skills: [],
          hires: [],
          tasks: [],
          threads: [],
          routines: [],
          usage: null,
        } satisfies BoardSnapshot;
      }
      const settings = yield* store.getSettings(company.id);
      const agents = yield* store.listAgents(company.id);
      return {
        companies,
        company,
        settings,
        agents,
        skills: yield* store.listSkills(company.id),
        hires: yield* store.listHires(company.id),
        tasks: (yield* store.listTasks(company.id)).map((stored) => stored.task),
        threads: yield* store.listAgentThreads(company.id),
        routines: yield* listRoutines(company.id),
        usage: yield* monthlyUsage(company.id, settings, agents),
      } satisfies BoardSnapshot;
    },
  );

  const dashboard: BoardService["Service"]["dashboard"] = Effect.fn("BoardService.dashboard")(
    function* (input) {
      const company = yield* requireCompany(input.companyId);
      const now = yield* store.now;
      const since = DateTime.formatIso(
        DateTime.subtract(DateTime.makeUnsafe(now), { days: REVIEW_WINDOW_DAYS }),
      );
      return buildDashboard({
        companyId: company.id,
        agents: yield* store.listAgents(company.id),
        tasks: yield* store.listTasks(company.id),
        runs: yield* store.listRunFacts(company.id),
        tokenDays: yield* store.listThreadTokenDays(company.id, input.utcOffsetMinutes),
        reviews: yield* store.listReviewOutcomes(company.id, since),
        now,
        utcOffsetMinutes: input.utcOffsetMinutes,
      });
    },
  );

  /** What waits on the person in every company, oldest first. */
  const inbox = Effect.fn("BoardService.inbox")(function* () {
    const items: Array<BoardInboxItem> = [];
    for (const companyId of yield* store.listCompanyIds()) {
      const company = yield* store.getCompany(companyId);
      if (company === null) continue;
      const candidates = inboxCandidates(yield* store.listTasks(companyId));
      const facts = new Map<BoardTaskId, InboxTaskFacts>();
      for (const { stored, kind } of candidates) {
        const comments = yield* store.listComments(stored.task.id);
        facts.set(stored.task.id, {
          lastReviewStartedAt:
            kind === "review" ? yield* store.lastRunStartedAt(stored.task.id, "review") : null,
          lastAgentComment:
            comments.findLast((comment) => comment.authorKind === "agent")?.body ?? null,
        });
      }
      const agents = yield* store.listAgents(companyId);
      items.push(
        ...companyInbox({
          company,
          candidates,
          facts,
          agentNames: new Map(agents.map((agent) => [agent.id, agent.name])),
          hires: yield* store.listHires(companyId),
          skillRequests: yield* store.listPendingSkillRequests(companyId),
        }),
      );
    }
    return items.toSorted((left, right) => left.since.localeCompare(right.since));
  });

  /** Each task's span, recent task events, or one project's git history matched to its tasks. */
  const timeline = Effect.fn("BoardService.timeline")(function* (
    company: BoardCompany,
    request: NonNullable<BoardSubscribeInput["timeline"]>,
  ) {
    const since = DateTime.formatIso(
      DateTime.subtract(DateTime.makeUnsafe(yield* store.now), { days: TIMELINE_DAYS }),
    );
    const stored = yield* store.listTasks(company.id);
    const tasks = stored.map((entry) => entry.task);
    if (request.view === "tasks") {
      const runs = (yield* store.listRunFacts(company.id)).map((fact) => fact.run);
      return {
        view: "tasks",
        since,
        spans: timelineSpans({ tasks: stored, runs }),
        events: [],
        git: null,
      } satisfies BoardTimeline;
    }
    const links = yield* store.listCompanyWorkLinks(company.id);
    if (request.view === "updates") {
      const updates = yield* store.listCompanyUpdates(company.id, since);
      return {
        view: "updates",
        since,
        spans: [],
        events: timelineEvents({ tasks, updates, links, since }),
        git: null,
      } satisfies BoardTimeline;
    }
    const projectIds = new Set([company.projectId, ...tasks.map((task) => task.projectId)]);
    const projectId =
      request.projectId !== undefined && projectIds.has(request.projectId)
        ? request.projectId
        : company.projectId;
    const inProject = new Set(
      tasks.filter((task) => task.projectId === projectId).map((task) => task.id),
    );
    const unreadable = (problem: string): BoardTimelineGit => ({
      projectId,
      branch: null,
      commits: [],
      unmerged: [],
      pullRequests: links
        .filter((link) => link.kind === "pull_request" && inProject.has(link.taskId))
        .toReversed(),
      problem,
    });
    const project = yield* projects
      .getById(projectId)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    const git = Option.isNone(project)
      ? unreadable("The project no longer exists.")
      : yield* readGitTimeline({
          projectId,
          workspaceRoot: project.value.workspaceRoot,
          // Another project can be a checkout of the same repository, so every task's branch counts.
          branches: stored.flatMap((entry) =>
            entry.branch === null
              ? []
              : [{ taskId: entry.task.id, branch: entry.branch, createdAt: entry.task.createdAt }],
          ),
          links,
          inProject,
        }).pipe(
          Effect.catchTags({
            GitCommandError: () =>
              Effect.succeed(unreadable("Git could not read the project's history.")),
          }),
        );
    return { view: "git", since, spans: [], events: [], git } satisfies BoardTimeline;
  });

  const openWorktrees = Effect.fn("BoardService.openWorktrees")(function* (
    companyId: BoardCompanyId,
  ) {
    const found = yield* Effect.forEach(
      Map.groupBy(yield* store.listTaskWorktrees(companyId), (row) => row.worktreePath),
      ([worktreePath, owners]) =>
        fileSystem.exists(worktreePath).pipe(
          Effect.orElseSucceed(() => true),
          Effect.map((exists) =>
            exists ? [{ worktreePath, taskIds: owners.map((owner) => owner.taskId) }] : [],
          ),
        ),
      { concurrency: 16 },
    );
    return found.flat();
  });

  // A running agent's tokens land on the dashboard with the board change that ends its run.
  const view = Effect.fn("BoardService.view")(function* (input: BoardSubscribeInput) {
    const board = yield* snapshot(input.companyId);
    return {
      ...board,
      ...(input.dashboard === undefined || board.company === null
        ? {}
        : {
            dashboard: yield* dashboard({
              companyId: board.company.id,
              utcOffsetMinutes: input.dashboard.utcOffsetMinutes,
            }),
          }),
      ...(input.inbox === true ? { inbox: yield* inbox() } : {}),
      ...(input.timeline === undefined || board.company === null
        ? {}
        : { timeline: yield* timeline(board.company, input.timeline) }),
      ...(input.worktrees === true && board.company !== null
        ? { worktrees: yield* openWorktrees(board.company.id) }
        : {}),
    } satisfies BoardSnapshot;
  });

  const subscribe: BoardService["Service"]["subscribe"] = (input) =>
    Stream.unwrap(
      Effect.gen(function* () {
        // Subscribe before the first snapshot so a change in between is not lost.
        const subscription = yield* PubSub.subscribe(changes);
        const boardChanges = Stream.fromSubscription(subscription).pipe(
          Stream.filter(
            (changed) => input.inbox === true || changed === null || changed === input.companyId,
          ),
        );
        const snapshots = Stream.concat(
          Stream.fromEffect(view(input)),
          // Storage cleanup removes worktrees without a board change, so an open count re-checks.
          (input.worktrees === true
            ? Stream.merge(boardChanges, Stream.tick("1 minute"))
            : boardChanges
          ).pipe(Stream.mapEffect(() => view(input))),
        );
        // The inbox follows every company, and most changes leave it as it was.
        return input.inbox === true || input.worktrees === true
          ? snapshots.pipe(
              Stream.changesWith((left, right) => JSON.stringify(left) === JSON.stringify(right)),
            )
          : snapshots;
      }),
    );

  const taskDetail: BoardService["Service"]["taskDetail"] = Effect.fn("BoardService.taskDetail")(
    function* (taskId) {
      const stored = yield* requireTask(taskId);
      return {
        task: stored.task,
        comments: yield* store.listComments(taskId),
        runs: yield* store.listRuns(taskId),
        links: yield* store.listWorkLinks(taskId),
      } satisfies BoardTaskDetail;
    },
  );

  const subscribeTaskDetail: BoardService["Service"]["subscribeTaskDetail"] = (taskId) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(changes);
        const first = yield* taskDetail(taskId);
        const companyId = first.task.companyId;
        return Stream.concat(
          Stream.succeed(first),
          Stream.fromSubscription(subscription).pipe(
            Stream.filter((changed) => changed === null || changed === companyId),
            Stream.mapEffect(() => taskDetail(taskId)),
          ),
        );
      }),
    );

  const companiesForProject: BoardService["Service"]["companiesForProject"] = Effect.fn(
    "BoardService.companiesForProject",
  )(function* (projectId) {
    const companies = yield* store.listCompanySummaries();
    return companies.filter((company) => company.projectId === projectId).map((c) => c.id);
  });

  const assignmentForThread: BoardService["Service"]["assignmentForThread"] = Effect.fn(
    "BoardService.assignmentForThread",
  )(function* (threadId) {
    const running = yield* store.runForThread(threadId);
    if (running === null) return null;
    return {
      companyId: running.companyId,
      taskId: running.run.taskId,
      agentId: running.run.agentId,
      kind: running.run.kind,
    } satisfies BoardAssignment;
  });

  /** The project a company calls home, creating its folder when it asks for a new one. */
  const resolveWorkspace = Effect.fn("BoardService.resolveWorkspace")(function* (
    workspace: BoardCompanyWorkspace,
  ) {
    if (workspace.type === "existing") return workspace.projectId;
    const created = yield* projectFolders
      .createNamedProject({ name: workspace.folderName })
      .pipe(
        Effect.mapError((cause) =>
          boardError("Could not create the company's project folder.", cause),
        ),
      );
    return created.projectId;
  });

  const createCompany = Effect.fn("BoardService.createCompany")(function* (
    input: BoardCompanyCreateInput,
  ) {
    const projectId = yield* resolveWorkspace(input.workspace);
    const at = yield* store.now;
    const companyId = BoardCompanyId.make(yield* store.newId("board-company"));
    const ceoId = BoardAgentId.make(yield* store.newId("board-agent"));
    const departments = yield* Effect.forEach(DEFAULT_DEPARTMENT_NAMES, (name) =>
      store
        .newId("board-department")
        .pipe(Effect.map((id): BoardDepartment => ({ id: BoardDepartmentId.make(id), name }))),
    );
    const company: BoardCompany = {
      id: companyId,
      name: input.name,
      mission: input.mission,
      departments,
      memory: "",
      projectId,
      ceoAgentId: ceoId,
      createdAt: at,
      updatedAt: at,
    };
    yield* store.insertCompany(company);
    yield* store.upsertAgent({
      id: ceoId,
      companyId,
      name: input.ceo.name,
      title: "CEO",
      avatar: input.ceo.avatar ?? "",
      departmentId: departments[0]!.id,
      reportsToAgentId: null,
      skillIds: [],
      instructions: input.ceo.instructions,
      memory: "",
      modelSelection: input.ceo.modelSelection,
      runtimeMode: input.ceo.runtimeMode,
      paused: false,
      monthlyTokenLimit: null,
      createdAt: at,
      updatedAt: at,
    });
    yield* notify(null);
    return company;
  });

  const updateCompany = Effect.fn("BoardService.updateCompany")(function* (
    input: BoardCompanyUpdateInput,
  ) {
    const current = yield* requireCompany(input.id);
    if (input.memory !== undefined && input.memory.length > MAX_COMPANY_MEMORY_CHARS) {
      return yield* boardError(
        `Company memory is limited to ${MAX_COMPANY_MEMORY_CHARS} characters.`,
      );
    }
    const next: BoardCompany = {
      ...current,
      ...(input.name === undefined ? {} : { name: input.name }),
      ...(input.mission === undefined ? {} : { mission: input.mission }),
      ...(input.memory === undefined ? {} : { memory: input.memory }),
      ...(input.departments === undefined
        ? {}
        : { departments: yield* nextDepartments(current, input.departments) }),
      // Last, so a rejected change above never leaves a new project folder behind.
      ...(input.workspace === undefined
        ? {}
        : { projectId: yield* resolveWorkspace(input.workspace) }),
      updatedAt: yield* store.now,
    };
    yield* store.updateCompany(next);
    yield* notify(null);
    return next;
  });

  const cloneCompany = Effect.fn("BoardService.cloneCompany")(function* (
    input: BoardCompanyCloneInput,
  ) {
    const source = yield* requireCompany(input.sourceCompanyId);
    const agents = yield* store.listAgents(source.id);
    const skills = yield* store.listSkills(source.id);
    const settings = yield* store.getSettings(source.id);
    const projectId = yield* resolveWorkspace(input.workspace);
    const at = yield* store.now;
    const memory = (value: string) => (input.includeMemory === true ? value : "");
    // Fresh ids for everything, mapped from the originals so the copy points only at itself.
    const freshIds = <Id extends string>(ids: ReadonlyArray<Id>, prefix: string) =>
      Effect.forEach(ids, (id) =>
        store.newId(prefix).pipe(Effect.map((fresh) => [id, fresh] as const)),
      ).pipe(Effect.map((pairs) => new Map<string, string>(pairs)));
    const departmentIds = yield* freshIds(
      source.departments.map((department) => department.id),
      "board-department",
    );
    const skillIds = yield* freshIds(
      skills.map((skill) => skill.id),
      "board-skill",
    );
    const agentIds = yield* freshIds(
      agents.map((agent) => agent.id),
      "board-agent",
    );
    const departments = source.departments.map((department): BoardDepartment => ({
      id: BoardDepartmentId.make(departmentIds.get(department.id)!),
      name: department.name,
    }));
    const company: BoardCompany = {
      id: BoardCompanyId.make(yield* store.newId("board-company")),
      name: input.name,
      mission: input.mission ?? source.mission,
      departments,
      memory: memory(source.memory),
      projectId,
      ceoAgentId:
        source.ceoAgentId === null
          ? null
          : BoardAgentId.make(agentIds.get(source.ceoAgentId) ?? source.ceoAgentId),
      createdAt: at,
      updatedAt: at,
    };
    yield* store.insertCompany(company);
    yield* Effect.forEach(
      skills,
      (skill) =>
        store.upsertSkill({
          ...skill,
          id: BoardSkillId.make(skillIds.get(skill.id)!),
          companyId: company.id,
          createdAt: at,
          updatedAt: at,
        }),
      { discard: true },
    );
    yield* Effect.forEach(
      agents,
      (agent) => {
        const department = departmentIds.get(agent.departmentId);
        const manager =
          agent.reportsToAgentId === null ? undefined : agentIds.get(agent.reportsToAgentId);
        return store.upsertAgent({
          ...agent,
          id: BoardAgentId.make(agentIds.get(agent.id)!),
          companyId: company.id,
          departmentId:
            department === undefined ? departments[0]!.id : BoardDepartmentId.make(department),
          reportsToAgentId: manager === undefined ? null : BoardAgentId.make(manager),
          skillIds: agent.skillIds.flatMap((id) => {
            const fresh = skillIds.get(id);
            return fresh === undefined ? [] : [BoardSkillId.make(fresh)];
          }),
          memory: memory(agent.memory),
          createdAt: at,
          updatedAt: at,
        });
      },
      { discard: true },
    );
    yield* store.upsertSettings({ ...settings, companyId: company.id });
    yield* notify(null);
    return company;
  });

  const nextDepartments = Effect.fn("BoardService.nextDepartments")(function* (
    company: BoardCompany,
    requested: NonNullable<BoardCompanyUpdateInput["departments"]>,
  ) {
    if (requested.length === 0)
      return yield* boardError("A company needs at least one department.");
    const names = new Set<string>();
    for (const department of requested) {
      const key = department.name.toLowerCase();
      if (names.has(key))
        return yield* boardError(`There are two "${department.name}" departments.`);
      names.add(key);
      if (department.id !== undefined && !company.departments.some((d) => d.id === department.id)) {
        return yield* boardError(`Department ${department.id} is not in this company.`);
      }
    }
    const agents = yield* store.listAgents(company.id);
    for (const removed of company.departments) {
      if (requested.some((department) => department.id === removed.id)) continue;
      const members = agents.filter((agent) => agent.departmentId === removed.id);
      if (members.length > 0) {
        return yield* boardError(
          `Move ${members.map((agent) => agent.name).join(", ")} out of ${removed.name} before removing it.`,
        );
      }
    }
    return yield* Effect.forEach(requested, (department) =>
      department.id === undefined
        ? store.newId("board-department").pipe(
            Effect.map((id): BoardDepartment => ({
              id: BoardDepartmentId.make(id),
              name: department.name,
            })),
          )
        : Effect.succeed<BoardDepartment>({ id: department.id, name: department.name }),
    );
  });

  const deleteCompany = Effect.fn("BoardService.deleteCompany")(function* (id: BoardCompanyId) {
    yield* requireCompany(id);
    if ((yield* store.countRunningRuns(id)) > 0) {
      return yield* boardError("Agents are still working in this company. Stop them first.");
    }
    const kept = yield* Effect.forEach(yield* store.listTasks(id), ({ task }) =>
      store.listComments(task.id),
    );
    yield* store.deleteCompany(id);
    yield* files.remove(kept.flat().flatMap((comment) => comment.attachments));
    yield* notify(null);
  });

  const upsertSkill = Effect.fn("BoardService.upsertSkill")(function* (
    input: BoardSkillUpsertInput,
  ) {
    yield* requireCompany(input.companyId);
    const existing = input.id === undefined ? null : yield* store.getSkill(input.id);
    if (existing !== null && existing.companyId !== input.companyId) {
      return yield* boardError("That skill belongs to another company.");
    }
    const installedPath =
      input.installedPath === undefined ? (existing?.installedPath ?? null) : input.installedPath;
    if (installedPath !== null && !INSTALLED_SKILL_FILE.test(installedPath)) {
      return yield* boardError("An installed skill is added by the path of its SKILL.md file.");
    }
    const at = yield* store.now;
    const skill: BoardSkill = {
      id: existing?.id ?? BoardSkillId.make(yield* store.newId("board-skill")),
      companyId: input.companyId,
      name: input.name,
      description: input.description,
      instructions: installedPath === null ? input.instructions : "",
      installedPath,
      createdAt: existing?.createdAt ?? at,
      updatedAt: at,
    };
    yield* store.upsertSkill(skill);
    yield* notify(input.companyId);
    return skill;
  });

  const readSkill = Effect.fn("BoardService.readSkill")(function* (
    companyId: BoardCompanyId,
    wanted: string,
  ) {
    const skills = yield* store.listSkills(companyId);
    const name = wanted.toLowerCase();
    const skill = skills.find(
      (candidate) => candidate.id === wanted || candidate.name.toLowerCase() === name,
    );
    if (skill === undefined) {
      return yield* boardError(
        `No skill named "${wanted}". Skills: ${skills.map((candidate) => candidate.name).join(", ") || "none"}.`,
      );
    }
    const path = skill.installedPath;
    if (path === null) return skill;
    // Read on every call, so agents follow the skill as it is installed now.
    const contents = yield* fileSystem
      .readFileString(path)
      .pipe(
        Effect.mapError((cause) =>
          boardError(
            `The installed skill "${skill.name}" is no longer at ${path}. Ask a person to install it again or remove it from the skill library.`,
            cause,
          ),
        ),
      );
    const folder = path.replace(INSTALLED_SKILL_FILE, "");
    return {
      ...skill,
      instructions: `This skill's files are in ${folder}. Paths it mentions are relative to that folder.\n\n${contents}`,
    };
  });

  const deleteSkill = Effect.fn("BoardService.deleteSkill")(function* (id: BoardSkillId) {
    const skill = yield* store.getSkill(id);
    if (skill === null) return;
    yield* store.deleteSkill(skill);
    yield* notify(skill.companyId);
  });

  const upsertAgent = Effect.fn("BoardService.upsertAgent")(function* (
    input: BoardAgentUpsertInput,
  ) {
    const company = yield* requireCompany(input.companyId);
    const agents = yield* store.listAgents(company.id);
    const skills = yield* store.listSkills(company.id);
    const existing = input.id === undefined ? null : yield* store.getAgent(input.id);
    if (existing !== null && existing.companyId !== company.id) {
      return yield* boardError("That agent works for another company.");
    }
    const id = existing?.id ?? BoardAgentId.make(yield* store.newId("board-agent"));
    const isCeo = company.ceoAgentId === id;
    // Everyone but the CEO has a manager; the CEO answers to the board.
    const reportsToAgentId = isCeo ? null : (input.reportsToAgentId ?? company.ceoAgentId);
    if (reportsToAgentId !== null) {
      yield* assertAgentsInCompany(agents, [reportsToAgentId]);
      if (createsReportingCycle(agents, id, reportsToAgentId)) {
        return yield* boardError("An agent cannot report to itself or to someone beneath it.");
      }
    }
    const unknownSkill = input.skillIds.find((skillId) => !skills.some((s) => s.id === skillId));
    if (unknownSkill !== undefined) {
      return yield* boardError(`Skill ${unknownSkill} is not in this company's skill library.`);
    }
    // A new person joins their manager's department unless told otherwise.
    const departmentId =
      input.departmentId ??
      existing?.departmentId ??
      agents.find((agent) => agent.id === reportsToAgentId)?.departmentId ??
      company.departments[0]?.id;
    if (
      departmentId === undefined ||
      !company.departments.some((department) => department.id === departmentId)
    ) {
      return yield* boardError("Choose one of the company's departments.");
    }
    if ((input.memory ?? "").length > MAX_AGENT_MEMORY_CHARS) {
      return yield* boardError(`Agent memory is limited to ${MAX_AGENT_MEMORY_CHARS} characters.`);
    }
    const at = yield* store.now;
    const agent: BoardAgent = {
      id,
      companyId: company.id,
      name: input.name,
      title: isCeo ? "CEO" : input.title,
      avatar: input.avatar ?? existing?.avatar ?? "",
      departmentId,
      reportsToAgentId,
      skillIds: [...new Set(input.skillIds)],
      instructions: input.instructions,
      memory: input.memory ?? existing?.memory ?? "",
      modelSelection: input.modelSelection,
      runtimeMode: input.runtimeMode,
      paused: input.paused ?? existing?.paused ?? false,
      monthlyTokenLimit:
        input.monthlyTokenLimit === undefined
          ? (existing?.monthlyTokenLimit ?? null)
          : input.monthlyTokenLimit,
      createdAt: existing?.createdAt ?? at,
      updatedAt: at,
    };
    yield* store.upsertAgent(agent);
    yield* notify(company.id);
    return agent;
  });

  const deleteAgent = Effect.fn("BoardService.deleteAgent")(function* (id: BoardAgentId) {
    const agent = yield* store.getAgent(id);
    if (agent === null) return;
    const company = yield* requireCompany(agent.companyId);
    if (company.ceoAgentId === id) {
      return yield* boardError("A company always has a CEO. Edit the CEO instead of removing it.");
    }
    yield* store.deleteAgent(agent);
    yield* notify(agent.companyId);
  });

  const decideHire = Effect.fn("BoardService.decideHire")(function* (
    input: BoardHireDecisionInput,
  ) {
    const hire = yield* store.getHire(input.id);
    if (hire === null || hire.status !== "pending") {
      return yield* boardError("That hire request was already decided.");
    }
    if (!input.approve) {
      // Their proposed reports move up to whoever this request reported to.
      yield* store.decideHire(hire.id, "rejected", {
        agentId: hire.reportsToAgentId,
        hireId: hire.reportsToHireId,
      });
      yield* notify(hire.companyId);
      return null;
    }
    const manager =
      hire.reportsToHireId === null ? null : yield* store.getHire(hire.reportsToHireId);
    if (manager?.status === "pending") {
      return yield* boardError(`Hire ${manager.name} first: ${hire.name} reports to them.`);
    }
    const company = yield* requireCompany(hire.companyId);
    const agents = yield* store.listAgents(company.id);
    // The new hire inherits a model and permissions from whoever asked, then the CEO.
    const template =
      agents.find((agent) => agent.id === hire.requestedByAgentId) ??
      agents.find((agent) => agent.id === company.ceoAgentId);
    const modelSelection = input.modelSelection ?? template?.modelSelection;
    if (modelSelection === undefined) {
      return yield* boardError("Choose a model for the new agent.");
    }
    const skills = yield* store.listSkills(company.id);
    // A department removed since the request falls back to the manager's.
    const departmentId = company.departments.find(
      (department) => department.id === hire.departmentId,
    )?.id;
    const agent = yield* upsertAgent({
      companyId: company.id,
      name: hire.name,
      title: hire.title,
      ...(departmentId === undefined ? {} : { departmentId }),
      reportsToAgentId: agents.some((candidate) => candidate.id === hire.reportsToAgentId)
        ? hire.reportsToAgentId
        : company.ceoAgentId,
      skillIds: hire.skillIds.filter((id) => skills.some((skill) => skill.id === id)),
      instructions: hire.instructions,
      modelSelection,
      runtimeMode: input.runtimeMode ?? template?.runtimeMode ?? "full-access",
    });
    yield* store.decideHire(hire.id, "approved", { agentId: agent.id, hireId: null });
    yield* notify(company.id);
    return agent;
  });

  const requestHire: BoardService["Service"]["requestHire"] = Effect.fn("BoardService.requestHire")(
    function* (input, actor) {
      const company = yield* requireCompany(input.companyId);
      const agents = yield* store.listAgents(company.id);
      const actingAs = yield* actingAgent(actor, company.id);
      if (input.reportsToHireId !== null) {
        if (input.reportsToAgentId !== null) {
          return yield* boardError("Set reportsToAgentId or reportsToHireId, not both.");
        }
        const manager = yield* store.getHire(input.reportsToHireId);
        if (manager?.companyId !== company.id || manager.status !== "pending") {
          return yield* boardError(
            "reportsToHireId must be a pending hire request in this company; board_list_agents lists them.",
          );
        }
      }
      const reportsToAgentId =
        input.reportsToHireId !== null
          ? null
          : (input.reportsToAgentId ?? actingAs?.id ?? company.ceoAgentId);
      yield* assertAgentsInCompany(agents, [reportsToAgentId]);
      yield* assertMayAssign(company, agents, actingAs, [reportsToAgentId]);
      if (
        input.departmentId !== null &&
        !company.departments.some((department) => department.id === input.departmentId)
      ) {
        return yield* boardError(
          `Choose a department from board_list_agents: ${company.departments.map((department) => department.name).join(", ")}.`,
        );
      }
      const skills = yield* store.listSkills(company.id);
      const hire = yield* store.insertHire({
        companyId: company.id,
        requestedByAgentId: actingAs?.id ?? null,
        name: input.name,
        title: input.title,
        departmentId: input.departmentId,
        reportsToAgentId,
        reportsToHireId: input.reportsToHireId,
        skillIds: input.skillIds.filter((id) => skills.some((skill) => skill.id === id)),
        instructions: input.instructions,
        reason: input.reason,
      });
      yield* notify(company.id);
      return hire;
    },
  );

  /** Skills installed for the coding agents, as seen from a project's folder. */
  const installedSkillsIn = Effect.fn("BoardService.installedSkillsIn")(function* (
    projectId: ProjectId,
  ) {
    const project = yield* projects
      .getById(projectId)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    return installedSkills(
      yield* providerRegistry.getProviders,
      Option.isSome(project) ? project.value.workspaceRoot : null,
    );
  });

  const skillCatalog: BoardService["Service"]["skillCatalog"] = Effect.fn(
    "BoardService.skillCatalog",
  )(function* (companyId) {
    const company = yield* requireCompany(companyId);
    const library = yield* store.listSkills(company.id);
    const installed = (yield* installedSkillsIn(company.projectId)).filter(
      (skill) =>
        !library.some(
          (known) =>
            known.installedPath === skill.path ||
            known.name.toLowerCase() === skill.name.toLowerCase(),
        ),
    );
    return { installed, pending: yield* store.listPendingSkillRequests(company.id) };
  });

  const requestSkill: BoardService["Service"]["requestSkill"] = Effect.fn(
    "BoardService.requestSkill",
  )(function* (input, actor) {
    const company = yield* requireCompany(input.companyId);
    const agents = yield* store.listAgents(company.id);
    const actingAs = yield* actingAgent(actor, company.id);
    const agentId = input.agentId ?? actingAs?.id ?? null;
    if (agentId === null) return yield* boardError("Pass agentId: who should get the skill.");
    yield* assertAgentsInCompany(agents, [agentId]);
    yield* assertMayAssign(company, agents, actingAs, [agentId]);
    const agent = agents.find((candidate) => candidate.id === agentId)!;
    const wanted = input.skill.trim().toLowerCase();
    const library = yield* store.listSkills(company.id);
    const installed = (yield* installedSkillsIn(company.projectId)).find(
      (skill) => skill.name.toLowerCase() === wanted,
    );
    const known = library.find(
      (skill) =>
        skill.id === input.skill ||
        skill.name.toLowerCase() === wanted ||
        (installed !== undefined && skill.installedPath === installed.path),
    );
    if (known === undefined && installed === undefined) {
      return yield* boardError(
        `No skill named "${input.skill}" in the library or installed on this computer. board_list_agents lists both.`,
      );
    }
    if (known !== undefined && agent.skillIds.includes(known.id)) {
      return yield* boardError(`${agent.name} already has the ${known.name} skill.`);
    }
    const name = known?.name ?? installed!.name;
    const pending = (yield* store.listPendingSkillRequests(company.id)).find(
      (request) =>
        request.agentId === agent.id && request.name.toLowerCase() === name.toLowerCase(),
    );
    if (pending !== undefined) return pending;
    const request = yield* store.insertSkillRequest({
      companyId: company.id,
      requestedByAgentId: actingAs?.id ?? null,
      agentId: agent.id,
      skillId: known?.id ?? null,
      name,
      description: known?.description ?? installed?.description ?? "",
      installedPath: known === undefined ? (installed?.path ?? null) : null,
      reason: input.reason,
    });
    yield* notify(company.id);
    return request;
  });

  const decideSkill = Effect.fn("BoardService.decideSkill")(function* (
    id: BoardSkillRequestId,
    approve: boolean,
  ) {
    const request = yield* store.getSkillRequest(id);
    if (request === null || request.status !== "pending") {
      return yield* boardError("That skill request was already decided.");
    }
    const refuse = (message: string) =>
      store
        .decideSkillRequest(request.id, "rejected")
        .pipe(
          Effect.andThen(notify(request.companyId)),
          Effect.andThen(Effect.fail(boardError(message))),
        );
    if (!approve) {
      yield* store.decideSkillRequest(request.id, "rejected");
      yield* notify(request.companyId);
      return null;
    }
    const agent = yield* store.getAgent(request.agentId);
    if (agent === null) return yield* refuse("That employee is no longer on the team.");
    const library = yield* store.listSkills(request.companyId);
    const known = library.find((skill) =>
      request.skillId !== null
        ? skill.id === request.skillId
        : skill.installedPath === request.installedPath ||
          skill.name.toLowerCase() === request.name.toLowerCase(),
    );
    if (known === undefined && request.installedPath === null) {
      return yield* refuse(`The ${request.name} skill was removed from the library.`);
    }
    const skill =
      known ??
      (yield* upsertSkill({
        companyId: request.companyId,
        name: request.name,
        description: request.description,
        instructions: "",
        installedPath: request.installedPath,
      }));
    if (!agent.skillIds.includes(skill.id)) {
      yield* store.upsertAgent({
        ...agent,
        skillIds: [...agent.skillIds, skill.id],
        updatedAt: yield* store.now,
      });
    }
    yield* store.decideSkillRequest(request.id, "approved");
    yield* notify(request.companyId);
    return agent;
  });

  const exportCompany = Effect.fn("BoardService.exportCompany")(function* (
    id: BoardCompanyId,
    includeMemory: boolean,
  ) {
    const company = yield* requireCompany(id);
    const skills = yield* store.listSkills(company.id);
    // An installed skill travels as its SKILL.md, for computers that don't have it installed.
    const skillInstructions = new Map<string, string>();
    for (const skill of skills) {
      if (skill.installedPath === null) continue;
      skillInstructions.set(
        skill.id,
        yield* fileSystem.readFileString(skill.installedPath).pipe(Effect.orElseSucceed(() => "")),
      );
    }
    return companyFile({
      company,
      agents: yield* store.listAgents(company.id),
      skills,
      skillInstructions,
      routines: yield* store.listRoutines(company.id),
      settings: yield* store.getSettings(company.id),
      includeMemory,
    });
  });

  const importCompany = Effect.fn("BoardService.importCompany")(function* (
    input: BoardCompanyImportInput,
  ) {
    const file: BoardCompanyFile = input.file;
    const problem = companyFileProblem(file);
    if (problem !== null) return yield* boardError(problem);
    const unavailable: Array<string> = [];
    for (const agent of file.agents) {
      if ((yield* providers.getInstance(agent.modelSelection.instanceId)) === undefined) {
        unavailable.push(agent.name);
      }
    }
    if (unavailable.length > 0 && input.fallbackModelSelection === undefined) {
      return yield* boardError(
        `Pick a model for ${unavailable.join(", ")}: theirs isn't set up here.`,
      );
    }
    const projectId = yield* resolveWorkspace(input.workspace);
    const installed = yield* installedSkillsIn(projectId);
    const at = yield* store.now;
    const fresh = <Id extends string>(prefix: string, make: (id: string) => Id) =>
      store.newId(prefix).pipe(Effect.map(make));
    const departmentIds = new Map<string, BoardDepartmentId>();
    for (const department of file.departments) {
      departmentIds.set(department.id, yield* fresh("board-department", BoardDepartmentId.make));
    }
    const agentIds = new Map<string, BoardAgentId>();
    for (const agent of file.agents) {
      agentIds.set(agent.id, yield* fresh("board-agent", BoardAgentId.make));
    }
    const departments = file.departments.map((department): BoardDepartment => ({
      id: departmentIds.get(department.id)!,
      name: department.name,
    }));
    const ceo = file.agents.find((agent) => agent.ceo)!;
    const company: BoardCompany = {
      id: BoardCompanyId.make(yield* store.newId("board-company")),
      name: input.name,
      mission: input.mission,
      departments,
      memory: file.memory,
      projectId,
      ceoAgentId: agentIds.get(ceo.id)!,
      createdAt: at,
      updatedAt: at,
    };
    yield* store.insertCompany(company);
    const skillIds = new Map<string, BoardSkillId>();
    const missingSkills: Array<string> = [];
    for (const skill of file.skills) {
      const match = skill.installed
        ? installed.find((candidate) => candidate.name.toLowerCase() === skill.name.toLowerCase())
        : undefined;
      if (skill.installed && match === undefined) missingSkills.push(skill.name);
      const id = yield* fresh("board-skill", BoardSkillId.make);
      skillIds.set(skill.id, id);
      yield* store.upsertSkill({
        id,
        companyId: company.id,
        name: skill.name,
        description: skill.description,
        instructions: match === undefined ? skill.instructions : "",
        installedPath: match?.path ?? null,
        createdAt: at,
        updatedAt: at,
      });
    }
    for (const agent of file.agents) {
      const missingModel = unavailable.includes(agent.name);
      yield* store.upsertAgent({
        id: agentIds.get(agent.id)!,
        companyId: company.id,
        name: agent.name,
        title: agent.ceo ? "CEO" : agent.title,
        avatar: agent.avatar,
        departmentId: departmentIds.get(agent.departmentId) ?? departments[0]!.id,
        reportsToAgentId: agent.ceo
          ? null
          : agent.reportsToAgentId === null
            ? company.ceoAgentId
            : (agentIds.get(agent.reportsToAgentId) ?? company.ceoAgentId),
        skillIds: agent.skillIds.flatMap((id) => {
          const mapped = skillIds.get(id);
          return mapped === undefined ? [] : [mapped];
        }),
        instructions: agent.instructions,
        memory: agent.memory,
        modelSelection:
          missingModel && input.fallbackModelSelection !== undefined
            ? input.fallbackModelSelection
            : agent.modelSelection,
        runtimeMode: agent.runtimeMode,
        paused: false,
        monthlyTokenLimit: agent.monthlyTokenLimit,
        createdAt: at,
        updatedAt: at,
      });
    }
    for (const routine of file.routines) {
      const schedule = routine.schedule ?? { type: "every", days: routine.everyDays ?? 7 };
      const id = yield* fresh("board-routine", BoardRoutineId.make);
      yield* store.upsertRoutine({
        id,
        companyId: company.id,
        title: routine.title,
        description: routine.description,
        assigneeAgentId:
          routine.assigneeAgentId === null ? null : (agentIds.get(routine.assigneeAgentId) ?? null),
        assignedToUser: routine.assignedToUser,
        schedule,
        // The first one waits a full turn, so importing never starts work right away.
        nextRunAt: nextRoutineRunAt(schedule, at, at),
        webhook: null,
        enabled: routine.enabled,
        lastTaskId: null,
        createdByAgentId: null,
        createdAt: at,
        updatedAt: at,
      });
      if (schedule.type === "webhook") {
        yield* store.setRoutineWebhookToken(id, yield* store.newSecret(24));
      }
    }
    yield* store.upsertSettings({ ...file.settings, companyId: company.id });
    yield* notify(null);
    return { company, missingSkills };
  });

  const createTask: BoardService["Service"]["createTask"] = Effect.fn("BoardService.createTask")(
    function* (input, actor) {
      const company = yield* requireCompany(input.companyId);
      const agents = yield* store.listAgents(company.id);
      const actingAs = yield* actingAgent(actor, company.id);
      yield* assertAgentsInCompany(agents, [input.assigneeAgentId, input.reviewerAgentId]);
      yield* assertMayAssign(company, agents, actingAs, [input.assigneeAgentId]);
      if (input.parentTaskId !== undefined && input.parentTaskId !== null) {
        const parent = yield* requireTask(input.parentTaskId);
        if (parent.task.companyId !== company.id) {
          return yield* boardError("A subtask must belong to its parent task's company.");
        }
      }
      const waitsOn = [...new Set(input.waitsOnTaskIds ?? [])];
      yield* assertWaitsOn(company.id, null, input.parentTaskId ?? null, waitsOn);
      const assignedToUser = input.assignedToUser ?? false;
      const assigneeAgentId = assignedToUser ? null : (input.assigneeAgentId ?? null);
      // A manager reviews the work it hands down unless it names another reviewer.
      const reviewerAgentId =
        input.reviewerAgentId !== undefined
          ? input.reviewerAgentId
          : actingAs !== null && assigneeAgentId !== actingAs.id
            ? actingAs.id
            : null;
      const id = yield* store.insertTask({
        companyId: company.id,
        projectId: company.projectId,
        title: input.title,
        description: input.description ?? "",
        status: input.status ?? (assigneeAgentId !== null || assignedToUser ? "todo" : "backlog"),
        assigneeAgentId,
        assignedToUser,
        reviewerAgentId,
        parentTaskId: input.parentTaskId ?? null,
        createdByAgentId: actingAs?.id ?? null,
        waitsOnTaskIds: waitsOn,
      });
      if (actor.kind === "agent") {
        yield* systemComment(id, `Created by ${actorLabel(actingAs, actor)}.`);
      }
      if (waitsOn.length > 0) {
        const tasks = (yield* store.listTasks(company.id)).map((stored) => stored.task);
        const waiting = boardTaskWaitingOn((yield* requireTask(id)).task, tasks);
        if (waiting.length > 0) {
          yield* systemComment(id, `Waits on ${quoted(waiting)} before it starts.`);
        }
      }
      // Files are referenced where they are, never copied: agents run on the same machine.
      for (const file of new Set(input.files ?? [])) {
        yield* store.upsertWorkLink({
          taskId: id,
          kind: "file",
          title: fileName(file),
          url: file,
          status: null,
          agentId: actingAs?.id ?? null,
        });
      }
      // Read before notifying: the change can start an agent that moves the card at once.
      const created = (yield* requireTask(id)).task;
      yield* notify(company.id);
      return created;
    },
  );

  /** The company agent making a memory change; people edit memory in the app instead. */
  const memoryWriter = Effect.fn("BoardService.memoryWriter")(function* (
    scope: BoardMemoryScope,
    actor: BoardActor,
  ) {
    if (actor.kind !== "agent") return yield* boardError("Only agents write memory this way.");
    const running = yield* store.runForThread(actor.threadId);
    if (running === null) {
      return yield* boardError("Only company agents working a task have a memory.");
    }
    const agent = yield* store.getAgent(running.run.agentId);
    const company = yield* store.getCompany(running.companyId);
    if (agent === null || company === null) return yield* boardError("Your company was removed.");
    if (scope === "company") {
      const agents = yield* store.listAgents(company.id);
      const manages =
        company.ceoAgentId === agent.id ||
        agents.some((candidate) => candidate.reportsToAgentId === agent.id);
      if (!manages) {
        return yield* boardError(
          "Only the CEO and managers write company memory. Keep it in your own memory, or comment on your task so your manager can record it.",
        );
      }
    }
    return { agent, company };
  });

  const saveMemory = Effect.fn("BoardService.saveMemory")(function* (
    scope: BoardMemoryScope,
    agent: BoardAgent,
    company: BoardCompany,
    memory: string,
  ) {
    const limit = scope === "company" ? MAX_COMPANY_MEMORY_CHARS : MAX_AGENT_MEMORY_CHARS;
    if (memory.length > limit) {
      return yield* boardError(
        `That would make the ${scope === "company" ? "company" : "your"} memory ${memory.length} characters; the limit is ${limit}. Condense it with board_rewrite_memory first, keeping only lessons that still matter.`,
      );
    }
    const at = yield* store.now;
    if (scope === "company") {
      yield* store.updateCompany({ ...company, memory, updatedAt: at });
    } else {
      yield* store.upsertAgent({ ...agent, memory, updatedAt: at });
    }
    yield* notify(company.id);
    return { memory, remaining: limit - memory.length };
  });

  const remember: BoardService["Service"]["remember"] = Effect.fn("BoardService.remember")(
    function* (input, actor) {
      const { agent, company } = yield* memoryWriter(input.scope, actor);
      const current = input.scope === "company" ? company.memory : agent.memory;
      const day = (yield* store.now).slice(0, 10);
      // The line already carries the day and author, so a date the agent wrote is dropped.
      const note = input.note.trim().replaceAll("\n", " ").replace(LEADING_NOTE_DATE, "");
      const author = input.scope === "company" ? ` (${agent.name})` : "";
      const next = `${current.trimEnd()}${current.trim().length > 0 ? "\n" : ""}- ${day}${author}: ${note}`;
      return yield* saveMemory(input.scope, agent, company, next);
    },
  );

  const rewriteMemory: BoardService["Service"]["rewriteMemory"] = Effect.fn(
    "BoardService.rewriteMemory",
  )(function* (input, actor) {
    const { agent, company } = yield* memoryWriter(input.scope, actor);
    return yield* saveMemory(input.scope, agent, company, input.content.trim());
  });

  const searchCards: BoardService["Service"]["searchCards"] = Effect.fn("BoardService.searchCards")(
    function* (companyId, query) {
      yield* requireCompany(companyId);
      const matches = yield* store.searchTasks(companyId, query.trim(), 20);
      return yield* Effect.forEach(matches, (stored) =>
        store.listComments(stored.task.id).pipe(
          Effect.map((comments) => ({
            task: stored.task,
            summary: comments.findLast((comment) => comment.authorKind === "agent")?.body ?? null,
          })),
        ),
      );
    },
  );

  // Moves a parent waiting in "blocked" back to "todo" once its last subtask is done, so the
  // agent that split the work resumes in its own thread.
  const resumeParentIfSubtasksDone = Effect.fn("BoardService.resumeParentIfSubtasksDone")(
    function* (parentTaskId: BoardTaskId) {
      const parent = yield* store.getTask(parentTaskId);
      if (parent === null || parent.task.status !== "blocked") return;
      if ((yield* store.countOpenSubtasks(parentTaskId)) > 0) return;
      yield* store.updateTask(parentTaskId, { status: "todo" });
      yield* systemComment(parentTaskId, "Every subtask is done; moved back to To do.");
    },
  );

  const updateTask: BoardService["Service"]["updateTask"] = Effect.fn("BoardService.updateTask")(
    function* (input, actor) {
      const current = yield* requireTask(input.id);
      const before = current.task;
      const company = yield* requireCompany(before.companyId);
      const agents = yield* store.listAgents(company.id);
      const actingAs = yield* actingAgent(actor, company.id);
      yield* assertAgentsInCompany(agents, [input.assigneeAgentId, input.reviewerAgentId]);
      if (actingAs !== null) {
        const involved =
          before.assigneeAgentId === actingAs.id ||
          before.reviewerAgentId === actingAs.id ||
          before.createdByAgentId === actingAs.id;
        const allowed = assignableBy(company, agents, actingAs);
        if (!involved && !allowed.some((agent) => agent.id === before.assigneeAgentId)) {
          return yield* boardError(
            "You can only change tasks you work on, review, created, or that belong to your reports.",
          );
        }
        if (input.assigneeAgentId !== undefined) {
          yield* assertMayAssign(company, agents, actingAs, [input.assigneeAgentId]);
        }
      }
      // A card belongs to the person or to an agent, never both, so taking it clears the other.
      const assignedToUser =
        input.assignedToUser ??
        (input.assigneeAgentId !== undefined && input.assigneeAgentId !== null ? false : undefined);
      const assigneeAgentId = assignedToUser === true ? null : input.assigneeAgentId;
      const waitsOn =
        input.waitsOnTaskIds === undefined ? undefined : [...new Set(input.waitsOnTaskIds)];
      if (waitsOn !== undefined) {
        yield* assertWaitsOn(company.id, before.id, before.parentTaskId, waitsOn);
      }
      const statusChanged = yield* store.updateTask(input.id, {
        ...(input.title === undefined ? {} : { title: input.title }),
        ...(input.description === undefined ? {} : { description: input.description }),
        ...(input.status === undefined ? {} : { status: input.status }),
        ...(input.position === undefined ? {} : { position: input.position }),
        ...(assigneeAgentId === undefined ? {} : { assigneeAgentId }),
        ...(assignedToUser === undefined ? {} : { assignedToUser }),
        ...(input.reviewerAgentId === undefined ? {} : { reviewerAgentId: input.reviewerAgentId }),
      });
      if (statusChanged && input.status !== undefined) {
        yield* systemComment(
          input.id,
          `${actorLabel(actingAs, actor)} moved this task from ${boardStatusLabel(before.status)} to ${boardStatusLabel(input.status)}.`,
        );
        if (input.status === "done" && before.parentTaskId !== null) {
          yield* resumeParentIfSubtasksDone(before.parentTaskId);
        }
        if (input.status === "done") yield* releaseDependents(before);
      }
      if (
        waitsOn !== undefined &&
        (waitsOn.length !== before.waitsOnTaskIds.length ||
          waitsOn.some((id) => !before.waitsOnTaskIds.includes(id)))
      ) {
        yield* store.setTaskDependencies(input.id, waitsOn);
        const tasks = (yield* store.listTasks(company.id)).map((stored) => stored.task);
        const named = waitsOn.flatMap((id) => tasks.filter((task) => task.id === id));
        yield* systemComment(
          input.id,
          named.length === 0
            ? `${actorLabel(actingAs, actor)} removed what this task waited on.`
            : `${actorLabel(actingAs, actor)} set this task to wait on ${quoted(named)}.`,
        );
      }
      yield* notify(company.id);
      return (yield* requireTask(input.id)).task;
    },
  );

  const deleteTask = Effect.fn("BoardService.deleteTask")(function* (id: BoardTaskId) {
    const current = yield* requireTask(id);
    const comments = yield* store.listComments(id);
    yield* store.deleteTask(current.task);
    yield* files.remove(comments.flatMap((comment) => comment.attachments));
    yield* notify(current.task.companyId);
  });

  /**
   * Archives a finished task with its subtasks and settles their threads, or restores it. A
   * finished subtask can leave the board before its parent does.
   */
  const archiveTask = Effect.fn("BoardService.archiveTask")(function* (
    id: BoardTaskId,
    archived: boolean,
  ) {
    const { task } = yield* requireTask(id);
    const all = (yield* store.listTasks(task.companyId)).map((stored) => stored.task);
    const parent = all.find((candidate) => candidate.id === task.parentTaskId);
    if (!archived && parent !== undefined && parent.archivedAt !== null) {
      return yield* boardError("Restore its parent task to restore this subtask.");
    }
    const tree = [task];
    for (let index = 0; index < tree.length; index++) {
      const parentId = tree[index]!.id;
      tree.push(...all.filter((candidate) => candidate.parentTaskId === parentId));
    }
    const ids = tree.map((member) => member.id);
    if (!archived) {
      yield* store.setTasksArchived(ids, null);
      yield* notify(task.companyId);
      return (yield* requireTask(id)).task;
    }
    if (task.status !== "done") {
      return yield* boardError("Only finished tasks can be archived. Move it to Done first.");
    }
    if (tree.some((member) => member.activeRunKind !== null)) {
      return yield* boardError("An agent is still working on this task.");
    }
    yield* store.setTasksArchived(ids, yield* store.now);
    for (const threadId of yield* store.listTaskThreadIds(ids)) {
      yield* threads
        .dispatch({
          type: "thread.settle",
          commandId: CommandId.make(`board-archive-settle:${yield* store.newId("command")}`),
          threadId,
        })
        .pipe(
          Effect.catch((cause) =>
            Effect.logWarning("Could not settle an archived task's thread", {
              taskId: task.id,
              threadId,
              cause,
            }),
          ),
        );
    }
    yield* notify(task.companyId);
    return (yield* requireTask(id)).task;
  });

  const addComment: BoardService["Service"]["addComment"] = Effect.fn("BoardService.addComment")(
    function* (input, actor) {
      const current = yield* requireTask(input.taskId);
      const actingAs = yield* actingAgent(actor, current.task.companyId);
      const uploads = input.attachments ?? [];
      if (input.body.length === 0 && uploads.length === 0) {
        return yield* boardError("Write a comment or attach a file.");
      }
      if (actor.kind === "agent" && uploads.length > 0) {
        return yield* boardError("Agents link their files with board_link_work instead.");
      }
      const kept = yield* files.claim(uploads);
      const comment = yield* store
        .insertComment({
          taskId: input.taskId,
          authorKind: actor.kind === "user" ? "user" : "agent",
          authorAgentId: actingAs?.id ?? null,
          body: input.body,
          attachments: kept,
        })
        .pipe(Effect.onError(() => files.remove(kept)));
      // A person talking to a working agent reaches it now, in whichever thread is running;
      // with nobody working, the dispatch pass this change triggers starts a reply.
      const running =
        actor.kind === "user" && current.task.activeRunKind !== null
          ? (yield* store.listRunningRuns()).find(({ run }) => run.taskId === input.taskId)
          : undefined;
      if (running !== undefined) {
        const { threadId } = running.run;
        const copies = yield* files.copyToThread(
          threadId,
          yield* attachableFor(running.run.agentId, kept),
        );
        yield* threads
          .sendToThread({
            projectId: current.task.projectId,
            commandId: CommandId.make(`board:comment:${comment.id}`),
            threadId,
            messageId: MessageId.make(`board-comment:${comment.id}`),
            text: buildUserCommentMessage(current.task, input.body, commentFiles(kept)),
            attachments: copies,
            mode: "auto",
            createdBy: "user",
            creationSource: "server",
          })
          .pipe(
            Effect.andThen(
              kept.length === 0 ? Effect.void : store.recordDeliveries(threadId, [comment.id]),
            ),
            Effect.catch((cause) =>
              Effect.logWarning("Could not forward a board comment to its agent", {
                taskId: input.taskId,
                cause,
              }).pipe(Effect.andThen(files.remove(copies))),
            ),
          );
      }
      yield* notify(current.task.companyId);
      return comment;
    },
  );

  const linkWork: BoardService["Service"]["linkWork"] = Effect.fn("BoardService.linkWork")(
    function* (input, actor) {
      const current = yield* requireTask(input.taskId);
      const actingAs = yield* actingAgent(actor, current.task.companyId);
      if (actor.kind === "agent" && actingAs === null) {
        return yield* boardError("Only agents of this task's company can link work to it.");
      }
      const link = yield* store.upsertWorkLink({
        taskId: input.taskId,
        kind: input.kind,
        title: input.title,
        url: input.url,
        status: input.status ?? (input.kind === "pull_request" ? "open" : null),
        agentId: actingAs?.id ?? null,
      });
      yield* notify(current.task.companyId);
      return link;
    },
  );

  const deleteWorkLink = Effect.fn("BoardService.deleteWorkLink")(function* (id: BoardWorkLinkId) {
    const link = yield* store.getWorkLink(id);
    if (link === null) return;
    const current = yield* requireTask(link.taskId);
    yield* store.deleteWorkLink(id);
    yield* notify(current.task.companyId);
  });

  /** Landing a task's work approves it, so a task waiting in Review is done. */
  const markLanded = Effect.fn("BoardService.markLanded")(function* (
    task: BoardTask,
    landed: string,
  ) {
    if (task.status !== "review") {
      yield* systemComment(task.id, `${landed}.`);
      return;
    }
    yield* store.updateTask(task.id, { status: "done" });
    yield* systemComment(task.id, `${landed}; moved the task from Review to Done.`);
    if (task.parentTaskId !== null) yield* resumeParentIfSubtasksDone(task.parentTaskId);
    yield* releaseDependents(task);
  });

  /** Opens a pull request for a finished task's branch, or merges it into the project folder. */
  const shipTask = Effect.fn("BoardService.shipTask")(function* (
    id: BoardTaskId,
    method: BoardShipMethod,
  ) {
    const stored = yield* requireTask(id);
    const { task, branch } = stored;
    const allTasks = (yield* store.listTasks(task.companyId)).map((entry) => entry.task);
    const blocker = boardShipBlocker(task, allTasks);
    const { worktreePath, threadId } = task;
    if (blocker !== null || worktreePath === null || threadId === null || branch === null) {
      return yield* boardError(blocker ?? "This task has no branch recorded to ship.");
    }
    const gitAction = (action: "commit" | "commit_push_pr", failure: string) =>
      git
        .runStackedAction({
          actionId: `board-ship:${task.id}:${action}`,
          cwd: worktreePath,
          action,
          threadId,
          projectId: task.projectId,
        })
        .pipe(Effect.mapError((cause) => boardError(`${failure} ${cause.message}`, cause)));

    if (method === "pull_request") {
      const result = yield* gitAction("commit_push_pr", "Could not open a pull request.");
      const { url, number } = result.pr;
      if (url === undefined || number === undefined) {
        return yield* boardError(
          "The pull request was not opened. Open it from the task's thread.",
        );
      }
      // Linked to the task's thread, the pull request's state is synced like one opened from a
      // chat, and onPullRequestUpdated carries that state back to the board.
      const project = yield* projects
        .getShell(task.projectId)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      const key = createdPullRequestKey(result, Option.getOrUndefined(project)?.repositoryIdentity);
      if (key !== null) {
        yield* threads
          .dispatch({
            type: "thread.pull-request.link",
            commandId: CommandId.make(`board-pr-link:${yield* store.newId("command")}`),
            threadId,
            ...key,
            source: "created",
          })
          .pipe(
            Effect.catch((cause) =>
              Effect.logWarning("Could not link a board pull request to its thread", {
                taskId: task.id,
                cause,
              }),
            ),
          );
      }
      const link = yield* store.upsertWorkLink({
        taskId: task.id,
        kind: "pull_request",
        title: `#${number} ${result.pr.title ?? task.title}`,
        url,
        status: "open",
        agentId: null,
      });
      const into = result.pr.baseBranch === undefined ? "" : ` into ${result.pr.baseBranch}`;
      yield* systemComment(
        task.id,
        result.pr.status === "opened_existing"
          ? `The board found pull request #${number} already open for ${branch}.`
          : `The board opened pull request #${number} from ${branch}${into}.`,
      );
      yield* notify(task.companyId);
      return { task: (yield* requireTask(id)).task, link };
    }

    const project = yield* projects
      .getById(task.projectId)
      .pipe(Effect.mapError((cause) => boardError("Could not read the task's project.", cause)));
    if (Option.isNone(project)) return yield* boardError("The task's project no longer exists.");
    // Agents can stop with edits they never committed; those are part of the task's work.
    yield* gitAction("commit", "Could not commit the task's last changes.");
    const merged = yield* mergeTaskBranch({
      projectRoot: project.value.workspaceRoot,
      branch,
      baseRef: stored.baseRef,
      message: `Merge ${branch}: ${task.title}`,
    }).pipe(
      Effect.catchTags({
        GitCommandError: (cause) =>
          Effect.fail(boardError(`Could not merge ${branch}. ${cause.message}`, cause)),
      }),
    );
    const link = yield* store.upsertWorkLink({
      taskId: task.id,
      kind: "branch",
      title: branch,
      url: branch,
      status: "merged",
      agentId: null,
    });
    yield* markLanded(
      task,
      merged.alreadyMerged
        ? `${branch} was already in ${merged.into}`
        : `The board merged ${branch} into ${merged.into}`,
    );
    yield* notify(task.companyId);
    return { task: (yield* requireTask(id)).task, link };
  });

  /**
   * Keeps a task's linked pull requests in step with the PR sync of its thread, which also picks
   * up pull requests its agent opened on its own.
   */
  const onPullRequestUpdated = Effect.fn("BoardService.onPullRequestUpdated")(function* (
    threadId: ThreadId,
    pullRequest: ThreadPullRequestLink,
  ) {
    const { snapshot } = pullRequest;
    if (snapshot === null || pullRequest.source === "stack-dismissed") return;
    const running = yield* store.runForThread(threadId);
    const stored = running === null ? null : yield* store.getTask(running.run.taskId);
    // Only a task's own thread speaks for its branch; a manager reviews many tasks in one thread.
    if (stored === null || stored.task.threadId !== threadId) return;
    const { task } = stored;
    const status: BoardWorkLinkStatus =
      snapshot.state === "merged"
        ? "merged"
        : snapshot.state === "closed"
          ? "closed"
          : snapshot.isDraft
            ? "draft"
            : "open";
    const title = `#${pullRequest.number} ${snapshot.title}`;
    const existing = (yield* store.listWorkLinks(task.id)).find((link) => {
      if (link.kind !== "pull_request") return false;
      const parsed = sourceControlDefinitions.parseChangeRequestUrl(link.url)?.link ?? null;
      return parsed === null
        ? link.url === pullRequest.url
        : parsed.repository.toLowerCase() === pullRequest.repository.toLowerCase() &&
            parsed.number === pullRequest.number;
    });
    // Every sync emits this event, mostly with nothing new.
    if (existing?.status === status && existing.title === title) return;
    yield* store.upsertWorkLink({
      taskId: task.id,
      kind: "pull_request",
      title,
      url: existing?.url ?? pullRequest.url,
      status,
      agentId: null,
    });
    if (status === "merged" && existing?.status !== "merged") {
      yield* markLanded(task, `Pull request #${pullRequest.number} was merged`);
    }
    yield* notify(task.companyId);
  });

  /** The company's routines, with each webhook's T3 Connect address when there is one. */
  const listRoutines = Effect.fn("BoardService.listRoutines")(function* (
    companyId: BoardCompanyId,
  ) {
    const routines = yield* store.listRoutines(companyId);
    if (!routines.some((routine) => routine.webhook !== null)) return routines;
    const { relayHookBaseUrl } = yield* readWebhookOrigin;
    if (relayHookBaseUrl === null) return routines;
    // The relay serves the same <id>/<token> tail as the local route.
    return routines.map((routine) =>
      routine.webhook === null
        ? routine
        : {
            ...routine,
            webhook: {
              ...routine.webhook,
              url: `${relayHookBaseUrl}${routine.webhook.path.slice(WEBHOOK_ROUTE_PREFIX.length)}`,
            },
          },
    );
  });

  const saveRoutine: BoardService["Service"]["saveRoutine"] = Effect.fn("BoardService.saveRoutine")(
    function* (input, actor) {
      const company = yield* requireCompany(input.companyId);
      const agents = yield* store.listAgents(company.id);
      yield* assertAgentsInCompany(agents, [input.assigneeAgentId]);
      const existing = input.id === undefined ? null : yield* store.getRoutine(input.id);
      if (existing !== null && existing.companyId !== company.id) {
        return yield* boardError("That routine belongs to another company.");
      }
      const webhook = input.schedule.type === "webhook";
      const actingAs = yield* actingAgent(actor, company.id);
      if (actor.kind === "agent") {
        // A webhook URL lets anyone who has it put work on the board, so only a person sets one up.
        if (webhook || existing?.schedule.type === "webhook") {
          return yield* boardError("Only a person can set up or change a webhook routine.");
        }
        if (existing !== null && actingAs !== null) {
          const mine =
            existing.createdByAgentId === actingAs.id ||
            existing.assigneeAgentId === actingAs.id ||
            assignableBy(company, agents, actingAs).some(
              (agent) => agent.id === existing.assigneeAgentId,
            );
          if (!mine) {
            return yield* boardError(
              "You can only change routines you added or that belong to you or your reports.",
            );
          }
        }
        yield* assertMayAssign(company, agents, actingAs, [input.assigneeAgentId]);
      }
      // Under the policy an existing webhook routine can still be edited or turned off, not on.
      if (
        webhook &&
        webhookPolicyOrganization !== undefined &&
        (existing?.schedule.type !== "webhook" || input.enabled)
      ) {
        return yield* boardError(
          managedPolicyDeniedMessage(webhookPolicyOrganization, "webhook routines"),
        );
      }
      const signed =
        input.schedule.type === "webhook" && (input.schedule.signature ?? null) !== null;
      const saved =
        existing === null
          ? { token: null, secret: null }
          : yield* store.routineWebhookCredentials(existing.id);
      if (signed && input.webhookSecret === undefined && saved.secret === null) {
        return yield* boardError("Add the signing secret, or turn off the signature check.");
      }
      const requested = input.nextRunAt ?? existing?.nextRunAt ?? null;
      if (!webhook && requested === null) return yield* boardError("Pick when it runs next.");
      const at = yield* store.now;
      const routine: BoardRoutine = {
        id: existing?.id ?? BoardRoutineId.make(yield* store.newId("board-routine")),
        companyId: company.id,
        title: input.title,
        description: input.description,
        assigneeAgentId: input.assignedToUser === true ? null : input.assigneeAgentId,
        assignedToUser: input.assignedToUser ?? false,
        schedule: input.schedule,
        nextRunAt: requested === null ? null : firstRoutineRunAt(input.schedule, requested),
        webhook: null,
        enabled: input.enabled,
        lastTaskId: existing?.lastTaskId ?? null,
        createdByAgentId: existing === null ? (actingAs?.id ?? null) : existing.createdByAgentId,
        createdAt: existing?.createdAt ?? at,
        updatedAt: at,
      };
      yield* store.upsertRoutine(routine);
      if (!webhook) {
        if (saved.token !== null) yield* store.setRoutineWebhookToken(routine.id, null);
      } else if (saved.token === null || input.newWebhookUrl === true) {
        yield* store.setRoutineWebhookToken(routine.id, yield* store.newSecret(24));
      }
      if (!signed) {
        if (saved.secret !== null) yield* store.setRoutineWebhookSecret(routine.id, null);
      } else if (input.webhookSecret !== undefined) {
        yield* store.setRoutineWebhookSecret(routine.id, input.webhookSecret);
      }
      yield* notify(company.id);
      return (yield* listRoutines(company.id)).find((found) => found.id === routine.id) ?? routine;
    },
  );

  const deleteRoutine = Effect.fn("BoardService.deleteRoutine")(function* (id: BoardRoutineId) {
    const routine = yield* store.getRoutine(id);
    if (routine === null) return;
    yield* store.deleteRoutine(id);
    yield* notify(routine.companyId);
  });

  const createRoutineTask = Effect.fn("BoardService.createRoutineTask")(function* (
    routine: BoardRoutine,
  ) {
    const task = yield* createTask(
      {
        companyId: routine.companyId,
        title: routine.title,
        description: routine.description,
        assigneeAgentId: routine.assigneeAgentId,
        assignedToUser: routine.assignedToUser,
      },
      { kind: "user" },
    );
    yield* systemComment(task.id, `Created by the routine "${routine.title}".`);
    return task;
  });

  /** Creates the routine's task now, whatever its schedule says; the schedule is unchanged. */
  const runRoutineNow = Effect.fn("BoardService.runRoutineNow")(function* (id: BoardRoutineId) {
    const routine = yield* store.getRoutine(id);
    if (routine === null) return yield* boardError("That routine no longer exists.");
    const task = yield* createRoutineTask(routine);
    yield* store.upsertRoutine({ ...routine, lastTaskId: task.id, updatedAt: yield* store.now });
    yield* notify(routine.companyId);
    return task;
  });

  /**
   * Creates each due routine's task. A routine whose previous task is still open skips this
   * turn rather than piling up copies, and runs missed while the server was down collapse
   * into one.
   */
  const runDueRoutines = Effect.fn("BoardService.runDueRoutines")(function* () {
    const at = yield* store.now;
    for (const routine of yield* store.listDueRoutines(at)) {
      if (routine.nextRunAt === null) continue;
      const previous =
        routine.lastTaskId === null ? null : yield* store.getTask(routine.lastTaskId);
      let lastTaskId = routine.lastTaskId;
      if (previous === null || previous.task.status === "done") {
        lastTaskId = (yield* createRoutineTask(routine)).id;
      }
      yield* store.upsertRoutine({
        ...routine,
        nextRunAt: nextRoutineRunAt(routine.schedule, routine.nextRunAt, at),
        lastTaskId,
        updatedAt: at,
      });
      yield* notify(routine.companyId);
    }
  });

  const ROUTINE_HOOK_CALLS_PER_MINUTE = 30;
  const ROUTINE_CALL_BODY_PREVIEW = 4000;
  // Calls in the last minute per routine; a run of rejected calls is logged once a minute.
  const hookWindows = yield* Ref.make(
    new Map<BoardRoutineId, { readonly calls: ReadonlyArray<number>; readonly loggedAt: number }>(),
  );
  // The relay retries a delivery it isn't sure arrived; recent ids turn the retry into a no-op.
  const seenRelayDeliveries = yield* Ref.make<ReadonlyArray<string>>([]);

  const triggerRoutineWebhook: BoardService["Service"]["triggerRoutineWebhook"] = Effect.fn(
    "BoardService.triggerRoutineWebhook",
  )(function* (request) {
    if (webhookPolicyOrganization !== undefined) return { _tag: "blocked_by_policy" } as const;
    const routine = yield* store.getRoutine(BoardRoutineId.make(request.hookId));
    const { token, secret } =
      routine === null
        ? { token: null, secret: null }
        : yield* store.routineWebhookCredentials(routine.id);
    // A wrong token looks like an unknown hook, so the URL doesn't reveal which routines exist.
    if (
      routine === null ||
      routine.schedule.type !== "webhook" ||
      token === null ||
      !routineHookTokenMatches(token, request.token)
    ) {
      return { _tag: "not_found" } as const;
    }
    const schedule = routine.schedule;
    const relayId = request.relayDeliveryId;
    if (relayId !== undefined) {
      const seen = yield* Ref.modify(seenRelayDeliveries, (ids) =>
        ids.includes(relayId) ? [true, ids] : [false, [...ids, relayId].slice(-500)],
      );
      if (seen) return { _tag: "accepted", deliveryId: relayId, outcome: "duplicate" } as const;
    }
    const at = yield* store.now;
    const record = (
      outcome: BoardRoutineCallOutcome,
      detail: string | null,
      taskId?: BoardTaskId,
    ) =>
      store.newId("board-routine-call").pipe(
        Effect.flatMap((id) =>
          store.insertRoutineCall({
            id,
            routineId: routine.id,
            receivedAt: at,
            outcome,
            detail,
            bodyPreview: request.bodyText.slice(0, ROUTINE_CALL_BODY_PREVIEW),
            taskId: taskId ?? null,
          }),
        ),
      );

    const now = Date.parse(at);
    const slot = yield* Ref.modify(hookWindows, (windows) => {
      const current = windows.get(routine.id);
      const calls = (current?.calls ?? []).filter((time) => now - time < 60_000);
      const loggedAt = current?.loggedAt ?? 0;
      if (calls.length < ROUTINE_HOOK_CALLS_PER_MINUTE) {
        return ["allowed", new Map(windows).set(routine.id, { calls: [...calls, now], loggedAt })];
      }
      return now - loggedAt >= 60_000
        ? ["log", new Map(windows).set(routine.id, { calls, loggedAt: now })]
        : ["quiet", windows];
    });
    if (slot !== "allowed") {
      if (slot === "log") {
        yield* record(
          "rate_limited",
          `Over ${ROUTINE_HOOK_CALLS_PER_MINUTE} calls in a minute; the rest of that minute's calls were dropped.`,
        );
      }
      return { _tag: "rate_limited", outcome: "rate_limited" } as const;
    }
    if (!routine.enabled) {
      yield* record("disabled", "The routine is turned off.");
      return { _tag: "disabled" } as const;
    }
    const signature = schedule.signature ?? null;
    if (signature !== null) {
      const verified =
        secret !== null &&
        (yield* verifyWebhookSignature({
          signature,
          secret,
          headers: request.headers,
          body: request.body,
        }).pipe(Effect.provideService(Mac.Mac, mac)));
      if (!verified) {
        yield* record(
          "rejected_signature",
          secret === null
            ? "No signing secret is saved."
            : `The ${signature.header} signature didn't match the signing secret.`,
        );
        return { _tag: "rejected_signature" } as const;
      }
    }
    const failed = findFailedWebhookFilter(schedule.filters ?? [], request);
    if (failed !== null) {
      yield* record("filtered", describeFailedWebhookFilter(failed));
      return { _tag: "accepted", deliveryId: routine.id, outcome: "filtered" } as const;
    }

    // Unpredictable, so request text can't close the frame around it.
    const rendered = renderRoutineHook(routine, request, yield* store.newSecret(8));
    if (rendered === null) {
      yield* record("too_long", "The task would be too long to give an agent.");
      return { _tag: "accepted", deliveryId: routine.id, outcome: "prompt_too_long" } as const;
    }
    const previous = routine.lastTaskId === null ? null : yield* store.getTask(routine.lastTaskId);
    if (previous !== null && previous.task.status !== "done") {
      yield* systemComment(
        previous.task.id,
        `The routine's webhook was called again while this task is open.\n\n${rendered.update}`,
      );
      yield* record("commented", null, previous.task.id);
      yield* notify(routine.companyId);
      return { _tag: "accepted", deliveryId: previous.task.id, outcome: "accepted" } as const;
    }
    const task = yield* createTask(
      {
        companyId: routine.companyId,
        title: rendered.title,
        description: rendered.description,
        assigneeAgentId: routine.assigneeAgentId,
        assignedToUser: routine.assignedToUser,
      },
      { kind: "user" },
    );
    yield* systemComment(task.id, `Created by the routine "${routine.title}" from its webhook.`);
    yield* store.upsertRoutine({ ...routine, lastTaskId: task.id, updatedAt: at });
    yield* record("created", null, task.id);
    yield* notify(routine.companyId);
    return { _tag: "accepted", deliveryId: task.id, outcome: "accepted" } as const;
  });

  const updateSettings = Effect.fn("BoardService.updateSettings")(function* (
    input: BoardSettingsUpdateInput,
  ) {
    yield* requireCompany(input.companyId);
    const current = yield* store.getSettings(input.companyId);
    const next: BoardSettings = {
      ...current,
      ...(input.autoDispatch === undefined ? {} : { autoDispatch: input.autoDispatch }),
      ...(input.maxConcurrentRuns === undefined
        ? {}
        : { maxConcurrentRuns: input.maxConcurrentRuns }),
      ...(input.useWorktrees === undefined ? {} : { useWorktrees: input.useWorktrees }),
      ...(input.baseRef === undefined ? {} : { baseRef: input.baseRef }),
      ...(input.monthlyTokenLimit === undefined
        ? {}
        : { monthlyTokenLimit: input.monthlyTokenLimit }),
    };
    yield* store.upsertSettings(next);
    yield* notify(input.companyId);
    return next;
  });

  const promptContext = Effect.fn("BoardService.promptContext")(function* (
    company: BoardCompany,
    task: BoardTask,
    agent: BoardAgent,
    agents: ReadonlyArray<BoardAgent>,
    allTasks: ReadonlyArray<BoardTask>,
  ) {
    const ancestors: Array<BoardTask> = [];
    let parentId = task.parentTaskId;
    while (parentId !== null && ancestors.length < 10) {
      const parent = allTasks.find((candidate) => candidate.id === parentId);
      if (parent === undefined) break;
      ancestors.push(parent);
      parentId = parent.parentTaskId;
    }
    const comments = yield* store.listComments(task.id);
    // Files attached to a task above this one are usually what its subtasks work on.
    const attachedFiles = (yield* Effect.forEach([task, ...ancestors], (owner) =>
      store
        .listWorkLinks(owner.id)
        .pipe(
          Effect.map((links) =>
            links
              .filter((link) => link.kind === "file")
              .map((link) => ({ taskId: owner.id, taskTitle: owner.title, path: link.url })),
          ),
        ),
    )).flat();
    const boardComments = (yield* Effect.forEach([task, ...ancestors], (owner) =>
      (owner.id === task.id ? Effect.succeed(comments) : store.listComments(owner.id)).pipe(
        Effect.map((list) =>
          list
            .filter((comment) => comment.authorKind === "user")
            .map((comment): BoardInstruction => ({
              commentId: comment.id,
              taskId: owner.id,
              taskTitle: owner.title,
              body: comment.body,
              files: commentFiles(comment.attachments),
              createdAt: comment.createdAt,
            })),
        ),
      ),
    ))
      .flat()
      .toSorted((left, right) => left.createdAt.localeCompare(right.createdAt));
    const folder = task.worktreePath ?? ancestors[0]?.worktreePath ?? null;
    const prerequisites = yield* Effect.forEach(
      task.waitsOnTaskIds.flatMap((id) => allTasks.filter((candidate) => candidate.id === id)),
      (done) =>
        Effect.gen(function* () {
          const links = yield* store.listWorkLinks(done.id);
          const said = yield* store.listComments(done.id);
          const landed = links.some(
            (link) =>
              (link.kind === "branch" || link.kind === "pull_request") && link.status === "merged",
          );
          return {
            task: done,
            branch: (yield* store.getTask(done.id))?.branch ?? null,
            inYourFolder: landed || (done.worktreePath !== null && done.worktreePath === folder),
            summary: said.findLast((comment) => comment.authorKind === "agent")?.body ?? null,
          };
        }),
    );
    return {
      company,
      agent,
      agents,
      skills: yield* store.listSkills(company.id),
      task,
      ancestors,
      subtasks: allTasks.filter((candidate) => candidate.parentTaskId === task.id),
      comments,
      boardComments,
      files: attachedFiles,
      prerequisites,
    } satisfies BoardPromptContext;
  });

  const worktreeAvailable = Effect.fn("BoardService.worktreeAvailable")(function* (
    task: BoardTask,
    settings: BoardSettings,
  ) {
    if (!settings.useWorktrees) return false;
    // A project that is not a git repository, has no commit yet, or whose base ref no longer
    // resolves still gets its agent; it just shares the project checkout. checkWorktreeBase
    // lets the first two through, since it only checks base refs in a repository with commits.
    const project = yield* projects
      .getById(task.projectId)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    if (Option.isNone(project)) return false;
    const hasCommit = yield* git
      .hasCommit({ cwd: project.value.workspaceRoot, refName: "HEAD" })
      .pipe(Effect.orElseSucceed(() => false));
    if (!hasCommit) return false;
    return yield* threadLaunch
      .checkWorktreeBase({
        projectId: task.projectId,
        workspaceStrategy: { type: "worktree", baseRef: settings.baseRef },
      })
      .pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      );
  });

  /**
   * Where a card's work run happens: how to launch it there, how its prompt describes the
   * place, and the branch and base the card records once it starts.
   */
  const planWorkspace = Effect.fn("BoardService.planWorkspace")(function* (input: {
    readonly stored: BoardStore.StoredTask;
    readonly threadId: ThreadId;
    readonly allTasks: ReadonlyArray<BoardTask>;
    readonly settings: BoardSettings;
  }) {
    const { stored } = input;
    const task = stored.task;
    const parent = task.parentTaskId === null ? null : yield* store.getTask(task.parentTaskId);
    const siblings = input.allTasks.filter(
      (other) =>
        task.parentTaskId !== null &&
        other.parentTaskId === task.parentTaskId &&
        other.id !== task.id &&
        other.status !== "done",
    );
    const projectFolder = Effect.fn("BoardService.projectFolder")(function* () {
      const project = yield* projects
        .getById(task.projectId)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      return Option.match(project, { onNone: () => null, onSome: (found) => found.workspaceRoot });
    });
    const inProjectCheckout = Effect.fn("BoardService.inProjectCheckout")(function* () {
      const prompt: BoardWorkspace = {
        folder: yield* projectFolder(),
        branch: null,
        baseRef: null,
        owner: "project",
        sharedWith: input.allTasks.filter(
          (other) =>
            other.id !== task.id && other.activeRunKind !== null && other.worktreePath === null,
        ),
      };
      return prompt;
    });

    // Rework continues in the folder the card already has.
    if (task.threadId !== null) {
      const owner =
        task.worktreePath === null
          ? "project"
          : parent !== null && parent.task.worktreePath === task.worktreePath
            ? "parent"
            : "card";
      const prompt: BoardWorkspace =
        owner === "project"
          ? yield* inProjectCheckout()
          : {
              folder: task.worktreePath,
              branch: stored.branch,
              baseRef: stored.baseRef,
              owner,
              sharedWith: owner === "parent" ? siblings : [],
            };
      return { strategy: null, prompt, branch: stored.branch, baseRef: stored.baseRef };
    }
    // Subtasks work in their parent card's worktree, so the parent's branch ends up holding
    // the combined result for whoever finishes the parent.
    if (parent !== null && parent.task.worktreePath !== null) {
      return {
        strategy: { type: "existing_worktree", worktreePath: parent.task.worktreePath } as const,
        prompt: {
          folder: parent.task.worktreePath,
          branch: parent.branch,
          baseRef: parent.baseRef,
          owner: "parent",
          sharedWith: siblings,
        } satisfies BoardWorkspace,
        branch: parent.branch,
        baseRef: parent.baseRef,
      };
    }
    if (yield* worktreeAvailable(task, input.settings)) {
      // Naming the branch up front lets the prompt state it, and keeps it from being renamed
      // under the agent.
      const branch = cardBranchName(task, input.threadId);
      const baseRef = input.settings.baseRef;
      return {
        strategy: { type: "worktree", baseRef, branch } as const,
        prompt: {
          folder: null,
          branch,
          baseRef,
          owner: "card",
          sharedWith: [],
        } satisfies BoardWorkspace,
        branch,
        baseRef,
      };
    }
    return {
      strategy: { type: "root" } as const,
      prompt: yield* inProjectCheckout(),
      branch: null,
      baseRef: null,
    };
  });

  const mergeWorkFor = Effect.fn("BoardService.mergeWorkFor")(function* (
    stored: BoardStore.StoredTask,
  ) {
    const links = yield* store.listWorkLinks(stored.task.id);
    const branchMerged = links.some(
      (link) => link.kind === "branch" && link.url === stored.branch && link.status === "merged",
    );
    return {
      branch: branchMerged ? null : stored.branch,
      worktreePath: stored.task.worktreePath,
      baseRef: stored.baseRef,
      openPullRequests: links
        .filter(
          (link) =>
            link.kind === "pull_request" && (link.status === "open" || link.status === "draft"),
        )
        .map(({ title, url }) => ({ title, url })),
    } satisfies MergeWork;
  });

  const startRun = Effect.fn("BoardService.startRun")(function* (input: {
    readonly company: BoardCompany;
    readonly stored: BoardStore.StoredTask;
    readonly kind: BoardRunKind;
    readonly agent: BoardAgent;
    readonly agents: ReadonlyArray<BoardAgent>;
    readonly allTasks: ReadonlyArray<BoardTask>;
    readonly settings: BoardSettings;
    /** For a reply: subtasks that became blocked since the task last ran. */
    readonly blockedSubtasks?: ReadonlyArray<BoardTask>;
    /** For a review: the reviewer's own thread on the parent task, to continue in. */
    readonly reviewThread?: ThreadId | null;
  }) {
    const { company, stored, kind, agent } = input;
    const task = stored.task;
    const context = yield* promptContext(company, task, agent, input.agents, input.allTasks);
    const attempt = (yield* store.countRuns(task.id)) + 1;
    const key = `${task.id}:${kind}:${attempt}`;
    const commandId = CommandId.make(`board:${key}`);
    const messageId = MessageId.make(`board-message:${key}`);

    // One thread per employee per task keeps context, so later messages carry only what is new.
    // Work and the assignee's replies share the task's thread in the task's workspace. A
    // subtask's review continues in the reviewer's thread on the parent, so a manager doesn't
    // open a thread for every subtask it checks.
    const ownsTaskThread =
      kind === "work" || (kind !== "merge" && agent.id === task.assigneeAgentId);
    const agentThread = yield* store.latestAgentThread(
      task.id,
      agent.id,
      kind === "review" ? "review" : undefined,
    );
    // A reassigned task's thread holds someone else's conversation; the new assignee starts
    // its own thread in the same workspace.
    // A merge starts fresh in the project folder, where the work lands; the task's worktree and
    // thread may be gone by the time a person approves it.
    const previousThread =
      kind === "merge"
        ? null
        : ownsTaskThread
          ? task.threadId !== null && agentThread === task.threadId
            ? task.threadId
            : null
          : (input.reviewThread ?? agentThread);
    const reuseThread =
      previousThread !== null &&
      (yield* threads.getThreadShell(previousThread).pipe(
        Effect.map((shell) => shell !== null),
        Effect.orElseSucceed(() => false),
      ));
    const threadId = reuseThread
      ? (previousThread as ThreadId)
      : ThreadId.make(yield* store.newId("board-thread"));
    // Each thread gets each comment's files once, whichever run first shows it the comment.
    const delivered = reuseThread
      ? yield* store.listDeliveredComments(threadId)
      : new Set<string>();
    const owed = context.boardComments
      .slice(-MAX_PROMPT_COMMENTS)
      .filter((comment) => comment.files.length > 0 && !delivered.has(comment.commentId));
    const copies = yield* files.copyToThread(
      threadId,
      yield* attachableFor(
        agent.id,
        owed.flatMap((comment) => comment.files.map((file) => file.attachment)),
      ),
    );
    // Read before this run is recorded, so "since" means since the previous run.
    const replySince = kind === "reply" ? yield* store.lastRunEndedAt(task.id) : null;
    const reworkSince = yield* store.lastRunEndedAt(task.id, "work");
    const reviewSince = yield* store.lastRunEndedAt(task.id, "review");
    const workedBefore = (yield* store.lastRunStartedAt(task.id, "work")) !== null;
    const mergeWork = kind === "merge" ? yield* mergeWorkFor(stored) : null;
    const runId = yield* store.insertRun({ taskId: task.id, agentId: agent.id, threadId, kind });
    if (kind === "work") yield* store.updateTask(task.id, { status: "in_progress" });
    // A reply announces itself with the reply; a system line would only add noise.
    if (kind !== "reply") {
      const parentTitle = input.allTasks.find((other) => other.id === task.parentTaskId)?.title;
      const continuing = !reuseThread
        ? ""
        : threadId === input.reviewThread
          ? ` (in their thread for "${parentTitle ?? "the parent task"}")`
          : " (continuing in the same thread)";
      yield* systemComment(
        task.id,
        kind === "work"
          ? `${agent.name} started working${continuing}.`
          : kind === "merge"
            ? `${agent.name} started merging the approved work.`
            : `${agent.name} started reviewing${continuing}.`,
      );
    }
    yield* notify(company.id);

    const blocked: ReadonlyArray<BlockedSubtask> = yield* Effect.forEach(
      input.blockedSubtasks ?? [],
      (subtask) =>
        store.listComments(subtask.id).pipe(
          Effect.map((comments): BlockedSubtask => {
            const said = comments.filter((comment) => comment.authorKind !== "user");
            const reason =
              said.findLast((comment) => comment.authorKind === "agent") ?? said.at(-1) ?? null;
            return { task: subtask, reason: reason?.body ?? null };
          }),
        ),
    );
    const reviewWorkspace = {
      worktreePath: task.worktreePath,
      baseRef: stored.baseRef ?? (input.settings.useWorktrees ? input.settings.baseRef : null),
    };
    const launched = yield* Effect.exit(
      Effect.gen(function* () {
        const plan =
          ownsTaskThread && kind !== "review"
            ? yield* planWorkspace({
                stored,
                threadId,
                allTasks: input.allTasks,
                settings: input.settings,
              })
            : null;
        if (reuseThread) {
          yield* threads.sendToThread({
            projectId: task.projectId,
            commandId,
            threadId,
            messageId,
            text:
              kind === "reply"
                ? buildReplyPrompt(context, replySince, { freshThread: false, blocked })
                : kind === "review"
                  ? // Its earlier review of this task is already in this thread.
                    agentThread === threadId
                    ? buildReReviewPrompt(context, reviewSince, reviewWorkspace)
                    : buildReviewPrompt(context, reviewWorkspace, { freshThread: false })
                  : // A thread opened for a reply has not had the work prompt yet.
                    workedBefore
                    ? buildReworkPrompt(context, reworkSince, plan!.prompt)
                    : buildWorkPrompt(context, plan!.prompt),
            attachments: copies,
            mode: "queue",
            createdBy: "system",
            creationSource: "server",
          });
          return null;
        }
        const workspaceStrategy: ThreadLaunchService.ThreadLaunchWorkspaceStrategy =
          plan?.strategy ??
          (task.worktreePath !== null && kind !== "merge"
            ? { type: "existing_worktree", worktreePath: task.worktreePath }
            : { type: "root" });
        const prompt =
          kind === "reply"
            ? buildReplyPrompt(context, replySince, { freshThread: true, blocked })
            : kind === "review"
              ? buildReviewPrompt(context, reviewWorkspace, { freshThread: true })
              : kind === "merge"
                ? buildMergePrompt(context, mergeWork!)
                : buildWorkPrompt(context, plan!.prompt);
        const role =
          kind === "review"
            ? `Review (${agent.name})`
            : kind === "merge"
              ? `Merge (${agent.name})`
              : agent.name;
        const result = yield* threadLaunch.launch({
          commandId,
          threadId,
          projectId: task.projectId,
          title: `${role}: ${task.title}`,
          generateTitle: false,
          modelSelection: agent.modelSelection,
          runtimeMode: agent.runtimeMode,
          interactionMode: "default",
          workspaceStrategy,
          initialMessage: { messageId, text: prompt, attachments: copies },
          createdBy: "system",
          creationSource: "server",
        });
        return {
          worktreePath: result.projection.thread.worktreePath,
          branch: result.projection.thread.branch ?? plan?.branch ?? null,
          baseRef: plan?.baseRef ?? null,
        };
      }),
    );

    if (launched._tag === "Failure") {
      yield* Effect.logWarning("Board could not start an agent", {
        taskId: task.id,
        cause: launched.cause,
      });
      yield* files.remove(copies);
      yield* store.endRun(runId, "failed");
      if (kind === "reply" || kind === "merge") {
        yield* systemComment(
          task.id,
          `${agent.name} could not be started to ${kind}. Check the agent's provider and model.`,
        );
        return;
      }
      yield* store.updateTask(task.id, { status: "blocked" });
      yield* systemComment(
        task.id,
        `${agent.name} could not be started. Check the agent's provider and model, then move the task back.`,
      );
      return;
    }
    if (owed.length > 0) {
      yield* store.recordDeliveries(
        threadId,
        owed.map((comment) => comment.commentId),
      );
    }
    if (ownsTaskThread && kind !== "review" && launched.value !== null) {
      yield* store.setTaskThread(task.id, threadId, launched.value);
      // The task's branch is the first thing people look for, so it is linked from the start.
      if (launched.value.branch !== null) {
        yield* store.upsertWorkLink({
          taskId: task.id,
          kind: "branch",
          title: launched.value.branch,
          url: launched.value.branch,
          status: null,
          agentId: null,
        });
      }
      yield* notify(company.id);
    }
  });

  /** Picks the agent that should run next on a card, or null when the card should wait. */
  const nextRunFor = Effect.fn("BoardService.nextRunFor")(function* (
    company: BoardCompany,
    stored: BoardStore.StoredTask,
    agents: ReadonlyArray<BoardAgent>,
    options: {
      readonly manual: boolean;
      /** Work and reviews wait for a free slot; replies do not. */
      readonly slotFree: boolean;
      readonly awaitingReply: boolean;
      readonly blockedSubtasks: ReadonlyArray<BoardTask>;
      /** Agents over a monthly limit are not started, even by hand. */
      readonly overLimit: (agent: BoardAgent) => boolean;
      /** Tasks it waits on are not done yet, so its work cannot start. */
      readonly waiting: boolean;
    },
  ) {
    const { manual } = options;
    const task = stored.task;
    // A person's own card is theirs alone: comments on it are notes, not questions for the CEO.
    if (task.activeRunKind !== null || task.assignedToUser) return null;
    const ready = (id: BoardAgentId | null) => {
      const agent = agents.find((candidate) => candidate.id === id);
      return agent === undefined || (agent.paused && !manual) || options.overLimit(agent)
        ? null
        : agent;
    };
    // Work and review prompts carry the board's comments, so they answer them too.
    if (task.status === "todo" && options.slotFree && !options.waiting) {
      const agent = ready(task.assigneeAgentId);
      if (agent !== null) return { kind: "work" as const, agent };
    }
    if (task.status === "review" && options.slotFree) {
      // One review per visit to the Review column: a reviewer that ends without deciding
      // hands the card to a human instead of being restarted forever.
      const lastReview = yield* store.lastRunStartedAt(task.id, "review");
      const agent = ready(task.reviewerAgentId);
      if (
        agent !== null &&
        (lastReview === null || lastReview < stored.statusChangedAt || manual)
      ) {
        // A thread takes one run at a time, so a review bound for a busy parent-task thread
        // waits its turn there, unless a person asked for it now.
        const reviewThread =
          task.parentTaskId === null
            ? null
            : yield* store.latestAgentThread(task.parentTaskId, agent.id);
        const busy =
          reviewThread !== null &&
          (yield* store.runForThread(reviewThread))?.run.status === "running";
        if (!busy) return { kind: "review" as const, agent, reviewThread };
        if (manual) return { kind: "review" as const, agent, reviewThread: null };
      }
    }
    if (!options.awaitingReply && options.blockedSubtasks.length === 0) return null;
    // The task's owner answers; a task nobody owns goes to the CEO.
    const responder =
      ready(task.assigneeAgentId) ??
      (task.assigneeAgentId === null ? ready(company.ceoAgentId) : null);
    return responder === null
      ? null
      : { kind: "reply" as const, agent: responder, blockedSubtasks: options.blockedSubtasks };
  });

  const dispatchCompany = Effect.fn("BoardService.dispatchCompany")(function* (
    companyId: BoardCompanyId,
    options: { readonly onlyTaskId?: BoardTaskId } = {},
  ) {
    const company = yield* store.getCompany(companyId);
    if (company === null) return;
    const settings = yield* store.getSettings(companyId);
    if (!settings.autoDispatch && options.onlyTaskId === undefined) return;
    const agents = yield* store.listAgents(companyId);
    const tasks = yield* store.listTasks(companyId);
    const allTasks = tasks.map((stored) => stored.task);
    const awaitingReply = yield* store.listTasksAwaitingReply(companyId);
    const usage = yield* monthlyUsage(companyId, settings, agents);
    const blockedByParent = new Map<BoardTaskId, Array<BoardTask>>();
    for (const { parentId, taskId } of yield* store.listNewlyBlockedSubtasks(companyId)) {
      const subtask = allTasks.find((candidate) => candidate.id === taskId);
      if (subtask !== undefined) {
        blockedByParent.set(parentId, [...(blockedByParent.get(parentId) ?? []), subtask]);
      }
    }
    let slots = settings.maxConcurrentRuns - (yield* store.countRunningRuns(companyId));
    for (const stored of tasks) {
      if (options.onlyTaskId !== undefined && stored.task.id !== options.onlyTaskId) continue;
      const manual = options.onlyTaskId !== undefined;
      const next = yield* nextRunFor(company, stored, agents, {
        manual,
        slotFree: slots > 0 || manual,
        // A person or a stuck teammate is waiting on these, so they do not queue for a slot.
        awaitingReply: awaitingReply.has(stored.task.id),
        blockedSubtasks: blockedByParent.get(stored.task.id) ?? [],
        overLimit: (agent) => limitReached(usage, settings, agent) !== null,
        waiting: boardTaskWaitingOn(stored.task, allTasks).length > 0,
      });
      if (next === null) continue;
      yield* startRun({ company, stored, ...next, agents, allTasks, settings });
      if (next.kind !== "reply") slots -= 1;
    }
  });

  // Every board change triggers a pass, and a pass only publishes a change when it starts a
  // run (inside startRun), so passes settle instead of feeding each other.
  const dispatch = (companyId: BoardCompanyId, options?: { readonly onlyTaskId?: BoardTaskId }) =>
    dispatchLock
      .withPermits(1)(dispatchCompany(companyId, options))
      .pipe(
        Effect.catch((cause) => Effect.logWarning("Board dispatch failed", { companyId, cause })),
      );

  const startTask = Effect.fn("BoardService.startTask")(function* (id: BoardTaskId) {
    const current = yield* requireTask(id);
    const task = current.task;
    if (task.activeRunKind !== null) {
      return yield* boardError("An agent is already working on this task.");
    }
    if (task.status === "done") return yield* boardError("Move the task out of Done to rework it.");
    if (task.assignedToUser) {
      return yield* boardError("This task is yours. Assign an agent to have it start the work.");
    }
    if (task.status === "review" && task.reviewerAgentId === null) {
      return yield* boardError("Set a reviewer before starting the review.");
    }
    if (task.status !== "review" && task.assigneeAgentId === null) {
      return yield* boardError("Assign an agent before starting the task.");
    }
    if (task.status !== "review") {
      const tasks = (yield* store.listTasks(task.companyId)).map((stored) => stored.task);
      const waiting = boardTaskWaitingOn(task, tasks);
      if (waiting.length > 0) {
        return yield* boardError(
          `This task waits on ${quoted(waiting)}. Remove them from Waits on to start it now.`,
        );
      }
    }
    // Starting by hand explains a limit instead of quietly leaving the task waiting.
    const starter = yield* store.getAgent(
      (task.status === "review" ? task.reviewerAgentId : task.assigneeAgentId)!,
    );
    if (starter !== null) {
      const settings = yield* store.getSettings(task.companyId);
      const agents = yield* store.listAgents(task.companyId);
      const reason = limitReached(
        yield* monthlyUsage(task.companyId, settings, agents),
        settings,
        starter,
      );
      if (reason !== null) {
        return yield* boardError(`${reason} Raise it to start this task.`);
      }
    }
    if (task.status !== "review") {
      yield* updateTask({ id, status: "todo" }, { kind: "user" });
    }
    yield* dispatch(task.companyId, { onlyTaskId: id });
    return (yield* requireTask(id)).task;
  });

  /** Has a Review task's agent merge its approved work; settleRun moves it to Done after. */
  const mergeTask = Effect.fn("BoardService.mergeTask")(function* (id: BoardTaskId) {
    const stored = yield* requireTask(id);
    const { task } = stored;
    if (task.status !== "review") {
      return yield* boardError("Only a task in Review can be merged and finished.");
    }
    if (task.activeRunKind !== null) {
      return yield* boardError("An agent is already working on this task.");
    }
    const company = yield* requireCompany(task.companyId);
    const agents = yield* store.listAgents(company.id);
    const agent = agents.find((candidate) => candidate.id === task.assigneeAgentId);
    if (task.assignedToUser || agent === undefined) {
      return yield* boardError("Assign the task to an agent to have it merge the work.");
    }
    const settings = yield* store.getSettings(company.id);
    const reason = limitReached(yield* monthlyUsage(company.id, settings, agents), settings, agent);
    if (reason !== null)
      return yield* boardError(`${reason} Raise it to have ${agent.name} merge.`);
    const allTasks = (yield* store.listTasks(company.id)).map((entry) => entry.task);
    yield* startRun({ company, stored, kind: "merge", agent, agents, allTasks, settings });
    return (yield* requireTask(id)).task;
  });

  /** Settles a card when the agent's thread has gone idle without moving it. */
  const settleRun = Effect.fn("BoardService.settleRun")(function* (
    running: BoardStore.RunningRun,
    runStatus: OrchestrationV2Run["status"],
  ) {
    const { run } = running;
    const succeeded = runStatus === "completed";
    yield* store.endRun(
      run.id,
      succeeded ? "completed" : runStatus === "failed" ? "failed" : "cancelled",
    );
    const stored = yield* store.getTask(run.taskId);
    if (stored === null) return;
    const name = (yield* store.getAgent(run.agentId))?.name ?? "The agent";
    if (run.kind === "work" && stored.task.status === "in_progress") {
      const next: BoardTaskStatus = succeeded ? "review" : "blocked";
      yield* store.updateTask(stored.task.id, { status: next });
      yield* systemComment(
        stored.task.id,
        succeeded
          ? `${name} finished without moving the task; moved it to Review.`
          : `${name}'s run ended (${runStatus}); moved the task to Blocked.`,
      );
    } else if (run.kind === "review" && stored.task.status === "review") {
      yield* systemComment(
        stored.task.id,
        `${name} finished reviewing without a decision; waiting for a human.`,
      );
    } else if (run.kind === "merge" && stored.task.status === "review") {
      // An agent that cannot merge moves the task to Blocked itself, so one still in Review landed.
      if (succeeded) {
        yield* markLanded(stored.task, `${name} merged the approved work`);
      } else {
        yield* systemComment(
          stored.task.id,
          `${name}'s merge ended (${runStatus}); the task stays in Review.`,
        );
      }
    }
    // The published change starts the next pass; dispatching here would re-enter the lock.
    yield* notify(running.companyId);
  });

  const onRunUpdated = Effect.fn("BoardService.onRunUpdated")(function* (
    threadId: ThreadId,
    run: OrchestrationV2Run,
  ) {
    const running = yield* store.runForThread(threadId);
    // Running again moves a failed thread off the dashboard's list, however it was restarted.
    if (running?.run.status === "failed") return yield* notify(running.companyId);
    if (!ThreadManagementService.isTerminalRunStatus(run.status)) return;
    if (running === null || running.run.status !== "running") return;
    // A queued follow-up keeps the agent working; settle once the thread is idle.
    const shell = yield* threads.getThreadShell(threadId);
    if (shell !== null && shell.activeRunId !== null && shell.activeRunId !== run.id) return;
    yield* settleRun(running, run.status);
  });

  // Runs that ended while the server was down never produce a live event. Only runs left from
  // before this start count: one launched since may not have reached its thread yet.
  const leftoverRuns = yield* store.listRunningRuns();
  const settleLeftoverRun = Effect.fn("BoardService.settleLeftoverRun")(function* (
    leftover: BoardStore.RunningRun,
  ) {
    const running = yield* store.runForThread(leftover.run.threadId);
    if (running === null || running.run.id !== leftover.run.id) return;
    if (running.run.status !== "running") return;
    const shell = yield* threads.getThreadShell(running.run.threadId);
    if (shell !== null && shell.activeRunId !== null) return;
    yield* settleRun(running, shell?.status === "failed" ? "failed" : "completed");
  });
  const recoverRuns = Effect.fn("BoardService.recoverRuns")(function* () {
    for (const leftover of leftoverRuns) {
      yield* dispatchLock.withPermits(1)(settleLeftoverRun(leftover));
    }
    for (const companyId of yield* store.listCompanyIds()) yield* dispatch(companyId);
  });

  yield* forkParked(
    recoverRuns().pipe(
      Effect.catch((cause) => Effect.logWarning("Board run recovery failed", { cause })),
      Effect.andThen(
        Stream.runForEach(threads.streamDomainEvents, (event) => {
          switch (event.type) {
            case "run.updated":
              return dispatchLock
                .withPermits(1)(onRunUpdated(event.threadId, event.payload))
                .pipe(
                  Effect.catch((cause) =>
                    Effect.logWarning("Board could not settle a run", {
                      threadId: event.threadId,
                      cause,
                    }),
                  ),
                );
            case "thread.pull-request-link-updated":
              return onPullRequestUpdated(event.threadId, event.payload).pipe(
                Effect.catch((cause) =>
                  Effect.logWarning("Board could not sync a pull request", {
                    threadId: event.threadId,
                    cause,
                  }),
                ),
              );
            // Employees list only their unfinished threads.
            case "thread.settled":
            case "thread.unsettled":
            case "thread.archived":
            case "thread.unarchived":
            case "thread.deleted":
              return store.runForThread(event.threadId).pipe(
                Effect.flatMap((run) => (run === null ? Effect.void : notify(run.companyId))),
                Effect.catch((cause) =>
                  Effect.logWarning("Board could not refresh an employee's threads", {
                    threadId: event.threadId,
                    cause,
                  }),
                ),
              );
            default:
              return Effect.void;
          }
        }),
      ),
    ),
  );

  // Routines are checked every minute; a task created a little late is fine.
  yield* forkParked(
    runDueRoutines().pipe(
      Effect.catch((cause) => Effect.logWarning("Board routines failed", { cause })),
      Effect.repeat(Schedule.spaced("1 minute")),
    ),
  );

  // Card changes from people and agents can make work startable. Subscribing here, before the
  // service is returned, means no change published after construction is missed.
  const dispatchTriggers = yield* PubSub.subscribe(changes);
  yield* forkParked(
    Stream.runForEach(Stream.fromSubscription(dispatchTriggers), (companyId) =>
      companyId === null ? Effect.void : dispatch(companyId),
    ),
  );

  const runCommand: BoardService["Service"]["runCommand"] = (command, actor) => {
    switch (command.type) {
      case "company.create":
        return createCompany(command.company).pipe(Effect.map((company) => ({ company })));
      case "company.update":
        return updateCompany(command.company).pipe(Effect.map((company) => ({ company })));
      case "company.delete":
        return deleteCompany(command.id).pipe(Effect.as({}));
      case "company.clone":
        return cloneCompany(command.company).pipe(Effect.map((company) => ({ company })));
      case "company.export":
        return exportCompany(command.id, command.includeMemory).pipe(
          Effect.map((companyFile) => ({ companyFile })),
        );
      case "company.import":
        return importCompany(command.company);
      case "skill.upsert":
        return upsertSkill(command.skill).pipe(Effect.map((skill) => ({ skill })));
      case "skill.delete":
        return deleteSkill(command.id).pipe(Effect.as({}));
      case "agent.upsert":
        return upsertAgent(command.agent).pipe(Effect.map((agent) => ({ agent })));
      case "agent.delete":
        return deleteAgent(command.id).pipe(Effect.as({}));
      case "hire.decide":
        return decideHire(command.hire).pipe(
          Effect.map((agent) => (agent === null ? {} : { agent })),
        );
      case "skill.decide":
        return decideSkill(command.id, command.approve).pipe(
          Effect.map((agent) => (agent === null ? {} : { agent })),
        );
      case "task.create":
        return createTask(command.task, actor).pipe(Effect.map((task) => ({ task })));
      case "task.update":
        return updateTask(command.task, actor).pipe(Effect.map((task) => ({ task })));
      case "task.delete":
        return deleteTask(command.id).pipe(Effect.as({}));
      case "task.start":
        return startTask(command.id).pipe(Effect.map((task) => ({ task })));
      case "task.archive":
        return archiveTask(command.id, command.archived).pipe(Effect.map((task) => ({ task })));
      case "task.ship":
        return shipTask(command.id, command.method);
      case "task.merge":
        // Under the dispatch lock, so a pass can't start a review on the task at the same time.
        return dispatchLock
          .withPermits(1)(mergeTask(command.id))
          .pipe(Effect.map((task) => ({ task })));
      case "comment.add":
        return addComment(command.comment, actor).pipe(Effect.map((comment) => ({ comment })));
      case "link.add":
        return linkWork({ ...command.link, status: null }, actor).pipe(Effect.as({}));
      case "link.delete":
        return deleteWorkLink(command.id).pipe(Effect.as({}));
      case "settings.update":
        return updateSettings(command.settings).pipe(Effect.map((settings) => ({ settings })));
      case "routine.upsert":
        return saveRoutine(command.routine, actor).pipe(Effect.map((routine) => ({ routine })));
      case "routine.delete":
        return deleteRoutine(command.id).pipe(Effect.as({}));
      case "routine.run":
        return runRoutineNow(command.id).pipe(Effect.map((task) => ({ task })));
      case "routine.calls":
        return store
          .listRoutineCalls(command.id)
          .pipe(Effect.map((routineCalls) => ({ routineCalls })));
    }
  };

  return BoardService.of({
    snapshot,
    subscribe,
    taskDetail,
    subscribeTaskDetail,
    dashboard,
    companiesForProject,
    createTask,
    updateTask,
    addComment,
    linkWork,
    requestHire,
    requestSkill,
    skillCatalog,
    remember,
    rewriteMemory,
    searchCards,
    readSkill,
    runCommand,
    assignmentForThread,
    saveRoutine,
    triggerRoutineWebhook,
  });
});

export type { RoutineHookResult } from "./boardRoutineHook.ts";

export const layer = Layer.effect(BoardService, make);
