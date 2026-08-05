import { context, trace } from "#compiled/@opentelemetry/api/index.js";
import {
  registerOTel,
  type Configuration,
  type SpanProcessor,
} from "#compiled/@vercel/otel/index.js";

import type { OtelOptions } from "#tracing/otel-declaration.js";

/**
 * Records whether the provider eve built ever handed it a span. A registration
 * that lost the global slot never does, which is the signal eve cannot get
 * from `registerOTel` itself.
 */
class AttachmentProbeProcessor implements SpanProcessor {
  #attached = false;

  get attached(): boolean {
    return this.#attached;
  }

  async forceFlush(): Promise<void> {}

  onEnd(): void {}

  onStart(): void {
    this.#attached = true;
  }

  async shutdown(): Promise<void> {}
}

/**
 * Builds the process's one OpenTelemetry tracer provider from a merged
 * declaration, then proves it took the global slot.
 *
 * `registerOTel` reports a refused registration only through `diag`, which
 * goes nowhere unless `OTEL_LOG_LEVEL` is set, so a second caller would export
 * nothing and say nothing. eve starts a probe span instead: if the provider it
 * just built is not the one `trace.getTracer()` reaches, something else owns
 * the slot and this throws rather than running blind.
 */
export function registerOtelPipeline(input: {
  readonly options: OtelOptions;
  readonly serviceName: string;
}): void {
  const { options } = input;
  const probe = new AttachmentProbeProcessor();
  const configuration: Configuration = {
    attributes: options.resource,
    autoDetectResources: false,
    // eve imports the model SDK before any of this runs, so an auto
    // instrumentation registered here could not patch it anyway.
    instrumentations: [],
    propagators: options.propagators ?? ["none"],
    serviceName: input.serviceName,
    spanProcessors: [probe, ...(options.spanProcessors ?? [])],
  };
  registerOTel(
    // Absent means "let `@vercel/otel` decide", which is not the same as
    // passing an explicit `undefined` sampler.
    options.sampler === undefined
      ? configuration
      : { ...configuration, traceSampler: options.sampler },
  );

  if (!probeReachesRegisteredProvider() || !probe.attached) {
    throw new Error(
      "eve could not register OpenTelemetry because another runtime already owns the global tracer provider. Remove the other `registerOTel` call, or move its exporters into eve's `otel({ spanProcessors: [...] })`.",
    );
  }
}

/**
 * Whether a span eve starts is both visible to the active context and routed
 * to a registered processor — the two things a working provider gives it.
 */
function probeReachesRegisteredProvider(): boolean {
  const probe = trace.getTracer("eve.registration").startSpan("eve.otel.registration");
  const active = trace.setSpan(context.active(), probe);
  const attached = context.with(active, () => trace.getActiveSpan() === probe);
  probe.end();
  return attached;
}
