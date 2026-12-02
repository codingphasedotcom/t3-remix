import type {
  BoardAgent,
  BoardAgentId,
  BoardAgentThread,
  BoardCompanyId,
  BoardDashboard,
  BoardDepartmentId,
  BoardHireId,
  BoardOpenWorktree,
  BoardRunKind,
  BoardRunStats,
  BoardRunStatus,
  BoardSnapshot,
  BoardTask,
  BoardTaskId,
  ModelSelection,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import { ProviderInstanceId } from "@t3tools/contracts";

import { EMPTY_RUN_STATS } from "./dashboard.logic";

/** Made-up companies for the dev theme preview, so the dashboard renders without a server. */
export type PreviewScenario = "busy" | "loading" | "failed" | "new";

export const PREVIEW_SCENARIOS: ReadonlyArray<{
  readonly id: PreviewScenario;
  readonly label: string;
}> = [
  { id: "busy", label: "Busy company" },
  { id: "loading", label: "Loading" },
  { id: "failed", label: "Run history failed" },
  { id: "new", label: "New company" },
];

export interface PreviewBoard {
  readonly snapshot: BoardSnapshot;
  readonly dashboard: BoardDashboard | null;
  readonly worktrees: ReadonlyArray<BoardOpenWorktree>;
  readonly error: string | null;
}

const MINUTE_MS = 60_000;
const companyId = "preview-company" as BoardCompanyId;
const projectId = "preview-project" as ProjectId;
const executive = "executive" as BoardDepartmentId;
const engineering = "engineering" as BoardDepartmentId;
const design = "design" as BoardDepartmentId;
const research = "research" as BoardDepartmentId;

const claude = (model: string): ModelSelection => ({
  instanceId: ProviderInstanceId.make("claude"),
  model,
});
const codex = (model: string): ModelSelection => ({
  instanceId: ProviderInstanceId.make("codex"),
  model,
});

interface AgentPlan {
  readonly id: string;
  readonly name: string;
  readonly title: string;
  readonly departmentId: BoardDepartmentId;
  readonly reportsTo: string | null;
  readonly model: ModelSelection;
  readonly paused?: boolean;
  /** All-time runs, and how they ended. Completed is what is left. */
  readonly runs: number;
  readonly reviews: number;
  readonly failed: number;
  readonly cancelled: number;
  readonly running: number;
  readonly avgRunMinutes: number;
  /** Millions of tokens. */
  readonly input: number;
  readonly cachedInput: number;
  readonly output: number;
  readonly lastRunMinutesAgo: number;
  readonly approved: number;
  readonly sentBack: number;
}

const AGENTS: ReadonlyArray<AgentPlan> = [
  // Rafa's and Kit's review records trip the "cheaper" and "stronger" model advice.
  {
    id: "nova",
    name: "Nova",
    title: "",
    departmentId: executive,
    reportsTo: null,
    model: claude("claude-opus-5-5"),
    runs: 14,
    reviews: 6,
    failed: 0,
    cancelled: 1,
    running: 0,
    avgRunMinutes: 6,
    input: 3.1,
    cachedInput: 2.2,
    output: 0.4,
    lastRunMinutesAgo: 360,
    approved: 2,
    sentBack: 0,
  },
  {
    id: "rafa",
    name: "Rafa",
    title: "Staff engineer",
    departmentId: engineering,
    reportsTo: "nova",
    model: claude("claude-sonnet-5-5"),
    runs: 38,
    reviews: 12,
    failed: 2,
    cancelled: 1,
    running: 2,
    avgRunMinutes: 14,
    input: 9.8,
    cachedInput: 7.1,
    output: 1.3,
    lastRunMinutesAgo: 4,
    approved: 14,
    sentBack: 1,
  },
  {
    id: "kit",
    name: "Kit",
    title: "Engineer",
    departmentId: engineering,
    reportsTo: "rafa",
    model: codex("gpt-5.5"),
    runs: 27,
    reviews: 0,
    failed: 6,
    cancelled: 2,
    running: 0,
    avgRunMinutes: 22,
    input: 7.2,
    cachedInput: 4,
    output: 1.1,
    lastRunMinutesAgo: 70,
    approved: 3,
    sentBack: 4,
  },
  {
    id: "juno",
    name: "Juno",
    title: "Engineer",
    departmentId: engineering,
    reportsTo: "rafa",
    model: claude("claude-sonnet-5-5"),
    paused: true,
    runs: 9,
    reviews: 0,
    failed: 1,
    cancelled: 2,
    running: 0,
    avgRunMinutes: 11,
    input: 1.9,
    cachedInput: 1.2,
    output: 0.3,
    lastRunMinutesAgo: 2_880,
    approved: 4,
    sentBack: 1,
  },
  {
    id: "sol",
    name: "Sol",
    title: "Product designer",
    departmentId: design,
    reportsTo: "nova",
    model: claude("claude-sonnet-5-5"),
    runs: 16,
    reviews: 0,
    failed: 0,
    cancelled: 0,
    running: 0,
    avgRunMinutes: 9,
    input: 3.3,
    cachedInput: 2.5,
    output: 0.6,
    lastRunMinutesAgo: 180,
    approved: 6,
    sentBack: 2,
  },
  {
    id: "wren",
    name: "Wren",
    title: "Researcher",
    departmentId: research,
    reportsTo: "nova",
    model: claude("claude-haiku-5-5"),
    runs: 6,
    reviews: 0,
    failed: 1,
    cancelled: 0,
    running: 1,
    avgRunMinutes: 18,
    input: 1.4,
    cachedInput: 0.6,
    output: 0.2,
    lastRunMinutesAgo: 20,
    approved: 0,
    sentBack: 0,
  },
];

interface TaskPlan {
  readonly id: string;
  readonly title: string;
  readonly status: BoardTask["status"];
  readonly assignee: string | null;
  readonly updatedMinutesAgo: number;
  readonly forYou?: boolean;
  readonly reviewer?: string;
  readonly parent?: string;
  readonly waitsOn?: string;
  readonly activeRun?: BoardRunKind;
  readonly worktree?: string;
  readonly comments?: number;
}

const TASKS: ReadonlyArray<TaskPlan> = [
  {
    id: "billing",
    title: "Add dark mode to the billing page",
    status: "in_progress",
    assignee: "rafa",
    updatedMinutesAgo: 4,
    activeRun: "work",
    worktree: "billing",
    comments: 3,
  },
  {
    id: "search",
    title: "Speed up search indexing",
    status: "review",
    assignee: "kit",
    reviewer: "rafa",
    updatedMinutesAgo: 12,
    activeRun: "review",
    comments: 5,
  },
  {
    id: "pricing-research",
    title: "Compare competitor pricing pages",
    status: "in_progress",
    assignee: "wren",
    updatedMinutesAgo: 20,
    activeRun: "work",
  },
  {
    id: "settings",
    title: "Move settings to the new schema",
    status: "in_progress",
    assignee: "kit",
    updatedMinutesAgo: 40,
    worktree: "settings",
  },
  {
    id: "settings-theme",
    title: "Carry theme preferences across",
    status: "todo",
    assignee: "kit",
    parent: "settings",
    updatedMinutesAgo: 50,
  },
  {
    id: "payments",
    title: "Upgrade the payments SDK",
    status: "blocked",
    assignee: "kit",
    updatedMinutesAgo: 70,
    comments: 2,
  },
  {
    id: "announce-pricing",
    title: "Announce the new pricing",
    status: "todo",
    assignee: "sol",
    waitsOn: "pricing-research",
    updatedMinutesAgo: 90,
  },
  {
    id: "flaky",
    title: "Fix the flaky export test",
    status: "todo",
    assignee: null,
    updatedMinutesAgo: 120,
  },
  {
    id: "empty-inbox",
    title: "Design the empty inbox state",
    status: "review",
    assignee: "sol",
    updatedMinutesAgo: 180,
    comments: 1,
  },
  {
    id: "roadmap",
    title: "Approve the Q1 roadmap",
    status: "todo",
    assignee: null,
    forYou: true,
    updatedMinutesAgo: 300,
  },
  {
    id: "bundle",
    title: "Audit the bundle size",
    status: "backlog",
    assignee: null,
    updatedMinutesAgo: 1_440,
  },
  {
    id: "translate",
    title: "Translate the dashboard",
    status: "backlog",
    assignee: null,
    updatedMinutesAgo: 2_880,
  },
  {
    id: "pricing",
    title: "Ship the pricing page",
    status: "done",
    assignee: "rafa",
    updatedMinutesAgo: 1_500,
    worktree: "pricing",
  },
  {
    id: "pricing-copy",
    title: "Write the pricing page copy",
    status: "done",
    assignee: "sol",
    parent: "pricing",
    updatedMinutesAgo: 1_560,
  },
  {
    id: "onboarding",
    title: "Research onboarding drop-off",
    status: "done",
    assignee: "wren",
    updatedMinutesAgo: 2_900,
  },
  {
    id: "release",
    title: "Cut the 0.2 release",
    status: "done",
    assignee: "rafa",
    updatedMinutesAgo: 4_300,
  },
];

const THREADS: ReadonlyArray<{
  readonly agent: string;
  readonly task: string;
  readonly kind: BoardRunKind;
  readonly status: BoardRunStatus;
  readonly startedMinutesAgo: number;
}> = [
  { agent: "rafa", task: "billing", kind: "work", status: "running", startedMinutesAgo: 4 },
  { agent: "rafa", task: "search", kind: "review", status: "running", startedMinutesAgo: 12 },
  {
    agent: "wren",
    task: "pricing-research",
    kind: "work",
    status: "running",
    startedMinutesAgo: 20,
  },
  { agent: "kit", task: "payments", kind: "work", status: "failed", startedMinutesAgo: 70 },
  { agent: "sol", task: "empty-inbox", kind: "work", status: "completed", startedMinutesAgo: 180 },
  { agent: "nova", task: "settings", kind: "reply", status: "completed", startedMinutesAgo: 360 },
  { agent: "rafa", task: "pricing", kind: "merge", status: "completed", startedMinutesAgo: 1_500 },
  { agent: "juno", task: "bundle", kind: "work", status: "cancelled", startedMinutesAgo: 2_880 },
];

/** Runs, tasks finished, and millions of tokens for each of the last 14 days, oldest first. */
const DAYS: ReadonlyArray<readonly [runs: number, finished: number, tokens: number]> = [
  [6, 1, 1.2],
  [9, 2, 2.1],
  [4, 1, 0.8],
  [0, 0, 0],
  [3, 0, 0.5],
  [11, 3, 2.9],
  [14, 4, 3.6],
  [8, 2, 1.9],
  [12, 3, 3.1],
  [7, 1, 1.6],
  [2, 0, 0.3],
  [10, 2, 2.4],
  [15, 5, 4.2],
  [9, 2, 2],
];

const million = (value: number) => Math.round(value * 1_000_000);

function addStats(left: BoardRunStats, right: BoardRunStats): BoardRunStats {
  return {
    runs: left.runs + right.runs,
    reviews: left.reviews + right.reviews,
    completed: left.completed + right.completed,
    failed: left.failed + right.failed,
    cancelled: left.cancelled + right.cancelled,
    running: left.running + right.running,
    finishedRunMs: left.finishedRunMs + right.finishedRunMs,
    tokens: {
      input: left.tokens.input + right.tokens.input,
      cachedInput: left.tokens.cachedInput + right.tokens.cachedInput,
      output: left.tokens.output + right.tokens.output,
    },
    lastRunAt:
      left.lastRunAt === null || (right.lastRunAt !== null && right.lastRunAt > left.lastRunAt)
        ? right.lastRunAt
        : left.lastRunAt,
  };
}

/** Today and the 13 days before it, as YYYY-MM-DD in the browser's time zone. */
function lastFourteenDays(now: Date): ReadonlyArray<string> {
  const pad = (value: number) => String(value).padStart(2, "0");
  return Array.from({ length: 14 }, (_, index) => {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (13 - index));
    return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
  });
}

export function previewBoard(scenario: PreviewScenario, now: Date): PreviewBoard {
  const ago = (minutes: number) => new Date(now.getTime() - minutes * MINUTE_MS).toISOString();
  const created = ago(60 * 24 * 40);
  const agentId = (id: string) => `preview-${id}` as BoardAgentId;
  const taskId = (id: string) => `preview-${id}` as BoardTaskId;
  const threadId = (agent: string, task: string) => `preview-${agent}-${task}` as ThreadId;
  const fresh = scenario === "new";
  const agentPlans = fresh ? AGENTS.slice(0, 1) : AGENTS;

  const agents = agentPlans.map((plan): BoardAgent => ({
    id: agentId(plan.id),
    companyId,
    name: plan.name,
    title: plan.title,
    avatar: "",
    departmentId: plan.departmentId,
    reportsToAgentId: plan.reportsTo === null ? null : agentId(plan.reportsTo),
    skillIds: [],
    instructions: "",
    memory: "",
    modelSelection: plan.model,
    runtimeMode: "full-access",
    paused: plan.paused ?? false,
    monthlyTokenLimit: null,
    createdAt: created,
    updatedAt: created,
  }));

  const tasks = (fresh ? [] : TASKS).map((plan): BoardTask => ({
    id: taskId(plan.id),
    companyId,
    projectId,
    title: plan.title,
    description: "",
    status: plan.status,
    position: 1,
    assigneeAgentId: plan.assignee === null ? null : agentId(plan.assignee),
    assignedToUser: plan.forYou ?? false,
    reviewerAgentId: plan.reviewer === undefined ? null : agentId(plan.reviewer),
    parentTaskId: plan.parent === undefined ? null : taskId(plan.parent),
    waitsOnTaskIds: plan.waitsOn === undefined ? [] : [taskId(plan.waitsOn)],
    threadId: null,
    worktreePath: plan.worktree === undefined ? null : `/work/${plan.worktree}`,
    activeRunKind: plan.activeRun ?? null,
    createdByAgentId: null,
    commentCount: plan.comments ?? 0,
    archivedAt: null,
    createdAt: created,
    updatedAt: ago(plan.updatedMinutesAgo),
  }));

  const threads = (fresh ? [] : THREADS).map((plan): BoardAgentThread => ({
    threadId: threadId(plan.agent, plan.task),
    agentId: agentId(plan.agent),
    taskId: taskId(plan.task),
    kind: plan.kind,
    status: plan.status,
    startedAt: ago(plan.startedMinutesAgo),
  }));

  const statsOf = (plan: AgentPlan): BoardRunStats => {
    if (fresh) return EMPTY_RUN_STATS;
    const ended = plan.runs - plan.running;
    return {
      runs: plan.runs,
      reviews: plan.reviews,
      completed: ended - plan.failed - plan.cancelled,
      failed: plan.failed,
      cancelled: plan.cancelled,
      running: plan.running,
      finishedRunMs: ended * plan.avgRunMinutes * MINUTE_MS,
      tokens: {
        input: million(plan.input),
        cachedInput: million(plan.cachedInput),
        output: million(plan.output),
      },
      lastRunAt: ago(plan.lastRunMinutesAgo),
    };
  };

  const models = new Map<string, BoardDashboard["models"][number]>();
  for (const plan of fresh ? [] : agentPlans) {
    const key = `${plan.model.instanceId}:${plan.model.model}`;
    const entry = models.get(key);
    models.set(key, {
      modelSelection: plan.model,
      agentIds: [...(entry?.agentIds ?? []), agentId(plan.id)],
      stats: addStats(entry?.stats ?? EMPTY_RUN_STATS, statsOf(plan)),
    });
  }

  const dashboard: BoardDashboard = {
    companyId,
    totals: agentPlans.map(statsOf).reduce(addStats, EMPTY_RUN_STATS),
    agents: agentPlans.map((plan) => ({
      agentId: agentId(plan.id),
      stats: statsOf(plan),
      reviews: fresh
        ? { approved: 0, sentBack: 0 }
        : { approved: plan.approved, sentBack: plan.sentBack },
    })),
    models: [...models.values()].toSorted((left, right) => right.stats.runs - left.stats.runs),
    days: lastFourteenDays(now).map((day, index) => {
      const [runs, tasksFinished, tokens] = fresh ? [0, 0, 0] : (DAYS[index] ?? [0, 0, 0]);
      return { day, runs, tasksFinished, tokens: million(tokens) };
    }),
    medianCycleMs: fresh ? null : 330 * MINUTE_MS,
  };

  const snapshot: BoardSnapshot = {
    companies: [],
    company: {
      id: companyId,
      name: fresh ? "Day One Studio" : "Paper Plane Labs",
      mission: "Make small tools people love",
      departments: [
        { id: executive, name: "Executive" },
        { id: engineering, name: "Engineering" },
        { id: design, name: "Design" },
        { id: research, name: "Research" },
      ],
      memory: "",
      projectId,
      ceoAgentId: agentId("nova"),
      createdAt: created,
      updatedAt: created,
    },
    settings: {
      companyId,
      autoDispatch: true,
      maxConcurrentRuns: 3,
      useWorktrees: true,
      baseRef: "main",
      monthlyTokenLimit: fresh ? null : 40_000_000,
    },
    agents,
    skills: [],
    hires: fresh
      ? []
      : [
          {
            id: "preview-hire" as BoardHireId,
            companyId,
            requestedByAgentId: agentId("rafa"),
            name: "Ives",
            title: "QA engineer",
            departmentId: engineering,
            reportsToAgentId: agentId("rafa"),
            reportsToHireId: null,
            skillIds: [],
            instructions: "",
            reason: "Reviews are piling up.",
            status: "pending",
            createdAt: ago(90),
          },
        ],
    tasks,
    threads,
    routines: [],
    usage: fresh
      ? null
      : {
          monthStart: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString(),
          companyTokens: 34_600_000,
          agents: [],
        },
  };

  const worktrees: ReadonlyArray<BoardOpenWorktree> = fresh
    ? []
    : [
        { worktreePath: "/work/billing", taskIds: [taskId("billing")] },
        { worktreePath: "/work/settings", taskIds: [taskId("settings"), taskId("settings-theme")] },
        { worktreePath: "/work/pricing", taskIds: [taskId("pricing"), taskId("pricing-copy")] },
      ];

  switch (scenario) {
    case "loading":
      return { snapshot, dashboard: null, worktrees: [], error: null };
    case "failed":
      return { snapshot, dashboard: null, worktrees: [], error: "The server stopped answering." };
    default:
      return { snapshot, dashboard, worktrees, error: null };
  }
}
