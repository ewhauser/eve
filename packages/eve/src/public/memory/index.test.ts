import { describe, expect, it } from "vitest";

import type { MemoryScopeContext } from "#public/memory/index.js";
import {
  byPrincipal,
  defineMemory,
  defineMemoryProvider,
  isMemoryDefinition,
  isMemoryProvider,
} from "#public/memory/index.js";

function scopeContext(principalId?: string): MemoryScopeContext {
  return {
    session: {
      auth: {
        current:
          principalId === undefined
            ? null
            : {
                attributes: {},
                authenticator: "slack",
                principalId,
                principalType: "user",
              },
        initiator: null,
      },
      id: "session-1",
      turn: { id: "turn-1", sequence: 0 },
    },
    getSandbox: async () => {
      throw new Error("not available");
    },
    getSkill: () => {
      throw new Error("not available");
    },
  };
}

describe("memory authoring", () => {
  it("brands provider and slot definitions without rewriting them", () => {
    const provider = defineMemoryProvider({ events: {} });
    const definition = defineMemory({ provider, scope: byPrincipal() });

    expect(isMemoryProvider(provider)).toBe(true);
    expect(isMemoryDefinition(definition)).toBe(true);
    expect(definition.provider).toBe(provider);
  });

  it("derives a trusted principal tuple and disables unauthenticated turns", () => {
    const scope = byPrincipal();

    expect(scope(scopeContext("U123"))).toEqual(["user", "slack", "U123"]);
    expect(scope(scopeContext())).toBeNull();
  });

  it("rejects unbranded providers at runtime", () => {
    expect(() =>
      defineMemory({
        provider: {} as ReturnType<typeof defineMemoryProvider>,
        scope: byPrincipal(),
      }),
    ).toThrow("defineMemoryProvider");
  });
});
