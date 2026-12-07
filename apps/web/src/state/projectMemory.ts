import { WS_METHODS } from "@t3tools/contracts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "@t3tools/client-runtime/state/runtime";

import { connectionAtomRuntime } from "../connection/runtime";

export const projectMemoryLive = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "environment-data:project-memory:live",
  tag: WS_METHODS.projectMemorySubscribe,
});

export const projectMemorySearch = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:project-memory:search",
  tag: WS_METHODS.projectMemorySearch,
  // Agents archive notes while the list is open.
  refreshTrigger: ({ environmentId, input }) =>
    projectMemoryLive({ environmentId, input: { projectId: input.projectId } }),
});

export const projectMemoryCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:project-memory:command",
  tag: WS_METHODS.projectMemoryCommand,
});
