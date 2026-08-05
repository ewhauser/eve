import { describe, expect, it, vi } from "vitest";

import { registerOtelPipeline } from "#tracing/otel-registration.js";

const { registerOTel } = vi.hoisted(() => ({ registerOTel: vi.fn() }));

vi.mock("#compiled/@vercel/otel/index.js", () => ({ registerOTel }));

describe("registerOtelPipeline", () => {
  it("maps eve's option names onto the ones @vercel/otel accepts", () => {
    // A registration that never reaches a processor throws, and this test is
    // about the mapping, so the probe is satisfied by the mock's own call.
    registerOTel.mockImplementation((configuration: { spanProcessors: { onStart(): void }[] }) => {
      for (const processor of configuration.spanProcessors) processor.onStart();
    });

    expect(() =>
      registerOtelPipeline({
        options: {
          propagators: ["tracecontext"],
          resource: { "service.version": "abc" },
          sampler: "always_on",
        },
        serviceName: "weather",
      }),
    ).toThrow();

    expect(registerOTel).toHaveBeenCalledWith(
      expect.objectContaining({
        attributes: { "service.version": "abc" },
        autoDetectResources: false,
        instrumentations: [],
        propagators: ["tracecontext"],
        serviceName: "weather",
        traceSampler: "always_on",
      }),
    );
  });

  it("omits the sampler entirely rather than passing undefined", () => {
    registerOTel.mockImplementation(() => undefined);

    expect(() => registerOtelPipeline({ options: {}, serviceName: "weather" })).toThrow(
      /already owns the global tracer provider/u,
    );

    const configuration = registerOTel.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect("traceSampler" in configuration).toBe(false);
    // Absent propagators stay `["none"]`: eve does not extract by default.
    expect(configuration["propagators"]).toEqual(["none"]);
  });

  it("throws when the registration never reached a processor", () => {
    registerOTel.mockImplementation(() => undefined);

    expect(() => registerOtelPipeline({ options: {}, serviceName: "weather" })).toThrow(
      /another runtime already owns/u,
    );
  });
});
