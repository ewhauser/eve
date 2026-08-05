import { describe, expect, it } from "vitest";

import { createDynamicCapabilityTransformPlugin } from "#internal/workflow-bundle/dynamic-capability-transform-plugin.js";

describe("dynamic capability transform plugin", () => {
  it("processes a memory provider outside the tools directory", async () => {
    const plugin = createDynamicCapabilityTransformPlugin();
    const result = await plugin.transform(
      `
const provider = defineMemoryProvider({
  tools: {
    "turn.prepared"() {
      return { save: defineTool({ description: "Save", inputSchema: {}, execute() {} }) };
    },
  },
});
`,
      "/app/agent/lib/memory.ts",
    );

    expect(result).not.toBeNull();
    expect(result?.code).toContain("__executeStepFn");
  });
});
