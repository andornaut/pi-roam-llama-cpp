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
import { seededProvider } from "./provider-helpers.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const nativeNow = Date.now;
const nativeTimeout = AbortSignal.timeout;
const nativeSetTimeout = globalThis.setTimeout;

it("schedules a delayed retry after a timeout", async (t) => {
  let k: KindServer<typeof LlamaCppModels> | undefined;
  let fake: FakeRouter | undefined;
  let requestSeen = false;
  const waitFor = async (done: () => boolean) => {
    const deadline = nativeNow() + 5000;
    while (!done() && nativeNow() < deadline) {
      // eslint-disable-next-line no-await-in-loop -- Each poll starts after the previous delay.
      await new Promise((resolve) => {
        nativeSetTimeout(resolve, 10);
      });
    }
    return done();
  };
  AbortSignal.timeout = (ms) => nativeTimeout(Math.min(ms, 20));
  try {
    fake = await startFakeRouter((request, response) => {
      if (request.url === "/models/sse") {
        response.writeHead(404);
        response.end();
        return;
      }
      if (request.url === "/models") {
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
      t.mock.timers.enable({
        apis: ["setTimeout", "Date"],
        now: nativeNow(),
      });
      await ref.setUrl!({ url: fake!.url }, ctx);
      t.mock.timers.tick(0);
      assert.ok(
        await waitFor(() => requestSeen),
        `fake router requests: ${fake!.requests.join(", ")}`,
      );
      assert.ok(
        await waitFor(() => ref.info.value.catalog.kind === "failed"),
        "the fake router request timed out",
      );
      const requests = () =>
        fake!.requests.filter((url) => url === "/models").length;
      assert.equal(requests(), 1, "no immediate retry");
      t.mock.timers.tick(CATALOG_RETRY_MS - 1);
      assert.equal(requests(), 1, "the retry waited for the full delay");
      t.mock.timers.tick(1);
      assert.ok(
        await waitFor(() => requests() > 1),
        `fake router requests: ${fake!.requests.join(", ")}`,
      );
    });
  } finally {
    t.mock.timers.reset();
    await k?.close();
    await fake?.close();
    AbortSignal.timeout = nativeTimeout;
  }
});
