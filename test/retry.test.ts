// A router timeout schedules the documented retry instead of causing an immediate retry loop.
import assert from "node:assert/strict";
import { it } from "node:test";
import { fileURLToPath } from "node:url";

import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import {
  type KindServer,
  kindServer,
} from "@earendil-works/pi-roam/v1/testing";

import { LlamaCppModels } from "../contract.ts";
import { CATALOG_RETRY_MS } from "../models.ts";
import { llamaCppPlugin } from "../plugin.ts";
import llamaServer from "../server.ts";
import { type FakeRouter, startFakeRouter } from "./fake-router.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const nativeTimeout = AbortSignal.timeout;
const nativeSetTimeout = globalThis.setTimeout;

it("schedules a delayed retry after a timeout", async () => {
  const delays: number[] = [];
  let k: KindServer<typeof LlamaCppModels> | undefined;
  let fake: FakeRouter | undefined;
  const oldUrl = process.env.PI_ROAM_LLAMA_CPP_URL;
  AbortSignal.timeout = (ms) => nativeTimeout(Math.min(ms, 20));
  globalThis.setTimeout = ((
    handler: (...args: unknown[]) => void,
    ms?: number,
    ...args: unknown[]
  ) => {
    delays.push(ms ?? 0);
    return nativeSetTimeout(handler, ms, ...args);
  }) as typeof setTimeout;
  try {
    fake = await startFakeRouter(() => {});
    // eslint-disable-next-line require-atomic-updates -- Serialized setup; finally restores the environment.
    process.env.PI_ROAM_LLAMA_CPP_URL = fake.url;
    k = await kindServer(
      { name: llamaCppPlugin.name, root: ROOT, server: llamaServer },
      LlamaCppModels,
      context,
    );
    const deadline = Date.now() + 2000;
    const retryScheduled = () =>
      delays.some(
        (ms) => ms >= CATALOG_RETRY_MS - 1000 && ms <= CATALOG_RETRY_MS,
      );
    while (!retryScheduled() && Date.now() < deadline) {
      // eslint-disable-next-line no-await-in-loop -- Each poll starts after the previous delay.
      await new Promise((resolve) => {
        nativeSetTimeout(resolve, 10);
      });
    }
    assert.ok(retryScheduled(), `retry delays seen: ${delays.join(", ")}`);
  } finally {
    await k?.close();
    await fake?.close();
    AbortSignal.timeout = nativeTimeout;
    globalThis.setTimeout = nativeSetTimeout;
    if (oldUrl === undefined) {
      delete process.env.PI_ROAM_LLAMA_CPP_URL;
    } else {
      // eslint-disable-next-line require-atomic-updates -- Serialized cleanup restores the saved environment.
      process.env.PI_ROAM_LLAMA_CPP_URL = oldUrl;
    }
  }
});
