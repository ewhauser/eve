import type { ModelMessage } from "ai";

import type { SessionContext } from "#public/definitions/callback-context.js";
import type { ExactDefinition } from "#public/definitions/exact.js";
import type { HookEventMap } from "#public/definitions/hook.js";
import type { ToolDefinition } from "#public/definitions/tool.js";

const MEMORY_DEFINITION_BRAND = Symbol.for("eve.memory.definition");
const MEMORY_PROVIDER_BRAND = Symbol.for("eve.memory.provider");

/** One opaque identifier in an authored memory partition tuple. */
export type MemoryScopePart = string;

/** Stable provider partition resolved and locked by eve for one memory slot. */
export interface MemoryScope {
  /** Collision-resistant eve namespace for this application, environment, slot, and tuple. */
  readonly key: string;
  /** Ordered authored identifiers used to derive {@link key}. */
  readonly parts: readonly MemoryScopePart[];
}

/** Trusted authored context available while resolving a memory partition. */
export type MemoryScopeContext = SessionContext;

/** Resolves one trusted provider partition, or disables the slot for this turn. */
export type MemoryScopeDefinition = (
  context: MemoryScopeContext,
) => readonly MemoryScopePart[] | null;

/** Shared authored callback context for memory provider lifecycle handlers. */
export type MemoryCallbackContext = SessionContext;

/** Memory-specific context supplied to every provider handler and tool resolver. */
export interface MemoryProviderContext extends MemoryCallbackContext {
  /** Aborts when the active turn is cancelled. */
  readonly abortSignal: AbortSignal;
  /** Complete durable model history selected for this lifecycle point. */
  readonly messages: readonly ModelMessage[];
  readonly memory: {
    /** Path-derived authored slot identity. */
    readonly slot: string;
    /** Trusted partition locked for the active turn or manual operation. */
    readonly scope: MemoryScope;
  };
}

/** Internal lifecycle event emitted after input admission and initial compaction. */
export interface MemoryTurnPreparedEvent {
  readonly data: {
    readonly sequence: number;
    readonly turnId: string;
  };
  readonly type: "turn.prepared";
}

/** Transient prompt contribution returned while preparing one turn. */
export interface MemoryTurnPreparedResult {
  /** Provider-formatted text appended to the model-visible prompt tail. */
  readonly context?: string;
}

/** Provider-owned model tools for one memory lifecycle boundary. */
export type MemoryProviderToolSet = Readonly<Record<string, ToolDefinition<any, any>>>;

/** Side-effect and transient-context lifecycle handlers owned by a memory provider. */
export interface MemoryProviderEvents {
  readonly "compaction.completed"?: (
    event: HookEventMap["compaction.completed"],
    context: MemoryProviderContext,
  ) => void | Promise<void>;
  readonly "compaction.requested"?: (
    event: HookEventMap["compaction.requested"],
    context: MemoryProviderContext,
  ) => void | Promise<void>;
  readonly "turn.completed"?: (
    event: HookEventMap["turn.completed"],
    context: MemoryProviderContext,
  ) => void | Promise<void>;
  readonly "turn.prepared"?: (
    event: MemoryTurnPreparedEvent,
    context: MemoryProviderContext,
  ) => MemoryTurnPreparedResult | null | Promise<MemoryTurnPreparedResult | null>;
}

/** Model-tool resolvers owned by a memory provider. */
export interface MemoryProviderTools {
  readonly "step.started"?: (
    event: HookEventMap["step.started"],
    context: MemoryProviderContext,
  ) => MemoryProviderToolSet | null | Promise<MemoryProviderToolSet | null>;
  readonly "turn.prepared"?: (
    event: MemoryTurnPreparedEvent,
    context: MemoryProviderContext,
  ) => MemoryProviderToolSet | null | Promise<MemoryProviderToolSet | null>;
}

/** Provider-owned behavior attached to one or more authored memory slots. */
export interface MemoryProvider {
  readonly events?: MemoryProviderEvents;
  readonly tools?: MemoryProviderTools;
}

/** Path-authored memory slot definition. Identity is derived from its file path. */
export interface MemoryDefinition {
  readonly provider: MemoryProvider;
  readonly scope: MemoryScopeDefinition;
}

type BrandedMemoryProvider = MemoryProvider & {
  readonly [MEMORY_PROVIDER_BRAND]: true;
};

type BrandedMemoryDefinition = MemoryDefinition & {
  readonly [MEMORY_DEFINITION_BRAND]: true;
};

/** Defines provider-owned memory lifecycle behavior without imposing a storage model. */
export function defineMemoryProvider<const T extends MemoryProvider>(
  provider: ExactDefinition<T, MemoryProvider>,
): MemoryProvider {
  return Object.assign(provider, { [MEMORY_PROVIDER_BRAND]: true as const });
}

/** Defines one path-authored memory slot. */
export function defineMemory<const T extends MemoryDefinition>(
  definition: ExactDefinition<T, MemoryDefinition>,
): MemoryDefinition {
  if (!isMemoryProvider(definition.provider)) {
    throw new TypeError("defineMemory() expects provider to be created by defineMemoryProvider().");
  }
  return Object.assign(definition, { [MEMORY_DEFINITION_BRAND]: true as const });
}

/** Scopes memory to the authenticated caller; unauthenticated turns disable the slot. */
export function byPrincipal(): MemoryScopeDefinition {
  return (context) => {
    const principal = context.session.auth.current;
    if (principal === null) return null;
    return [principal.principalType, principal.authenticator, principal.principalId];
  };
}

/** @internal Runtime brand guard for compiled authored memory modules. */
export function isMemoryProvider(value: unknown): value is BrandedMemoryProvider {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as Partial<BrandedMemoryProvider>)[MEMORY_PROVIDER_BRAND] === true
  );
}

/** @internal Runtime brand guard for compiled authored memory modules. */
export function isMemoryDefinition(value: unknown): value is BrandedMemoryDefinition {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as Partial<BrandedMemoryDefinition>)[MEMORY_DEFINITION_BRAND] === true
  );
}
