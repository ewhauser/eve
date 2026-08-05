import type { ModelMessage } from "ai";
import { describe, expect, it } from "vitest";

import { ContextContainer, contextStorage } from "#context/container.js";
import { SessionKey, TurnMemoryStateKey } from "#context/keys.js";
import { dispatchMemoryLifecycleEvent, prepareMemoryTurn } from "#context/memory-lifecycle.js";
import { defineMemoryProvider } from "#public/memory/index.js";
import {
  createCompactionCompletedEvent,
  createCompactionRequestedEvent,
  createTurnStartedEvent,
  stampMessageStreamEvent,
} from "#protocol/message.js";
import type { ResolvedMemoryDefinition } from "#runtime/types.js";

describe("memory lifecycle", () => {
  it("locks one scope and dispatches deterministic compaction and preparation snapshots", async () => {
    const observed: Array<{ phase: string; messages: readonly ModelMessage[]; scopeKey: string }> =
      [];
    const provider = defineMemoryProvider({
      events: {
        "compaction.requested"(_event, context) {
          observed.push({
            messages: context.messages,
            phase: "requested",
            scopeKey: context.memory.scope.key,
          });
        },
        "compaction.completed"(_event, context) {
          observed.push({
            messages: context.messages,
            phase: "completed",
            scopeKey: context.memory.scope.key,
          });
        },
        "turn.prepared"(_event, context) {
          observed.push({
            messages: context.messages,
            phase: "prepared",
            scopeKey: context.memory.scope.key,
          });
          return { context: "provider context" };
        },
      },
    });
    const memory: ResolvedMemoryDefinition = {
      logicalPath: "memory/user.ts",
      provider,
      scope: () => ["user-1"],
      slot: "user",
      sourceId: "memory/user.ts",
      sourceKind: "module",
    };
    const ctx = createContext();
    const before: ModelMessage[] = [{ content: "before", role: "user" }];
    const after: ModelMessage[] = [{ content: "checkpoint", role: "system" }];

    await contextStorage.run(ctx, async () => {
      await dispatchMemoryLifecycleEvent({
        ctx,
        event: stampMessageStreamEvent(createTurnStartedEvent({ sequence: 2, turnId: "turn-2" })),
        identity: { agentId: "agent-1", nodeId: "__root__" },
        memories: [memory],
        messages: [],
      });
      await dispatchMemoryLifecycleEvent({
        ctx,
        event: stampMessageStreamEvent(
          createCompactionRequestedEvent({
            modelId: "mock/model",
            sequence: 2,
            sessionId: "session-1",
            turnId: "turn-2",
            usageInputTokens: 10,
          }),
        ),
        identity: { agentId: "agent-1", nodeId: "__root__" },
        memories: [memory],
        messages: before,
      });
      await dispatchMemoryLifecycleEvent({
        ctx,
        event: stampMessageStreamEvent(
          createCompactionCompletedEvent({
            modelId: "mock/model",
            sequence: 2,
            sessionId: "session-1",
            turnId: "turn-2",
          }),
        ),
        identity: { agentId: "agent-1", nodeId: "__root__" },
        memories: [memory],
        messages: after,
      });

      await expect(
        prepareMemoryTurn({ ctx, memories: [memory], messages: after }),
      ).resolves.toEqual(["provider context"]);
      await expect(prepareMemoryTurn({ ctx, memories: [memory], messages: [] })).resolves.toEqual([
        "provider context",
      ]);
    });

    expect(observed.map(({ phase }) => phase)).toEqual(["requested", "completed", "prepared"]);
    expect(observed.map(({ messages }) => messages)).toEqual([before, after, after]);
    expect(new Set(observed.map(({ scopeKey }) => scopeKey)).size).toBe(1);
    expect(ctx.require(TurnMemoryStateKey).prepared).toBe(true);
  });
});

function createContext(): ContextContainer {
  const ctx = new ContextContainer();
  ctx.set(SessionKey, {
    auth: {
      current: {
        attributes: {},
        authenticator: "test",
        principalId: "user-1",
        principalType: "user",
      },
      initiator: null,
    },
    sessionId: "session-1",
    turn: { id: "turn-2", sequence: 2 },
  });
  return ctx;
}
