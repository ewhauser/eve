import type { CompiledMemoryDefinition } from "#compiler/manifest.js";
import type { CompiledModuleMap } from "#compiler/module-map.js";
import { expectFunction, expectObjectRecord } from "#internal/authored-module.js";
import { isMemoryDefinition } from "#public/memory/index.js";
import { loadResolvedModuleExport, ResolveAgentError } from "#runtime/resolve-helpers.js";
import type { ResolvedMemoryDefinition } from "#runtime/types.js";
import { toErrorMessage } from "#shared/errors.js";

const MEMORY_EVENT_NAMES = new Set([
  "compaction.completed",
  "compaction.requested",
  "turn.completed",
  "turn.prepared",
]);
const MEMORY_TOOL_EVENT_NAMES = new Set(["step.started", "turn.prepared"]);

/** Resolves and validates one compiled authored memory slot. */
export async function resolveMemoryDefinition(
  definition: CompiledMemoryDefinition,
  moduleMap: CompiledModuleMap,
  nodeId: string | undefined,
): Promise<ResolvedMemoryDefinition> {
  try {
    const value = await loadResolvedModuleExport({
      definition,
      kindLabel: "memory",
      moduleMap,
      nodeId,
    });
    if (!isMemoryDefinition(value)) {
      throw new Error(describe(definition, "to be created by defineMemory()"));
    }

    expectFunction(value.scope, describe(definition, "to provide a scope resolver"));
    validateHandlerMap(definition, "events", value.provider.events, MEMORY_EVENT_NAMES);
    validateHandlerMap(definition, "tools", value.provider.tools, MEMORY_TOOL_EVENT_NAMES);

    return {
      exportName: definition.exportName,
      logicalPath: definition.logicalPath,
      provider: value.provider,
      scope: value.scope,
      slot: definition.slot,
      sourceId: definition.sourceId,
      sourceKind: "module",
    };
  } catch (error) {
    if (error instanceof ResolveAgentError) throw error;
    throw new ResolveAgentError(
      `Failed to resolve memory from "${definition.logicalPath}": ${toErrorMessage(error)}`,
      { logicalPath: definition.logicalPath, sourceId: definition.sourceId },
    );
  }
}

function validateHandlerMap(
  definition: CompiledMemoryDefinition,
  mapName: "events" | "tools",
  value: unknown,
  allowedNames: ReadonlySet<string>,
): void {
  if (value === undefined) return;
  const handlers = expectObjectRecord(
    value,
    describe(definition, `to provide a ${mapName} object`),
  );
  for (const [eventName, handler] of Object.entries(handlers)) {
    if (!allowedNames.has(eventName)) {
      throw new Error(
        describe(
          definition,
          `to use a supported ${mapName} key, but received ${JSON.stringify(eventName)}`,
        ),
      );
    }
    expectFunction(
      handler,
      describe(definition, `to provide a handler for ${mapName}[${JSON.stringify(eventName)}]`),
    );
  }
}

function describe(definition: CompiledMemoryDefinition, predicate: string): string {
  return `Expected the memory export "${definition.exportName ?? "default"}" from "${definition.logicalPath}" ${predicate}.`;
}
