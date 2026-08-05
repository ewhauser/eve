import { createHash } from "node:crypto";
import type { ModelMessage } from "ai";

import { buildCallbackContext } from "#context/build-callback-context.js";
import type { AlsContext } from "#context/container.js";
import {
  LiveStepMemoryToolsKey,
  TurnMemoryStateKey,
  type DurableMemorySlotState,
  type DurableTurnMemoryState,
} from "#context/keys.js";
import { lowerMemoryTools } from "#context/memory-tools.js";
import { createLogger } from "#internal/logging.js";
import type {
  MemoryProviderContext,
  MemoryScope,
  MemoryTurnPreparedEvent,
} from "#public/memory/index.js";
import type { MessageStreamEvent } from "#protocol/message.js";
import type { ResolvedMemoryDefinition } from "#runtime/types.js";
import { toErrorMessage } from "#shared/errors.js";

const log = createLogger("memory");
const fallbackAbortSignal = new AbortController().signal;

interface MemoryIdentity {
  readonly agentId: string;
  readonly nodeId: string;
}

/** Dispatches stream-backed memory lifecycle boundaries for the active turn. */
export async function dispatchMemoryLifecycleEvent(input: {
  readonly abortSignal?: AbortSignal;
  readonly ctx: AlsContext;
  readonly event: MessageStreamEvent;
  readonly identity: MemoryIdentity;
  readonly memories: readonly ResolvedMemoryDefinition[];
  readonly messages: readonly ModelMessage[];
}): Promise<void> {
  if (input.memories.length === 0) return;

  switch (input.event.type) {
    case "turn.started":
      input.ctx.set(
        TurnMemoryStateKey,
        resolveTurnState({
          ctx: input.ctx,
          identity: input.identity,
          memories: input.memories,
          sequence: input.event.data.sequence,
          turnId: input.event.data.turnId,
        }),
      );
      return;
    case "input.requested": {
      const state = input.ctx.get(TurnMemoryStateKey);
      if (state !== undefined) {
        input.ctx.set(TurnMemoryStateKey, { ...state, deferred: true });
      }
      return;
    }
    case "compaction.requested": {
      const state = ensureTurnState(input, input.event.data.sequence, input.event.data.turnId);
      await dispatchProviderEvent({ ...input, state, eventName: "compaction.requested" });
      return;
    }
    case "compaction.completed": {
      const state = ensureTurnState(input, input.event.data.sequence, input.event.data.turnId);
      await dispatchSettledProviderEvent({ ...input, state, eventName: "compaction.completed" });
      return;
    }
    case "step.started":
      await resolveStepTools({ ...input, event: input.event });
      return;
    case "turn.completed": {
      const state = input.ctx.get(TurnMemoryStateKey);
      if (state === undefined || state.deferred) return;
      await dispatchSettledProviderEvent({ ...input, state, eventName: "turn.completed" });
      return;
    }
    default:
      return;
  }
}

/** Resolves turn context and durable turn-scoped tools exactly once. */
export async function prepareMemoryTurn(input: {
  readonly abortSignal?: AbortSignal;
  readonly ctx: AlsContext;
  readonly memories: readonly ResolvedMemoryDefinition[];
  readonly messages: readonly ModelMessage[];
}): Promise<readonly string[]> {
  const state = input.ctx.get(TurnMemoryStateKey);
  if (state === undefined) return [];
  if (state.prepared) {
    return state.slots.flatMap((slot) => (slot.context === undefined ? [] : [slot.context]));
  }

  const event: MemoryTurnPreparedEvent = {
    data: { sequence: state.sequence, turnId: state.turnId },
    type: "turn.prepared",
  };
  const nextSlots: DurableMemorySlotState[] = [];

  for (const slotState of state.slots) {
    const memory = requireMemory(input.memories, slotState.slot);
    const context = createProviderContext({ ...input, slotState });
    const prepared = await memory.provider.events?.["turn.prepared"]?.(event, context);
    const contextText = normalizePreparedContext(memory.slot, prepared);
    const tools = await memory.provider.tools?.["turn.prepared"]?.(event, context);
    const metadata =
      tools === null || tools === undefined
        ? []
        : lowerMemoryTools({ durable: true, slot: memory.slot, tools }).metadata;

    nextSlots.push({
      context: contextText,
      scope: slotState.scope,
      slot: slotState.slot,
      tools: metadata,
    });
  }

  input.ctx.set(TurnMemoryStateKey, { ...state, prepared: true, slots: nextSlots });
  return nextSlots.flatMap((slot) => (slot.context === undefined ? [] : [slot.context]));
}

function resolveTurnState(input: {
  readonly ctx: AlsContext;
  readonly identity: MemoryIdentity;
  readonly memories: readonly ResolvedMemoryDefinition[];
  readonly sequence: number;
  readonly turnId: string;
}): DurableTurnMemoryState {
  const callbackContext = buildCallbackContext();
  const slots: DurableMemorySlotState[] = [];

  for (const memory of input.memories) {
    const parts = memory.scope(callbackContext);
    if (parts === null) continue;
    validateScopeParts(memory.slot, parts);
    slots.push({
      scope: createScope(input.identity, memory.slot, parts),
      slot: memory.slot,
      tools: [],
    });
  }

  return {
    deferred: false,
    prepared: false,
    sequence: input.sequence,
    slots,
    turnId: input.turnId,
  };
}

function ensureTurnState(
  input: {
    readonly ctx: AlsContext;
    readonly identity: MemoryIdentity;
    readonly memories: readonly ResolvedMemoryDefinition[];
  },
  sequence: number,
  turnId: string,
): DurableTurnMemoryState {
  const existing = input.ctx.get(TurnMemoryStateKey);
  if (existing !== undefined) return existing;
  const state = resolveTurnState({ ...input, sequence, turnId });
  input.ctx.set(TurnMemoryStateKey, state);
  return state;
}

async function resolveStepTools(input: {
  readonly abortSignal?: AbortSignal;
  readonly ctx: AlsContext;
  readonly event: Extract<MessageStreamEvent, { type: "step.started" }>;
  readonly memories: readonly ResolvedMemoryDefinition[];
  readonly messages: readonly ModelMessage[];
}): Promise<void> {
  const state = input.ctx.get(TurnMemoryStateKey);
  if (state === undefined) return;

  const overriddenSlots: string[] = [];
  const tools = [];
  for (const slotState of state.slots) {
    const memory = requireMemory(input.memories, slotState.slot);
    const resolver = memory.provider.tools?.["step.started"];
    if (resolver === undefined) continue;
    overriddenSlots.push(memory.slot);
    const resolved = await resolver(input.event, createProviderContext({ ...input, slotState }));
    if (resolved !== null && resolved !== undefined) {
      tools.push(...lowerMemoryTools({ durable: false, slot: memory.slot, tools: resolved }).live);
    }
  }
  input.ctx.setVirtualContext(LiveStepMemoryToolsKey, { overriddenSlots, tools });
}

async function dispatchProviderEvent(input: {
  readonly abortSignal?: AbortSignal;
  readonly event: MessageStreamEvent;
  readonly eventName: "compaction.requested";
  readonly memories: readonly ResolvedMemoryDefinition[];
  readonly messages: readonly ModelMessage[];
  readonly state: DurableTurnMemoryState;
}): Promise<void> {
  for (const slotState of input.state.slots) {
    const memory = requireMemory(input.memories, slotState.slot);
    const handler = memory.provider.events?.[input.eventName];
    if (handler !== undefined) {
      await handler(
        input.event as Extract<MessageStreamEvent, { type: "compaction.requested" }>,
        createProviderContext({ ...input, slotState }),
      );
    }
  }
}

async function dispatchSettledProviderEvent(input: {
  readonly abortSignal?: AbortSignal;
  readonly event: MessageStreamEvent;
  readonly eventName: "compaction.completed" | "turn.completed";
  readonly memories: readonly ResolvedMemoryDefinition[];
  readonly messages: readonly ModelMessage[];
  readonly state: DurableTurnMemoryState;
}): Promise<void> {
  for (const slotState of input.state.slots) {
    const memory = requireMemory(input.memories, slotState.slot);
    const handler = memory.provider.events?.[input.eventName];
    if (handler === undefined) continue;
    try {
      await (handler as (event: MessageStreamEvent, context: MemoryProviderContext) => unknown)(
        input.event,
        createProviderContext({ ...input, slotState }),
      );
    } catch (error) {
      log.error(`Memory provider ${input.eventName} handler failed after settlement.`, {
        error: toErrorMessage(error),
        slot: memory.slot,
      });
    }
  }
}

function createProviderContext(input: {
  readonly abortSignal?: AbortSignal;
  readonly messages: readonly ModelMessage[];
  readonly slotState: DurableMemorySlotState;
}): MemoryProviderContext {
  return {
    ...buildCallbackContext(),
    abortSignal: input.abortSignal ?? fallbackAbortSignal,
    memory: {
      scope: input.slotState.scope,
      slot: input.slotState.slot,
    },
    messages: [...input.messages],
  };
}

function createScope(
  identity: MemoryIdentity,
  slot: string,
  parts: readonly string[],
): MemoryScope {
  const environment =
    process.env.VERCEL_TARGET_ENV ??
    process.env.VERCEL_ENV ??
    process.env.NODE_ENV ??
    "development";
  const digest = createHash("sha256")
    .update(
      JSON.stringify([
        "eve-memory-v1",
        identity.agentId,
        environment,
        identity.nodeId,
        slot,
        parts,
      ]),
    )
    .digest("base64url");
  return { key: `mem_${digest}`, parts: [...parts] };
}

function validateScopeParts(slot: string, parts: readonly string[]): void {
  if (!Array.isArray(parts)) {
    throw new TypeError(`Memory scope "${slot}" must return an array of strings or null.`);
  }
  for (const part of parts) {
    if (typeof part !== "string" || part.length === 0) {
      throw new TypeError(`Memory scope "${slot}" returned an empty or non-string scope part.`);
    }
  }
}

function normalizePreparedContext(
  slot: string,
  value: { readonly context?: string } | null | undefined,
): string | undefined {
  if (value === null || value === undefined || value.context === undefined) return undefined;
  if (typeof value.context !== "string") {
    throw new TypeError(`Memory provider "${slot}" returned a non-string prepared context.`);
  }
  const context = value.context.trim();
  return context.length === 0 ? undefined : context;
}

function requireMemory(
  memories: readonly ResolvedMemoryDefinition[],
  slot: string,
): ResolvedMemoryDefinition {
  const memory = memories.find((candidate) => candidate.slot === slot);
  if (memory === undefined) {
    throw new Error(`Memory slot "${slot}" is unavailable in the active runtime revision.`);
  }
  return memory;
}
