// Router URL handling, model selection, metadata conversion and thinking detection against a fake router.
import assert from "node:assert/strict";
import { afterEach, it } from "node:test";

import {
  type ChatModel,
  inferenceUrl,
  normalizeServerUrl,
  readRouterCatalog,
  serverUrlFromEnv,
  thinkingFromProps,
} from "../catalog.ts";
import { type FakeRouter, json, startFakeRouter } from "./fake-router.ts";

let fake: FakeRouter | undefined;
afterEach(async () => {
  await fake?.close();
  // eslint-disable-next-line require-atomic-updates -- Serialized cleanup clears the router after it closes.
  fake = undefined;
});

it("normalizes router and inference URLs and reads the owner endpoint", () => {
  assert.equal(
    normalizeServerUrl(" http://llamacpp.invalid:8080/v1/ "),
    "http://llamacpp.invalid:8080",
  );
  assert.equal(
    inferenceUrl("http://llamacpp.invalid:8080/v1"),
    "http://llamacpp.invalid:8080/v1",
  );
  assert.equal(
    serverUrlFromEnv({
      PI_ROAM_LLAMA_CPP_URL: "http://llamacpp.invalid:8080/v1",
    }),
    "http://llamacpp.invalid:8080",
  );
  assert.equal(serverUrlFromEnv({}), "http://127.0.0.1:9931");
  assert.throws(() => normalizeServerUrl("file:///tmp/model"), /http or https/);
  assert.throws(
    () => normalizeServerUrl("http://user:secret@llamacpp.invalid:8080"),
    /credentials/,
  );
});

it("lists selectable chat models with context, images and thinking metadata", async () => {
  fake = await startFakeRouter((request, response) => {
    const url = new URL(request.url ?? "", "http://router");
    if (url.pathname === "/models") {
      json(response, {
        data: [
          {
            id: "loaded",
            status: { value: "loaded", args: ["--ctx-size", "4096"] },
            architecture: {
              input_modalities: ["text"],
              output_modalities: ["text"],
            },
            source: "preset",
          },
          {
            id: "sleeping",
            status: { value: "sleeping" },
            context_length: 8192,
            architecture: {
              input_modalities: ["text", "image"],
              output_modalities: ["text"],
            },
            source: "preset",
          },
          {
            id: "unloaded",
            status: { value: "unloaded" },
            context_length: 16384,
            source: "preset",
          },
          {
            id: "failed",
            status: { value: "unloaded", failed: true },
            source: "preset",
          },
          {
            id: "decision",
            status: { value: "loaded" },
            architecture: { output_modalities: ["decisions"] },
          },
        ],
      });
      return;
    }
    if (
      url.pathname === "/props" &&
      url.searchParams.get("model") === "loaded"
    ) {
      json(response, {
        chat_template: "{% if enable_thinking %}think{% endif %}",
      });
      return;
    }
    if (
      url.pathname === "/props" &&
      url.searchParams.get("model") === "sleeping"
    ) {
      json(response, {
        chat_template_caps: {
          reasoning_effort_levels: ["none", "low", "medium"],
        },
      });
      return;
    }
    if (url.pathname === "/props") {
      json(response, { models_autoload: true });
      return;
    }
    json(response, { error: { message: "not found" } }, 404);
  });

  const models = await readRouterCatalog(fake.url);
  assert.deepEqual(
    models.map(({ id }) => id),
    ["loaded", "sleeping", "unloaded"],
  );
  const [loaded, sleeping, unloaded] = models;
  assert.equal(loaded?.contextWindow, 4096);
  assert.equal(loaded?.maxTokens, 4096);
  assert.equal(loaded?.reasoning, true);
  assert.equal(
    (loaded?.compat as { thinkingFormat?: string })?.thinkingFormat,
    "qwen-chat-template",
  );
  assert.deepEqual(sleeping?.input, ["text", "image"]);
  assert.equal(sleeping?.contextWindow, 8192);
  assert.equal(sleeping?.reasoning, true);
  assert.equal(sleeping?.thinkingLevelMap?.low, "low");
  assert.equal(sleeping?.thinkingLevelMap?.high, null);
  assert.equal(unloaded?.contextWindow, 16384);
  assert.equal(unloaded?.reasoning, false);
  assert.equal(unloaded?.baseUrl, `${fake.url}/v1`);
  assert.equal(unloaded?.label, "preset");
});

it("omits unloaded models without autoload and retains previous metadata for them with autoload", async () => {
  let autoload = false;
  fake = await startFakeRouter((request, response) => {
    if (request.url === "/models") {
      json(response, {
        data: [
          {
            id: "unloaded",
            status: { value: "unloaded" },
            context_length: 16384,
          },
        ],
      });
      return;
    }
    json(response, { models_autoload: autoload });
  });
  assert.deepEqual(await readRouterCatalog(fake.url), []);

  const previous = {
    id: "unloaded",
    name: "unloaded",
    api: "openai-completions",
    provider: "llama.cpp",
    baseUrl: `${fake.url}/v1`,
    reasoning: true,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 32768,
    maxTokens: 32768,
    compat: { thinkingFormat: "qwen-chat-template" },
  } as ChatModel;
  autoload = true;
  const models = await readRouterCatalog(
    fake.url,
    new Map([["unloaded", previous]]),
  );
  assert.equal(models.length, 1);
  assert.equal(models[0]?.reasoning, true);
  assert.equal(models[0]?.contextWindow, 32768);
  assert.equal(
    (models[0]?.compat as { thinkingFormat?: string })?.thinkingFormat,
    "qwen-chat-template",
  );
});

it("reads effort levels and rejects an invalid catalog", async () => {
  const thinking = thinkingFromProps({
    chat_template_caps: {
      reasoning_effort_levels: ["none", "medium", "xhigh"],
    },
  });
  assert.equal(thinking.reasoning, true);
  assert.equal(thinking.thinkingLevelMap?.off, "none");
  assert.equal(thinking.thinkingLevelMap?.medium, "medium");
  assert.equal(thinking.thinkingLevelMap?.low, null);
  assert.equal(
    (thinking.compat as { thinkingFormat?: string }).thinkingFormat,
    "chat-template",
  );

  fake = await startFakeRouter((_request, response) =>
    json(response, { data: "not-a-list" }),
  );
  await assert.rejects(readRouterCatalog(fake.url), /invalid model catalog/);
});
