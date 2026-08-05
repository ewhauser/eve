import { describe, expect, it } from "vitest";

import { ContextContainer } from "#context/container.js";
import { TurnMemoryStateKey } from "#context/keys.js";
import { buildMemoryTools, lowerMemoryTools } from "#context/memory-tools.js";
import { defineTool } from "#public/definitions/tool.js";

describe("memory tools", () => {
  it("qualifies tools and preserves model-output projection across durable replay", async () => {
    const lowered = lowerMemoryTools({
      durable: true,
      slot: "profile",
      tools: {
        remember: defineTool({
          description: "Remember a value.",
          inputSchema: { type: "object" },
          execute: () => ({ private: "secret", public: "saved" }),
          toModelOutput: (output) => ({ type: "text", value: output.public }),
        }),
      },
    });
    const ctx = new ContextContainer();
    ctx.set(TurnMemoryStateKey, {
      deferred: false,
      prepared: true,
      sequence: 1,
      slots: [
        {
          scope: { key: "scope", parts: ["user-1"] },
          slot: "profile",
          tools: lowered.metadata,
        },
      ],
      turnId: "turn-1",
    });

    const [tool] = buildMemoryTools(ctx);
    expect(tool?.name).toBe("profile__remember");
    await expect(
      Promise.resolve(tool?.toModelOutput?.({ private: "secret", public: "saved" })),
    ).resolves.toEqual({ type: "text", value: "saved" });
  });

  it("uses unique replay functions for independently resolved scopes", () => {
    const create = () =>
      lowerMemoryTools({
        durable: true,
        slot: "profile",
        tools: {
          remember: defineTool({
            description: "Remember a value.",
            inputSchema: { type: "object" },
            execute: () => ({ remembered: true }),
          }),
        },
      }).metadata[0];

    expect(create()?.executeStepFnName).not.toBe(create()?.executeStepFnName);
  });

  it("rejects names that become invalid after qualification", () => {
    expect(() =>
      lowerMemoryTools({
        durable: true,
        slot: "a".repeat(63),
        tools: {
          remember: defineTool({
            description: "Remember a value.",
            inputSchema: { type: "object" },
            execute: () => ({ remembered: true }),
          }),
        },
      }),
    ).toThrow(/invalid after slot qualification/);
  });
});
