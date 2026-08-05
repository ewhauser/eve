import { randomUUID } from "node:crypto";

import type { AlsContext } from "#context/container.js";
import { replayDurableTools } from "#context/build-dynamic-tools.js";
import {
  LiveStepMemoryToolsKey,
  TurnMemoryStateKey,
  type DurableDynamicToolMetadata,
} from "#context/keys.js";
import { createToolExecuteWithAuth } from "#execution/tool-auth.js";
import type { HarnessToolDefinition } from "#harness/execute-tool.js";
import type { ApprovalContext } from "#public/definitions/approval.js";
import type { MemoryProviderToolSet } from "#public/memory/index.js";
import { isBrandedToolEntry, type DynamicToolEntry } from "#shared/dynamic-tool-definition.js";
import {
  serializeInputSchema,
  serializeOutputSchema,
  toInputSchema,
  toOutputSchema,
} from "#shared/tool-schema.js";

interface LoweredMemoryTools {
  readonly live: readonly HarnessToolDefinition[];
  readonly metadata: readonly DurableDynamicToolMetadata[];
}

type TransformedMemoryToolEntry = DynamicToolEntry & {
  readonly __closureVars?: Record<string, unknown>;
  readonly __executeStepFn?: Function & { readonly stepId?: string };
};

/** Validates, qualifies, and lowers a provider tool set for one memory slot. */
export function lowerMemoryTools(input: {
  readonly slot: string;
  readonly tools: MemoryProviderToolSet;
  readonly durable: boolean;
}): LoweredMemoryTools {
  const live: HarnessToolDefinition[] = [];
  const metadata: DurableDynamicToolMetadata[] = [];

  for (const [entryKey, candidate] of Object.entries(input.tools)) {
    if (!isBrandedToolEntry(candidate)) {
      throw new Error(
        `Memory provider tool "${input.slot}__${entryKey}" must be created by defineTool().`,
      );
    }
    const entry = candidate as DynamicToolEntry;
    const name = `${input.slot}__${entryKey}`;
    if (!/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(name)) {
      throw new Error(
        `Memory provider tool "${name}" is invalid after slot qualification. ` +
          "Qualified tool names must start with a letter and contain at most 64 letters, numbers, underscores, or hyphens.",
      );
    }
    live.push(toHarnessToolDefinition(name, entry));
    if (input.durable) {
      metadata.push(toDurableMetadata({ entry, entryKey, name, slot: input.slot }));
    }
  }

  return { live, metadata };
}

/** Builds turn tools with any current step-owned slot overrides applied. */
export function buildMemoryTools(ctx: AlsContext): readonly HarnessToolDefinition[] {
  const state = ctx.get(TurnMemoryStateKey);
  if (state === undefined || !state.prepared) return [];

  const step = ctx.get(LiveStepMemoryToolsKey);
  const overridden = new Set(step?.overriddenSlots ?? []);
  const turnMetadata = state.slots
    .filter((slot) => !overridden.has(slot.slot))
    .flatMap((slot) => slot.tools);

  return [...(step?.tools ?? []), ...replayDurableTools(turnMetadata, { missing: "throw" })];
}

function toHarnessToolDefinition(name: string, entry: DynamicToolEntry): HarnessToolDefinition {
  return {
    approval: entry.approval,
    description: entry.description,
    execute: createToolExecuteWithAuth({
      scope: name,
      execute: (value, context) =>
        entry.execute(
          value as Record<string, unknown>,
          context as Parameters<typeof entry.execute>[1],
        ),
    }),
    inputSchema: toInputSchema(entry.inputSchema),
    name,
    outputSchema: toOutputSchema(entry.outputSchema),
    ...(entry.toModelOutput === undefined
      ? {}
      : { toModelOutput: entry.toModelOutput as (output: unknown) => unknown }),
  };
}

function toDurableMetadata(input: {
  readonly entry: DynamicToolEntry;
  readonly entryKey: string;
  readonly name: string;
  readonly slot: string;
}): DurableDynamicToolMetadata {
  const executeStep = readStepFunction(input.entry, "__executeStepFn");
  const closureVars = readClosureVars(input.entry);
  const syntheticStepPrefix = `eve:memory-tool:${input.slot}:${input.entryKey}:${randomUUID()}`;
  let executeStepFnName = executeStep?.stepId;
  let serializedClosureVars = closureVars === undefined ? undefined : safeSerialize(closureVars);

  if (executeStepFnName === undefined) {
    executeStepFnName = `${syntheticStepPrefix}:execute`;
    const execute = input.entry.execute.bind(input.entry);
    registerStepFunction(executeStepFnName, (_vars: unknown, value: unknown, context: unknown) =>
      execute(
        value as Record<string, unknown>,
        context as Parameters<typeof input.entry.execute>[1],
      ),
    );
    serializedClosureVars = {};
  }

  let approvalStepFnName: string | undefined;
  if (input.entry.approval !== undefined) {
    approvalStepFnName = `${syntheticStepPrefix}:approval`;
    const approval = input.entry.approval.bind(input.entry);
    registerStepFunction(approvalStepFnName, (_vars: unknown, context: unknown) =>
      approval(context as ApprovalContext),
    );
  }

  let toModelOutputStepFnName: string | undefined;
  if (input.entry.toModelOutput !== undefined) {
    toModelOutputStepFnName = `${syntheticStepPrefix}:model-output`;
    const toModelOutput = input.entry.toModelOutput.bind(input.entry);
    registerStepFunction(toModelOutputStepFnName, (_vars: unknown, output: unknown) =>
      toModelOutput(output),
    );
  }

  return {
    approvalStepFnName,
    closureVars: serializedClosureVars,
    description: input.entry.description,
    entryKey: input.entryKey,
    executeStepFnName,
    inputSchema: serializeInputSchema(input.entry.inputSchema),
    name: input.name,
    outputSchema: serializeOutputSchema(input.entry.outputSchema),
    resolverSlug: input.slot,
    toModelOutputStepFnName,
  };
}

function readStepFunction(
  entry: DynamicToolEntry,
  key: "__executeStepFn",
): (Function & { readonly stepId?: string }) | undefined {
  return key in entry ? (entry as TransformedMemoryToolEntry)[key] : undefined;
}

function readClosureVars(entry: DynamicToolEntry): Record<string, unknown> | undefined {
  return "__closureVars" in entry ? (entry as TransformedMemoryToolEntry).__closureVars : undefined;
}

function safeSerialize(value: Record<string, unknown>): Record<string, unknown> {
  try {
    return JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function registerStepFunction(stepId: string, fn: Function): void {
  const key = Symbol.for("@workflow/core//registeredSteps");
  const global = globalThis as Record<symbol, Map<string, Function> | undefined>;
  const registry = global[key] ?? new Map<string, Function>();
  global[key] = registry;
  registry.set(stepId, fn);
}
