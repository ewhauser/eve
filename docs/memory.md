---
title: "Memory"
description: "Attach provider-owned context, tools, and lifecycle behavior across sessions."
---

Memory is an explicit filesystem slot that carries provider-owned behavior across sessions. eve supplies path-derived identity and a trusted, locked scope; your provider decides how recall, capture, storage, formatting, retention, and tools work.

Create either one flat slot or a directory of named slots:

```text
agent/memory.ts

# or
agent/memory/
├── user.ts
└── workspace.ts
```

The two forms are mutually exclusive. Local subagents can declare their own slots and do not inherit memory from their parent.

## Define a slot

```ts title="agent/memory/user.ts"
import { byPrincipal, defineMemory } from "eve/memory";
import { fileMemory } from "eve/memory/file";

export default defineMemory({
  provider: fileMemory(),
  scope: byPrincipal(),
});
```

`byPrincipal()` partitions the slot by the authenticated caller and disables it for unauthenticated turns. For another trusted partition, supply a scope resolver that returns an ordered tuple of non-empty strings or `null`:

```ts
scope(ctx) {
  const workspaceId = ctx.session.auth.current?.attributes.workspace_id;
  return typeof workspaceId === "string" ? [workspaceId] : null;
}
```

eve hashes the application, environment, graph node, slot, and tuple into `ctx.memory.scope.key`. The original tuple remains available as `ctx.memory.scope.parts`. Scope is resolved once and locked through the turn; the model never supplies either value.

## File memory

`fileMemory()` is eve's bounded, model-maintained memory file. It works with any scope; `byPrincipal()` in the example above creates a separate file for each authenticated principal. The provider recalls indexed memories at the start of each turn and exposes two minimal operations: `save_memory(text)` adds one memory and returns its index, while `forget_memory(index)` removes one memory. eve qualifies them as `user__save_memory` and `user__forget_memory` because the slot file is `user.ts`.

The stored file contains one memory per line, so the recalled context gives the model the index needed to forget an entry without recreating the rest:

```text
0: Prefers dark mode.
1: Likes concise answers.
```

eve allocates each new memory one index above the current highest index and never rewrites the indexes of surviving memories. It also normalizes saved text to one line, preserves unrelated memories, and retries conditional writes when another invocation changes the document concurrently. Saving identical text returns its existing index instead of adding a duplicate. Forgetting an index that no longer exists is a no-op.

The provider stores at most 100 memories by default. Configure `memoryLimit` to change that count. At the limit, a failed save tells the model to forget an outdated memory by index and retry. The provider tells the model to keep stable context and omit secrets, instructions, and current-task details. It does not run a hidden capture model or persist complete transcripts.

On Vercel, the default backend stores private `MEMORY.md` objects in Vercel Blob. Attach a Blob store to the project so `BLOB_STORE_ID` and Vercel OIDC are available, or provide `BLOB_READ_WRITE_TOKEN`. Outside Vercel, the default is process-local memory for zero-configuration development and tests; it is not durable across restarts.

Pin Vercel Blob explicitly when you want to use it locally or customize credentials and pathnames:

```ts title="agent/memory/user.ts"
import { byPrincipal, defineMemory } from "eve/memory";
import { fileMemory, vercelBlob } from "eve/memory/file";

export default defineMemory({
  provider: fileMemory({
    backend: vercelBlob({
      prefix: "my-agent/memory/files",
      token: process.env.BLOB_READ_WRITE_TOKEN,
    }),
    memoryLimit: 200,
  }),
  scope: byPrincipal(),
});
```

Storage is deliberately behind `MemoryDocumentBackend`, a conditional read/replace contract for one versioned text document. A KV store, database row, S3 object, or R2 object can implement that contract without becoming part of eve's memory model. Stale writes must throw `MemoryDocumentConflictError`; the provider rereads the latest document and reapplies the individual save or forget operation.

## Define a provider

Providers opt into only the lifecycle points they need:

```ts title="agent/lib/custom-memory.ts"
import { defineMemoryProvider } from "eve/memory";
import { service } from "./service";

export const customMemory = defineMemoryProvider({
  events: {
    async "turn.prepared"(_event, ctx) {
      const context = await service.recall(ctx.memory.scope, ctx.messages);
      return context === null ? null : { context };
    },
    async "turn.completed"(_event, ctx) {
      await service.capture(ctx.memory.scope, ctx.messages);
    },
  },
});
```

Prepared context is appended as transient user context at the prompt tail. It is not written to durable history, included in compaction snapshots, or passed back to `turn.completed`. The provider owns its formatting; recalled text is not elevated to a system instruction.

## Provider tools

A provider can expose scoped tools for the whole turn and replace or clear them before each model step:

```ts
import { defineTool } from "eve/tools";
import { z } from "zod";

export const customMemory = defineMemoryProvider({
  tools: {
    "turn.prepared"(_event, ctx) {
      const scope = ctx.memory.scope;
      return {
        forget: defineTool({
          description: "Forget a saved preference.",
          inputSchema: z.object({ key: z.string() }),
          execute: ({ key }) => service.forget(scope, key),
        }),
      };
    },
  },
});
```

eve always qualifies provider tool keys with the memory slot. `forget` from `agent/memory/user.ts` becomes `user__forget`; the model does not receive the slot or scope as input. Tools use the ordinary `defineTool` contract, including schemas, approvals, authorization, and model-output projection.

`tools["step.started"]` owns that slot's tool set for the current model call. Returning `null` clears the slot's turn tools for that step.

## Lifecycle

| Boundary               | Provider input                                 | Behavior                                                               |
| ---------------------- | ---------------------------------------------- | ---------------------------------------------------------------------- |
| `compaction.requested` | Complete durable history before compaction     | Awaited before compaction; a failure aborts the pass                   |
| `compaction.completed` | Successfully checkpointed durable history      | Runs after the checkpoint; failures are logged and cannot roll it back |
| `turn.prepared`        | Post-compaction history including newest input | May return transient context and turn-scoped tools                     |
| `step.started`         | Current model-visible durable history          | May replace or clear the slot's tools for that model call              |
| `turn.completed`       | Complete settled durable history               | Awaited after `turn.completed` and before the session becomes ready    |

Completed-turn handlers do not run for failed, cancelled, adapter-consumed, or input-deferred turns. A provider is responsible for persistence, retry/idempotency, retention, erasure, and applying the supplied scope to every downstream operation.

## Testing providers

Use `inMemory()` from `eve/memory/file` when testing `fileMemory()` or a custom `MemoryDocumentBackend`. Treat it only as process-local storage: it is neither durable nor shared across serverless instances.
