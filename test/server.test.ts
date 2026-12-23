// The live provider against a fake router: refresh, model rows, failure recovery and worker auth.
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

import { DEFAULT_REFRESH_SECONDS, LlamaCppModels } from "../contract.ts";
import { llamaCppPlugin } from "../plugin.ts";
import llamaServer from "../server.ts";
import { type FakeRouter, json, startFakeRouter } from "./fake-router.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const session = "llama-test" as SessionId;

let k: KindServer<typeof LlamaCppModels> | undefined;
let fake: FakeRouter | undefined;
let oldUrl: string | undefined;
let fail = false;

beforeEach(async () => {
  fail = false;
  oldUrl = process.env.PI_ROAM_LLAMA_CPP_URL;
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
  // eslint-disable-next-line require-atomic-updates -- Serialized setup replaces the router before assigning its URL.
  process.env.PI_ROAM_LLAMA_CPP_URL = fake.url;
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
  if (oldUrl === undefined) {
    delete process.env.PI_ROAM_LLAMA_CPP_URL;
  } else {
    process.env.PI_ROAM_LLAMA_CPP_URL = oldUrl;
  }
});

it("refreshes the catalog, lists models and keeps the last good catalog after a failure", async () => {
  assert.ok(k && fake);
  const ann = await k.person("Ann");
  const provider = await k.thingIn(k.pi, "llama.cpp");
  await k.role(k.pi, provider, { kind: "person", person: ann.person }, "admin");
  await k.holding(ann, k.pi, provider, async (ref, ctx) => {
    await until(
      ref.modelsRefreshedAt,
      ({ kind }) => kind === "refreshed",
      within("the first refresh", ctx),
    );
    assert.equal(ref.info.value.providerType, "llama.cpp");
    assert.equal(ref.info.value.catalog.kind, "listed");
    assert.equal(ref.url!.value, fake?.url);
    assert.equal(await ref.setUrl!({ url: `${fake?.url}/v1` }, ctx), fake?.url);
    const models = await ref.models.watch(ctx);
    assert.deepEqual(
      models.value.rows.map(({ model }) => model),
      ["test-model"],
    );
    assert.equal(models.value.moreAfter, false);
    await models.stop();
    const before = fake?.requests.length ?? 0;
    await ref.refreshModels!({}, ctx);
    assert.ok((fake?.requests.length ?? 0) > before);
  });

  fail = true;
  const other = await k.thingIn(k.pi, "llama.cpp offline");
  await k.role(k.pi, other, { kind: "person", person: ann.person }, "admin");
  // The offered catalog is shared by this singleton kind.
  await k.holding(ann, k.pi, other, async (ref, ctx) => {
    await assert.rejects(ref.refreshModels!({}, ctx), /router unavailable/);
    assert.equal(
      ref.info.value.catalog.kind,
      "listed",
      "the last good catalog stays available",
    );
  });
});

it("changes the router URL and restores the default with a blank value", async () => {
  assert.ok(k && fake);
  const other = await startFakeRouter((request, response) => {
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
  try {
    const ann = await k.person("Ann");
    const provider = await k.thingIn(k.pi, "llama.cpp");
    await k.role(
      k.pi,
      provider,
      { kind: "person", person: ann.person },
      "admin",
    );
    await k.holding(ann, k.pi, provider, async (ref, ctx) => {
      await until(
        ref.modelsRefreshedAt,
        ({ kind }) => kind === "refreshed",
        within("the first refresh", ctx),
      );
      assert.equal(
        await ref.setUrl!({ url: `${other.url}/v1` }, ctx),
        other.url,
      );
      await until(
        ref.url!,
        (url) => url === other.url,
        within("the new URL", ctx),
      );
      await until(
        ref.modelsRefreshedAt,
        ({ kind }) => kind === "refreshed",
        within("the new router", ctx),
      );
      const models = await ref.models.watch(ctx);
      assert.deepEqual(
        models.value.rows.map(({ model }) => model),
        ["other-model"],
      );
      await models.stop();
    });
    await k.reload();
    await k.holding(ann, k.pi, provider, async (ref, ctx) => {
      assert.equal(
        ref.url!.value,
        other.url,
        "the saved URL survives a provider reload",
      );
      await until(
        ref.modelsRefreshedAt,
        ({ kind }) => kind === "refreshed",
        within("the reloaded router", ctx),
      );
      assert.equal(await ref.setUrl!({ url: "" }, ctx), fake?.url);
      await until(
        ref.url!,
        (url) => url === fake?.url,
        within("the default URL", ctx),
      );
      await assert.rejects(
        ref.setUrl!({ url: "http://user:secret@example.com" }, ctx),
        /credentials/,
      );
    });
  } finally {
    await other.close();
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
    const ann = await k.person("Ann");
    const provider = await k.thingIn(k.pi, "llama.cpp");
    await k.role(
      k.pi,
      provider,
      { kind: "person", person: ann.person },
      "admin",
    );
    await k.holding(ann, k.pi, provider, async (ref, ctx) => {
      await until(
        ref.modelsRefreshedAt,
        ({ kind }) => kind === "refreshed",
        within("the initial refresh", ctx),
      );
      const initial = ref.modelsRefreshedAt.value;
      await ref.setUrl!({ url: slow.url }, ctx);
      const started = await Promise.race([
        slowStarted.promise.then(() => true),
        new Promise<false>((resolve) => {
          setTimeout(() => resolve(false), 2000);
        }),
      ]);
      assert.equal(started, true, "the slow router received the request");

      await ref.setUrl!({ url: fake!.url }, ctx);
      await until(
        ref.modelsRefreshedAt,
        (current) =>
          current.kind === "refreshed" &&
          (initial.kind !== "refreshed" || current.at > initial.at),
        within("the newer router refresh", ctx),
      );
      const newer = ref.modelsRefreshedAt.value;
      releaseSlow.resolve(undefined);
      await new Promise((resolve) => {
        setTimeout(resolve, 50);
      });
      assert.deepEqual(ref.modelsRefreshedAt.value, newer);
      assert.equal(ref.url!.value, fake?.url);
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

it("accepts an optional refresh interval when creating a provider", async () => {
  assert.ok(k && fake);
  const ann = await k.person("Ann");
  const provider = await k.thingIn(k.pi, "llama.cpp custom", {
    refreshSeconds: 60,
  });
  await k.role(k.pi, provider, { kind: "person", person: ann.person }, "admin");
  await k.holding(ann, k.pi, provider, async (ref, ctx) => {
    await until(
      ref.modelsRefreshedAt,
      ({ kind }) => kind === "refreshed",
      within("the first refresh", ctx),
    );
    assert.equal(ref.refreshSeconds!.value, 60);
    assert.equal(ref.url!.value, fake?.url);
  });
});

it("changes the refresh interval, applies it and preserves both settings across reload", async () => {
  assert.ok(k && fake);
  const ann = await k.person("Ann");
  const provider = await k.thingIn(k.pi, "llama.cpp");
  await k.role(k.pi, provider, { kind: "person", person: ann.person }, "admin");
  await k.holding(ann, k.pi, provider, async (ref, ctx) => {
    await until(
      ref.modelsRefreshedAt,
      ({ kind }) => kind === "refreshed",
      within("the first refresh", ctx),
    );
    assert.equal(ref.refreshSeconds!.value, DEFAULT_REFRESH_SECONDS);
    await assert.rejects(ref.setRefreshSeconds!({ refreshSeconds: 0 }, ctx));
    await assert.rejects(
      ref.setRefreshSeconds!({ refreshSeconds: 86_401 }, ctx),
    );

    const before = ref.modelsRefreshedAt.value;
    assert.equal(await ref.setRefreshSeconds!({ refreshSeconds: 1 }, ctx), 1);
    assert.equal(ref.refreshSeconds!.value, 1);
    assert.equal(ref.url!.value, fake?.url);
    await until(
      ref.modelsRefreshedAt,
      (current) =>
        current.kind === "refreshed" &&
        (before.kind !== "refreshed" || current.at > before.at),
      within("the one-second refresh", ctx),
    );

    const beforeUrl = ref.modelsRefreshedAt.value;
    await ref.setUrl!({ url: `${fake?.url}/v1` }, ctx);
    assert.equal(ref.refreshSeconds!.value, 1);
    await until(
      ref.modelsRefreshedAt,
      (current) =>
        current.kind === "refreshed" &&
        (beforeUrl.kind !== "refreshed" || current.at > beforeUrl.at),
      within("the URL change refresh", ctx),
    );
  });

  await k.reload();
  await k.holding(ann, k.pi, provider, async (ref) => {
    assert.equal(ref.refreshSeconds!.value, 1);
    assert.equal(ref.url!.value, fake?.url);
  });
});

it("gives a session worker the local router auth", async () => {
  assert.ok(k && fake);
  const workspace = await k.workspace(session);
  const provider = await k.thingIn(workspace, "llama.cpp");
  await k.holding(
    { kind: "worker", session },
    workspace,
    provider,
    async (ref, ctx) => {
      const answer = await ref.authorize!({}, ctx);
      assert.equal(answer.auth.apiKey, "local");
      assert.equal(answer.auth.baseUrl, `${fake?.url}/v1`);
      assert.equal(
        ref.refreshModels,
        undefined,
        "agents do not get Manage's refresh",
      );
    },
  );
});
