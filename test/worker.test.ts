import assert from "node:assert/strict";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import os, { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  BACKGROUND_CONTEXT as context,
  type Ctx,
  idOf,
  type PiRoamPrincipal,
  type ThingId,
  Workspace,
  type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { ServerRuntime, Things } from "@earendil-works/pi-roam/v1/server";
import {
  owner as machineOwner,
  type PagePerson,
  TEST_MODEL_PROVIDER,
  type TestHarness,
  testHarness,
  type TestServer,
  testServer,
} from "@earendil-works/pi-roam/v1/testing";
import { withChordHost } from "@earendil-works/pi-roam/v1/worker";
import {
  type KindTool,
  KindTools,
  type SessionObjects,
} from "@earendil-works/pi-roam/v1/worker/harness";

import {
  LlamaCppModels,
  type LlamaCppModelsId,
  type LlamaSettings,
} from "../contract.ts";
import { llamaCppPlugin } from "../plugin.ts";
import worker from "../worker.ts";
import { type FakeRouter, json, startFakeRouter } from "./fake-router.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

// The checks container runs as a user without a passwd entry.
os.userInfo = (() => ({
  uid: 1,
  gid: 1,
  username: "check",
  homedir: tmpdir(),
  shell: null,
})) as never;
syncBuiltinESMExports();

let t: TestServer;
let h: TestHarness;
let owner: PagePerson;
let fake: FakeRouter;
let scratch: string;

beforeEach(async () => {
  scratch = await mkdtemp(join(tmpdir(), "llama-worker-test-"));
  const plugin = join(scratch, "plugin");
  await cp(ROOT, plugin, {
    recursive: true,
    filter: (path) =>
      !/^(node_modules|test|tests|docs|\.git)(\/|$)/.test(
        path.slice(ROOT.length),
      ),
  });
  fake = await startFakeRouter((request, response) => {
    if (request.url === "/models") {
      json(response, {
        data: [
          {
            id: "test-model",
            status: { value: "unloaded" },
            context_length: 8192,
            architecture: {
              input_modalities: ["text"],
              output_modalities: ["text"],
            },
          },
        ],
      });
      return;
    }
    if (request.url === "/models/sse") {
      json(response, {}, 404);
      return;
    }
    json(response, { models_autoload: true });
  });
  t = await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER] }, context);
  h = await testHarness(t, { plugins: [plugin] }, context);
  owner = await machineOwner(t, context);
});

afterEach(async () => {
  try {
    await h?.close(context);
  } finally {
    try {
      await t?.close(context);
    } finally {
      try {
        await fake?.close();
      } finally {
        await rm(scratch, { recursive: true, force: true });
      }
    }
  }
});

type Declaration = {
  readonly kind: string;
  readonly description: string;
  readonly tools: (objects: SessionObjects) => readonly KindTool[];
};

function declaration(): Declaration {
  const contributions: [unknown, unknown][] = [];
  const self = {
    contribute: (registry: unknown, value: unknown) => {
      contributions.push([registry, value]);
    },
  } as unknown as Parameters<typeof worker.setup>[1];
  worker.setup({} as Parameters<typeof worker.setup>[0], self);
  const entries = contributions.find(
    ([registry]) => registry === KindTools,
  )?.[1] as readonly Declaration[] | undefined;
  const entry = entries?.find(({ kind }) => kind === LlamaCppModels.name);
  assert.ok(entry !== undefined, "the worker declares the provider's tools");
  return entry;
}

function named(tools: readonly KindTool[], name: string): KindTool {
  const tool = tools.find((each) => each.name === name);
  assert.ok(tool !== undefined, `missing tool ${name}`);
  return tool;
}

function execute(tool: KindTool, args: object, ctx: Ctx<PiRoamPrincipal>) {
  return tool.execute(args as never, {} as never, ctx);
}

function author() {
  assert.ok(owner);
  return { kind: "person", person: owner.person } as const;
}

function providerId(made: { readonly thing: ThingId }): LlamaCppModelsId {
  const provider = idOf(LlamaCppModels, {
    ...made,
    kind: LlamaCppModels.name,
  });
  assert.ok(provider !== undefined);
  return provider;
}

async function makeProvider(workspace: WorkspaceId): Promise<LlamaCppModelsId> {
  assert.ok(t && fake);
  return t.host.root(async (ctx) => {
    const things = await ctx.get(Things, {});
    const made = await things.make(
      {
        kind: LlamaCppModels.name,
        workspace,
        name: "llama.cpp",
        input: { url: fake.url },
        by: author(),
      },
      ctx,
    );
    return providerId(made);
  }, context);
}

async function makeKeptProvider(
  workspace: WorkspaceId,
): Promise<LlamaCppModelsId> {
  assert.ok(t && fake);
  const runtime = await t.host.registry(ServerRuntime, context);
  const generation = runtime.value.config.piConfig.generation;
  return t.host.root(async (ctx) => {
    const things = await ctx.get(Things, {});
    const made = await things.make(
      {
        kind: LlamaCppModels.name,
        workspace,
        name: "llama.cpp kept",
        input: { url: fake.url },
        by: author(),
        key: "kept-settings-test",
        kept: {
          keeper: llamaCppPlugin.name,
          layer: "pi",
          file: "pi.json",
          generation,
        },
      },
      ctx,
    );
    return providerId(made);
  }, context);
}

async function piWorkspace(): Promise<WorkspaceId> {
  assert.ok(t);
  return t.host.root(async (ctx) => {
    const things = await ctx.get(Things, {});
    return things.pi({}, ctx);
  }, context);
}

async function setRole(
  workspace: WorkspaceId,
  provider: LlamaCppModelsId,
  role: "admin" | "viewer",
): Promise<void> {
  assert.ok(t && h && owner);
  await t.host.root(
    async (ctx) => {
      const here = await ctx.get(Workspace, { workspace });
      await here.setRole!(
        {
          party: { kind: "agent", session: h.session },
          role,
          thing: provider,
        },
        ctx,
      );
    },
    context,
    { principal: owner },
  );
}

async function inWorker(
  work: (ctx: Ctx<PiRoamPrincipal>) => Promise<void>,
): Promise<void> {
  assert.ok(h);
  await h.host.root(work, withChordHost(h.host, context));
}

it("declares the public Settings tools", () => {
  const entry = declaration();
  assert.equal(
    entry.description,
    "llama.cpp provider Settings: read shared router Settings and change them with Admin.",
  );
  assert.deepEqual(
    entry
      .tools({} as SessionObjects)
      .map(({ name }) => name)
      .toSorted(),
    ["config", "refresh-models", "set-prompt-cache", "set-url"],
  );
});

it("reads and writes Settings through public tools with Admin checked per call", async () => {
  assert.ok(h && fake);
  const workspace = h.workspace;
  const provider = await makeProvider(workspace);
  const tools = declaration().tools({} as SessionObjects);
  const call = (name: string, args: object, ctx: Ctx<PiRoamPrincipal>) =>
    execute(named(tools, name), args, ctx);

  await inWorker(async (ctx) => {
    const result = await call("config", { provider }, ctx);
    const settings = result.structuredOutput as LlamaSettings;
    assert.equal(settings.url, fake.url);
    assert.deepEqual(settings.promptCache, { retention: "short", warm: true });
    await assert.rejects(
      call("set-url", { provider, url: "http://other.invalid" }, ctx),
      /edit|Admin|forbidden/iu,
    );
  });

  await setRole(workspace, provider, "admin");
  await inWorker(async (ctx) => {
    await assert.rejects(
      call("set-url", { provider, url: "http://user:secret@example.com" }, ctx),
      /credentials/iu,
    );
    const invalid = await call("config", { provider }, ctx);
    assert.equal((invalid.structuredOutput as LlamaSettings).url, fake.url);

    const saved = await call(
      "set-url",
      { provider, url: `${fake.url}/v1` },
      ctx,
    );
    assert.equal(saved.structuredOutput, fake.url);
    const refreshed = await call("refresh-models", { provider }, ctx);
    assert.equal(refreshed.structuredOutput, null);
    const cache = await call(
      "set-prompt-cache",
      { provider, change: { warm: false } },
      ctx,
    );
    assert.deepEqual(cache.structuredOutput, {
      retention: "short",
      warm: false,
    });

    const result = await call("config", { provider }, ctx);
    const settings = result.structuredOutput as LlamaSettings;
    assert.equal(settings.url, fake.url);
    assert.deepEqual(settings.promptCache, { retention: "short", warm: false });
    assert.deepEqual(
      settings.models.map(({ model }) => model),
      ["test-model"],
    );
    assert.equal(settings.modelsRefreshedAt.kind, "refreshed");
  });

  await setRole(workspace, provider, "viewer");
  await inWorker(async (ctx) => {
    for (const [name, args] of [
      ["set-url", { provider, url: "http://other.invalid" }],
      ["refresh-models", { provider }],
      ["set-prompt-cache", { provider, change: { warm: true } }],
    ] as const) {
      // eslint-disable-next-line no-await-in-loop -- Each refusal is checked against the same revoked grant.
      await assert.rejects(call(name, args, ctx), /edit|Admin|forbidden/iu);
    }
    const result = await call("config", { provider }, ctx);
    const settings = result.structuredOutput as LlamaSettings;
    assert.equal(settings.url, fake.url);
    assert.deepEqual(settings.promptCache, { retention: "short", warm: false });
  });
});

it("refuses public writes for a config-kept provider", async () => {
  assert.ok(h && fake);
  const provider = await makeKeptProvider(await piWorkspace());
  await setRole(await piWorkspace(), provider, "admin");
  const tools = declaration().tools({} as SessionObjects);
  const call = (name: string, args: object, ctx: Ctx<PiRoamPrincipal>) =>
    execute(named(tools, name), args, ctx);

  await inWorker(async (ctx) => {
    const result = await call("config", { provider }, ctx);
    assert.equal((result.structuredOutput as LlamaSettings).url, fake.url);
    for (const [name, args] of [
      ["set-url", { provider, url: "http://other.invalid" }],
      ["refresh-models", { provider }],
      ["set-prompt-cache", { provider, change: { warm: false } }],
    ] as const) {
      // eslint-disable-next-line no-await-in-loop -- Each write is checked against the same kept provider.
      await assert.rejects(call(name, args, ctx), /pi\.json|kept/iu);
    }
  });
});
