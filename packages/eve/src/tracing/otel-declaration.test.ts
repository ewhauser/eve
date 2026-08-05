import type { SpanProcessor } from "#compiled/@vercel/otel/index.js";
import { describe, expect, it } from "vitest";

import { isOtelDeclaration, mergeOtelDeclarations, otel } from "#tracing/otel-declaration.js";

/** The merge only ever moves processors, so a fresh no-op is identity enough. */
function processor(): SpanProcessor {
  return {
    forceFlush: async () => undefined,
    onEnd: () => undefined,
    onStart: () => undefined,
    shutdown: async () => undefined,
  };
}

describe("otel", () => {
  it("declares a pipeline without registering anything", () => {
    const declaration = otel({ spanProcessors: [processor()] });
    expect(isOtelDeclaration(declaration)).toBe(true);
    expect(isOtelDeclaration({ options: {} })).toBe(false);
  });
});

describe("mergeOtelDeclarations", () => {
  it("is absent when nothing declared a pipeline", () => {
    expect(mergeOtelDeclarations([])).toBeUndefined();
  });

  it("concatenates span processors in declaration order", () => {
    const [first, second, third] = [processor(), processor(), processor()];
    const merged = mergeOtelDeclarations([
      otel({ spanProcessors: [first, second] }),
      otel({ spanProcessors: [third] }),
      otel(),
    ]);

    expect(merged?.spanProcessors).toStrictEqual([first, second, third]);
  });

  it("carries a singleton declared exactly once", () => {
    const sampler = { name: "ratio" };
    const merged = mergeOtelDeclarations([otel({ sampler }), otel({ resource: { a: 1 } })]);

    expect(merged).toMatchObject({ resource: { a: 1 }, sampler });
  });

  // A process has one tracer provider, so letting the first declaration win
  // would silently discard the second — the failure this throw exists to stop.
  it.each(["resource", "sampler", "propagators"] as const)(
    "refuses a second %s rather than picking one",
    (key) => {
      expect(() =>
        mergeOtelDeclarations([otel({ [key]: { one: true } }), otel({ [key]: { two: true } })]),
      ).toThrow(new RegExp(`declares \`${key}\` more than once`, "u"));
    },
  );
});
