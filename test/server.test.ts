import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  BACKGROUND_CONTEXT as context,
  type SessionId,
  until,
} from "@earendil-works/pi-roam/v1";
import {
  type KindServer,
  kindServer,
  within,
} from "@earendil-works/pi-roam/v1/testing";

import { LlamaCppModels } from "../contract.ts";
import { llamaCppPlugin } from "../plugin.ts";
import llamaServer from "../server.ts";
import { type FakeRouter, json, startFakeRouter } from "./fake-router.ts";
import { seededAdmin, waitForModels } from "./provider-helpers.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const session = "llama-test" as SessionId;

let k: KindServer<typeof LlamaCppModels> | undefined;
let fake: FakeRouter | undefined;
let fail = false;

beforeEach(async () => {
  fail = false;
  fake = await startFakeRouter((_request, response) => {
    if (fail) {
      json(response, { error: { message: "router unavailable" } }, 503);
      return;
    }
    if (_request.url === "/models") {
      json(response, {
        data: [
          {
            id: "test-model",
            status: { value: "unloaded" },
            context_length: 8192,
            architecture: {
              input_modalities: ["text", "image"],
              output_modalities: ["text"],
            },
            source: "preset",
          },
        ],
      });
      return;
    }
    json(response, { models_autoload: true });
  });
  k = await kindServer(
    { name: llamaCppPlugin.name, root: ROOT, server: llamaServer },
    LlamaCppModels,
    context,
  );
});

afterEach(async () => {
  await k?.close();
  await fake?.close();
  // eslint-disable-next-line require-atomic-updates -- Serialized cleanup clears the server after it closes.
  k = undefined;
  // eslint-disable-next-line require-atomic-updates -- Serialized cleanup clears the router after it closes.
  fake = undefined;
});

it("refreshes the catalog, lists models and keeps the last good catalog after a failure", async () => {
  assert.ok(k && fake);
  const { ann, provider } = await seededAdmin(k);
  await k.holding(ann, k.pi, provider, async (ref, ctx) => {
    await ref.setUrl!({ url: fake!.url }, ctx);
    await until(
      ref.url!,
      (url) => url === fake!.url,
      within("the fake router URL", ctx),
    );
    await waitForModels(ref, ctx, ["test-model"], "the first fake refresh");
    assert.equal(ref.info.value.providerType, "llama.cpp");
    assert.equal(ref.info.value.catalog.kind, "listed");
    assert.equal(ref.routerStatus!.value.catalogStale, false);
    assert.equal(ref.url!.value, fake!.url);
    assert.ok(fake!.requests.includes("/models"));
    assert.equal(await ref.setUrl!({ url: `${fake!.url}/v1` }, ctx), fake!.url);
    const models = await ref.models.watch(ctx);
    assert.deepEqual(
      models.value.rows.map(({ model }) => model),
      ["test-model"],
    );
    assert.equal(models.value.moreAfter, false);
    await models.stop();
    const before = fake!.requests.length;
    await ref.refreshModels!({}, ctx);
    assert.ok(fake!.requests.length > before);
  });

  fail = true;
  const other = await k.thingIn(k.pi, "llama.cpp offline", { url: fake!.url });
  await k.role(k.pi, other, { kind: "person", person: ann.person }, "admin");
  // The offered catalog is shared by this singleton kind.
  await k.holding(ann, k.pi, other, async (ref, ctx) => {
    await ref.setUrl!({ url: fake!.url }, ctx);
    await until(
      ref.url!,
      (url) => url === fake!.url,
      within("the offline fake router URL", ctx),
    );
    const before = fake!.requests.length;
    await assert.rejects(ref.refreshModels!({}, ctx), /router unavailable/);
    assert.ok(fake!.requests.length > before);
    await until(
      ref.routerStatus!,
      ({ catalogStale }) => catalogStale,
      within("the stale catalog status", ctx),
    );
    assert.equal(
      ref.info.value.catalog.kind,
      "listed",
      "the stale catalog stays listed so its models remain selectable",
    );
    assert.equal(ref.routerStatus!.value.catalogStale, true);
    const models = await ref.models.watch(ctx);
    assert.deepEqual(
      models.value.rows.map(({ model }) => model),
      ["test-model"],
    );
    await models.stop();
  });
});

function startOtherRouter(): Promise<FakeRouter> {
  return startFakeRouter((request, response) => {
    if (request.url === "/models") {
      json(response, {
        data: [
          {
            id: "other-model",
            status: { value: "unloaded" },
            context_length: 4096,
          },
        ],
      });
      return;
    }
    json(response, { models_autoload: true });
  });
}

it("changes the router URL and lists the new router's models", async () => {
  assert.ok(k && fake);
  const other = await startOtherRouter();
  try {
    const { ann, provider } = await seededAdmin(k);
    await k.holding(ann, k.pi, provider, async (ref, ctx) => {
      await ref.setUrl!({ url: fake!.url }, ctx);
      await until(
        ref.url!,
        (url) => url === fake!.url,
        within("the initial fake router URL", ctx),
      );
      await waitForModels(
        ref,
        ctx,
        ["test-model"],
        "the initial fake router refresh",
      );
      assert.ok(fake!.requests.includes("/models"));
      const beforeOther = other.requests.length;
      assert.equal(
        await ref.setUrl!({ url: `${other.url}/v1` }, ctx),
        other.url,
      );
      await until(
        ref.url!,
        (url) => url === other.url,
        within("the new URL", ctx),
      );
      await waitForModels(ref, ctx, ["other-model"], "the new router refresh");
      assert.ok(other.requests.length > beforeOther);
      const models = await ref.models.watch(ctx);
      assert.deepEqual(
        models.value.rows.map(({ model }) => model),
        ["other-model"],
      );
      await models.stop();
    });
  } finally {
    await other.close();
  }
});

it("keeps the switched router URL and models across a reload", async () => {
  assert.ok(k && fake);
  const other = await startOtherRouter();
  try {
    const { ann, provider } = await seededAdmin(k);
    await k.holding(ann, k.pi, provider, async (ref, ctx) => {
      const beforeOther = other.requests.length;
      assert.equal(
        await ref.setUrl!({ url: `${other.url}/v1` }, ctx),
        other.url,
      );
      await until(
        ref.url!,
        (url) => url === other.url,
        within("the router URL before reload", ctx),
      );
      await waitForModels(
        ref,
        ctx,
        ["other-model"],
        "the router refresh before reload",
      );
      assert.ok(other.requests.length > beforeOther);
    });
    const beforeReload = other.requests.length;
    await k.reload();
    await k.holding(ann, k.pi, provider, async (ref, ctx) => {
      await until(
        ref.url!,
        (url) => url === other.url,
        within("the saved router URL", ctx),
      );
      await waitForModels(ref, ctx, ["other-model"], "the reloaded router");
      assert.equal(
        ref.url!.value,
        other.url,
        "the saved URL survives a provider reload",
      );
      assert.ok(other.requests.length > beforeReload);
      const models = await ref.models.watch(ctx);
      assert.deepEqual(
        models.value.rows.map(({ model }) => model),
        ["other-model"],
      );
      await models.stop();
    });
  } finally {
    await other.close();
  }
});

it("restores loopback when the router URL is blank", async () => {
  assert.ok(k && fake);
  const { ann, provider } = await seededAdmin(k);
  await k.holding(ann, k.pi, provider, async (ref, ctx) => {
    await ref.setUrl!({ url: fake!.url }, ctx);
    await until(
      ref.url!,
      (url) => url === fake!.url,
      within("the fake router URL before loopback", ctx),
    );
    await waitForModels(
      ref,
      ctx,
      ["test-model"],
      "the fake router refresh before loopback",
    );
    assert.ok(fake!.requests.includes("/models"));
    assert.equal(await ref.setUrl!({ url: "" }, ctx), "http://127.0.0.1:9931");
    await until(
      ref.url!,
      (url) => url === "http://127.0.0.1:9931",
      within("the loopback URL", ctx),
    );
  });
});

it("rejects router URLs with embedded credentials", async () => {
  assert.ok(k);
  const { ann, provider } = await seededAdmin(k);
  await k.holding(ann, k.pi, provider, async (ref, ctx) => {
    await assert.rejects(
      ref.setUrl!({ url: "http://user:secret@example.com" }, ctx),
      /credentials/,
    );
  });
});

it("ignores the environment when a blank URL restores loopback", async () => {
  assert.ok(k && fake);
  const environment = await startFakeRouter((request, response) => {
    if (request.url === "/models") {
      json(response, {
        data: [
          {
            id: "environment-model",
            status: { value: "unloaded" },
            context_length: 8192,
          },
        ],
      });
      return;
    }
    json(response, { models_autoload: true });
  });
  const oldUrl = process.env.PI_ROAM_LLAMA_CPP_URL;
  process.env.PI_ROAM_LLAMA_CPP_URL = environment.url;
  try {
    const { ann, provider } = await seededAdmin(k);
    await k.holding(ann, k.pi, provider, async (ref, ctx) => {
      await ref.setUrl!({ url: fake!.url }, ctx);
      await until(
        ref.url!,
        (url) => url === fake!.url,
        within("the fake router URL", ctx),
      );
      await waitForModels(ref, ctx, ["test-model"], "the fake router refresh");
      assert.equal(ref.url!.value, fake!.url);
      assert.ok(fake!.requests.includes("/models"));
      const models = await ref.models.watch(ctx);
      assert.deepEqual(
        models.value.rows.map(({ model }) => model),
        ["test-model"],
      );
      await models.stop();
      assert.equal(
        await ref.setUrl!({ url: "" }, ctx),
        "http://127.0.0.1:9931",
      );
      await until(
        ref.url!,
        (url) => url === "http://127.0.0.1:9931",
        within("the loopback URL", ctx),
      );
      assert.equal(ref.url!.value, "http://127.0.0.1:9931");
      assert.deepEqual(environment.requests, []);
    });
  } finally {
    if (oldUrl === undefined) {
      delete process.env.PI_ROAM_LLAMA_CPP_URL;
    } else {
      // eslint-disable-next-line require-atomic-updates -- Serialized cleanup restores the saved environment.
      process.env.PI_ROAM_LLAMA_CPP_URL = oldUrl;
    }
    await environment.close();
  }
});

it("ignores a stale router response after a newer URL refresh", async () => {
  assert.ok(k && fake);
  const slowStarted = Promise.withResolvers<undefined>();
  const releaseSlow = Promise.withResolvers<undefined>();
  const slow = await startFakeRouter((request, response) => {
    if (request.url === "/models") {
      slowStarted.resolve(undefined);
      void releaseSlow.promise.then(() => {
        if (!response.destroyed) {
          json(response, {
            data: [
              {
                id: "stale-model",
                status: { value: "unloaded" },
                context_length: 4096,
              },
            ],
          });
        }
      });
      return;
    }
    json(response, { models_autoload: true });
  });
  try {
    const { ann, provider } = await seededAdmin(k);
    await k.holding(ann, k.pi, provider, async (ref, ctx) => {
      await ref.setUrl!({ url: fake!.url }, ctx);
      await until(
        ref.url!,
        (url) => url === fake!.url,
        within("the initial fake router URL", ctx),
      );
      await waitForModels(
        ref,
        ctx,
        ["test-model"],
        "the initial fake router refresh",
      );
      assert.ok(fake!.requests.includes("/models"));
      await ref.setUrl!({ url: slow.url }, ctx);
      await until(
        ref.url!,
        (url) => url === slow.url,
        within("the slow router URL", ctx),
      );
      const started = await Promise.race([
        slowStarted.promise.then(() => true),
        new Promise<false>((resolve) => {
          setTimeout(() => resolve(false), 2000);
        }),
      ]);
      assert.equal(started, true, "the slow router received the request");

      const fakeBefore = fake!.requests.length;
      await ref.setUrl!({ url: fake!.url }, ctx);
      await until(
        ref.url!,
        (url) => url === fake!.url,
        within("the newer fake router URL", ctx),
      );
      await waitForModels(ref, ctx, ["test-model"], "the newer router refresh");
      assert.ok(fake!.requests.length > fakeBefore);
      const newer = ref.modelsRefreshedAt.value;
      releaseSlow.resolve(undefined);
      await new Promise((resolve) => {
        setTimeout(resolve, 50);
      });
      assert.deepEqual(ref.modelsRefreshedAt.value, newer);
      assert.equal(ref.url!.value, fake!.url);
      const models = await ref.models.watch(ctx);
      assert.deepEqual(
        models.value.rows.map(({ model }) => model),
        ["test-model"],
      );
      await models.stop();
    });
  } finally {
    releaseSlow.resolve(undefined);
    await slow.close();
  }
});

it("keeps the saved URL across a reload", async () => {
  assert.ok(k && fake);
  const { ann, provider } = await seededAdmin(k);
  await k.holding(ann, k.pi, provider, async (ref, ctx) => {
    await ref.setUrl!({ url: fake!.url }, ctx);
    await until(
      ref.url!,
      (url) => url === fake!.url,
      within("the fake router URL", ctx),
    );
    await waitForModels(ref, ctx, ["test-model"], "the fake router refresh");
    assert.ok(fake!.requests.includes("/models"));
    assert.equal(await ref.setUrl!({ url: `${fake!.url}/v1` }, ctx), fake!.url);
  });
  const beforeReload = fake!.requests.length;
  await k.reload();
  await k.holding(ann, k.pi, provider, async (ref, ctx) => {
    await until(
      ref.url!,
      (url) => url === fake!.url,
      within("the saved fake router URL", ctx),
    );
    await waitForModels(ref, ctx, ["test-model"], "the reloaded fake router");
    assert.equal(ref.url!.value, fake!.url);
    assert.ok(fake!.requests.length > beforeReload);
    const models = await ref.models.watch(ctx);
    assert.deepEqual(
      models.value.rows.map(({ model }) => model),
      ["test-model"],
    );
    await models.stop();
  });
});

it("gives a session worker the local router auth and Admin Settings methods", async () => {
  assert.ok(k && fake);
  const workspace = await k.workspace(session);
  const provider = await k.thingIn(workspace, "llama.cpp", { url: fake!.url });
  const ann = await k.person("Ann", workspace);
  await k.role(
    workspace,
    provider,
    { kind: "person", person: ann.person },
    "admin",
  );
  await k.holding(ann, workspace, provider, async (ref, ctx) => {
    await ref.setUrl!({ url: fake!.url }, ctx);
    await until(
      ref.url!,
      (url) => url === fake!.url,
      within("the worker fake router URL", ctx),
    );
    const before = fake!.requests.length;
    await ref.refreshModels!({}, ctx);
    assert.ok(fake!.requests.length > before);
    await until(
      ref.modelsRefreshedAt,
      ({ kind }) => kind === "refreshed",
      within("the worker fake router refresh", ctx),
    );
  });
  await k.role(workspace, provider, { kind: "agent", session }, "admin");
  await k.holding(
    { kind: "worker", session },
    workspace,
    provider,
    async (ref, ctx) => {
      const answer = await ref.authorize!({}, ctx);
      assert.equal(answer.auth.apiKey, "local");
      assert.equal(answer.auth.baseUrl, `${fake!.url}/v1`);
      assert.equal(typeof ref.setUrl, "function");
      assert.equal(typeof ref.refreshModels, "function");
      assert.equal(typeof ref.setPromptCache, "function");
    },
  );
});
