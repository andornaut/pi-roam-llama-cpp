import assert from "node:assert/strict";
import { it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  BACKGROUND_CONTEXT as context,
  until,
} from "@earendil-works/pi-roam/v1";
import {
  type KindServer,
  kindServer,
  within,
} from "@earendil-works/pi-roam/v1/testing";

import { LlamaCppModels } from "../contract.ts";
import { CATALOG_RETRY_MS } from "../models.ts";
import { llamaCppPlugin } from "../plugin.ts";
import llamaServer from "../server.ts";
import { type FakeRouter, startFakeRouter } from "./fake-router.ts";
import { seededProvider } from "./provider-helpers.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const nativeTimeout = AbortSignal.timeout;
const nativeSetTimeout = globalThis.setTimeout;

it("schedules a delayed retry after a timeout", async () => {
  const delays: number[] = [];
  let k: KindServer<typeof LlamaCppModels> | undefined;
  let fake: FakeRouter | undefined;
  let requestSeen = false;
  let requestDelayCount = 0;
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
    fake = await startFakeRouter((request) => {
      if (request.url === "/models") {
        if (!requestSeen) {
          requestDelayCount = delays.length;
        }
        requestSeen = true;
      }
    });
    k = await kindServer(
      { name: llamaCppPlugin.name, root: ROOT, server: llamaServer },
      LlamaCppModels,
      context,
    );
    const ann = await k.person("Ann");
    const provider = await seededProvider(k);
    await k.role(
      k.pi,
      provider,
      { kind: "person", person: ann.person },
      "admin",
    );
    await k.holding(ann, k.pi, provider, async (ref, ctx) => {
      await ref.setUrl!({ url: fake!.url }, ctx);
      await until(
        ref.url!,
        (url) => url === fake!.url,
        within("the fake router URL", ctx),
      );
      await until(
        ref.modelsRefreshedAt,
        ({ kind }) => kind === "never",
        within("the reset catalog", ctx),
      );
      const waitFor = async (done: () => boolean) => {
        const deadline = Date.now() + 2000;
        while (!done() && Date.now() < deadline) {
          // eslint-disable-next-line no-await-in-loop -- Each poll starts after the previous delay.
          await new Promise((resolve) => {
            nativeSetTimeout(resolve, 10);
          });
        }
        return done();
      };
      assert.ok(
        await waitFor(() => requestSeen),
        `fake router requests: ${fake!.requests.join(", ")}`,
      );
      assert.ok(
        await waitFor(() => ref.info.value.catalog.kind === "failed"),
        "the fake router request timed out",
      );
      const retryScheduled = () =>
        delays
          .slice(requestDelayCount)
          .some(
            (ms) => ms >= CATALOG_RETRY_MS - 1000 && ms <= CATALOG_RETRY_MS,
          );
      assert.ok(
        await waitFor(retryScheduled),
        `retry delays seen from ${requestDelayCount}: ` +
          `${delays.slice(requestDelayCount).join(", ")}; ` +
          `requests: ${fake!.requests.join(", ")}`,
      );
      assert.equal(
        fake!.requests.filter((url) => url === "/models").length,
        1,
        "only the fake router timeout is measured",
      );
    });
  } finally {
    await k?.close();
    await fake?.close();
    AbortSignal.timeout = nativeTimeout;
    globalThis.setTimeout = nativeSetTimeout;
  }
});
