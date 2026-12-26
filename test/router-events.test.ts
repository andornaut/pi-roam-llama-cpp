import assert from "node:assert/strict";
import type { ServerResponse } from "node:http";
import { it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import {
  BACKGROUND_CONTEXT as context,
  until,
} from "@earendil-works/pi-roam/v1";
import { kindServer, within } from "@earendil-works/pi-roam/v1/testing";

import { LlamaCppModels } from "../contract.ts";
import { llamaCppPlugin } from "../plugin.ts";
import {
  changesCatalog,
  followRouterEvents,
  MAX_TIMER_DELAY_MS,
  retryAfterMs,
  sseReader,
  waitForRetry,
} from "../router-events.ts";
import llamaServer from "../server.ts";
import { json, startFakeRouter } from "./fake-router.ts";
import { seededAdmin, waitForModels } from "./provider-helpers.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

/** Waits until `done` holds, for at most ten seconds, and answers whether it does. */
async function eventually(
  done: () => boolean,
  deadline = Date.now() + 10_000,
): Promise<boolean> {
  if (done() || Date.now() > deadline) {
    return done();
  }
  await delay(20);
  return eventually(done, deadline);
}

const openStream = (response: ServerResponse) => {
  response.writeHead(200, { "Content-Type": "text/event-stream" });
  response.flushHeaders();
};

it("counts only the events that change what is listed", () => {
  for (const event of [
    { model: "*", event: "models_reload" },
    { model: "a", event: "model_remove" },
    { model: "a", event: "download_finished" },
    { model: "a", event: "model_status", data: { status: "loaded" } },
    { model: "a", event: "status_change", data: { status: "unloaded" } },
  ]) {
    assert.equal(changesCatalog(event), true, JSON.stringify(event));
  }
  for (const event of [
    null,
    "models_reload",
    { model: "a", event: "model_status" },
    { model: "a", event: "model_status", data: { status: "loading" } },
    { model: "a", event: "model_status", data: { status: "sleeping" } },
    { model: "a", event: "download_progress", data: {} },
    { model: "a", event: "model_memory", data: { status: "measured" } },
  ]) {
    assert.equal(changesCatalog(event), false, JSON.stringify(event));
  }
});

it("reads events split over chunks, with comments and either line ending", () => {
  const events: string[] = [];
  const read = sseReader((data) => events.push(data));
  read(': hello\n\ndata: {"a"');
  read(":1}\r\n\r");
  read("\ndata: one\ndata: two\n\ndata: unfinished\n");
  assert.deepEqual(events, ['{"a":1}', "one\ntwo"]);
});

it("tells a router without the stream from one that fails", async () => {
  let status = 404;
  const router = await startFakeRouter((_request, response) =>
    json(response, {}, status),
  );
  const handler = {
    opened: () => assert.fail("opened"),
    changed: () => assert.fail("changed"),
  };
  const { signal } = new AbortController();
  try {
    assert.equal(
      await followRouterEvents(router.url, handler, signal),
      "unsupported",
    );
    status = 503;
    assert.equal(
      await followRouterEvents(router.url, handler, signal),
      "ended",
    );
  } finally {
    await router.close();
  }
  assert.equal(await followRouterEvents(router.url, handler, signal), "ended");
});

it("parses Retry-After seconds and HTTP-dates with invalid fallback", () => {
  const now = Date.parse("Thu, 01 Jan 1970 00:00:30 GMT");
  assert.equal(retryAfterMs("2", now), 2000);
  assert.equal(retryAfterMs([" 3 "], now), 3000);
  assert.equal(retryAfterMs("Thu, 01 Jan 1970 00:01:00 GMT", now), 30_000);
  assert.equal(retryAfterMs("1970-01-01T00:01:00Z", now), undefined);
  assert.equal(retryAfterMs("Wed, 31 Dec 1969 23:59:59 GMT", now), 0);
  assert.equal(retryAfterMs("1.5", now), undefined);
  assert.equal(retryAfterMs("-1", now), undefined);
  assert.equal(retryAfterMs("9007199254741", now), undefined);
  assert.equal(retryAfterMs("not-a-date", now), undefined);
  assert.equal(retryAfterMs("not-a-date GMT", now), undefined);
  assert.equal(retryAfterMs(undefined, now), undefined);
});

it("keeps Retry-After waits within the Node timer limit", async () => {
  const delays: number[] = [];
  const wait = (milliseconds: number) => {
    delays.push(milliseconds);
    return Promise.resolve();
  };
  const { signal } = new AbortController();

  await waitForRetry(MAX_TIMER_DELAY_MS, signal, wait);
  await waitForRetry(MAX_TIMER_DELAY_MS + 1, signal, wait);

  assert.deepEqual(delays, [MAX_TIMER_DELAY_MS, MAX_TIMER_DELAY_MS, 1]);
});

it("retries transient stream responses and keeps 404 unsupported", async () => {
  let status = 408;
  let header: string | undefined;
  const router = await startFakeRouter((_request, response) => {
    response.writeHead(status, {
      "Content-Type": "application/json",
      ...(header === undefined ? {} : { "Retry-After": header }),
    });
    response.end("{}");
  });
  const handler = {
    opened: () => assert.fail("opened"),
    changed: () => assert.fail("changed"),
  };
  const delays: (number | undefined)[] = [];
  const { signal } = new AbortController();
  const ask = () =>
    followRouterEvents(router.url, handler, signal, (milliseconds) =>
      delays.push(milliseconds),
    );
  try {
    assert.equal(await ask(), "ended");
    status = 429;
    assert.equal(await ask(), "ended");
    header = "2";
    assert.equal(await ask(), "ended");
    header = "invalid GMT";
    assert.equal(await ask(), "ended");
    status = 404;
    header = undefined;
    assert.equal(await ask(), "unsupported");
    assert.deepEqual(delays, [undefined, undefined, 2000, undefined]);
  } finally {
    await router.close();
  }
});

it("reports when a router does not support automatic updates", async () => {
  const router = await startFakeRouter((request, response) => {
    if (request.url === "/models/sse") {
      json(response, {}, 404);
      return;
    }
    json(
      response,
      request.url === "/models"
        ? {
            data: [
              {
                id: "unsupported-model",
                status: { value: "unloaded" },
                context_length: 4096,
              },
            ],
          }
        : { models_autoload: true },
    );
  });
  const k = await kindServer(
    { name: llamaCppPlugin.name, root: ROOT, server: llamaServer },
    LlamaCppModels,
    context,
  );
  try {
    const { ann, provider } = await seededAdmin(k);
    await k.holding(ann, k.pi, provider, async (ref, ctx) => {
      await ref.setUrl!({ url: router.url }, ctx);
      await until(
        ref.url!,
        (url) => url === router.url,
        within("the fake router URL", ctx),
      );
      await waitForModels(
        ref,
        ctx,
        ["unsupported-model"],
        "the fake router refresh",
      );
      await until(
        ref.routerStatus!,
        ({ events }) => events === "unsupported",
        within("the unsupported event stream", ctx),
      );
      assert.equal(ref.url!.value, router.url);
      assert.ok(router.requests.includes("/models"));
      assert.ok(router.requests.includes("/models/sse"));
      assert.equal(ref.routerStatus!.value.catalogStale, false);
    });
  } finally {
    await k.close();
    await router.close();
  }
});

it("refreshes at the start, after an event and when the stream opens again, and not in between", async () => {
  const streams: ServerResponse[] = [];
  let listed: readonly string[] = ["initial-model"];
  const router = await startFakeRouter((request, response) => {
    if (request.url === "/models/sse") {
      openStream(response);
      streams.push(response);
    } else {
      json(
        response,
        request.url === "/models"
          ? {
              data: listed.map((id) => ({
                id,
                status: { value: "unloaded" },
                context_length: 4096,
              })),
            }
          : { models_autoload: true },
      );
    }
  });
  const reads = () => router.requests.filter((url) => url === "/models").length;
  const k = await kindServer(
    { name: llamaCppPlugin.name, root: ROOT, server: llamaServer },
    LlamaCppModels,
    context,
  );
  try {
    const { ann, provider } = await seededAdmin(k);
    await k.holding(ann, k.pi, provider, async (ref, ctx) => {
      await ref.setUrl!({ url: router.url }, ctx);
      await until(
        ref.url!,
        (url) => url === router.url,
        within("the fake router URL", ctx),
      );
      await waitForModels(
        ref,
        ctx,
        ["initial-model"],
        "the initial fake router refresh",
      );
      assert.ok(await eventually(() => reads() === 1 && streams.length === 1));
      assert.ok(router.requests.includes("/models"));
      assert.ok(router.requests.includes("/models/sse"));

      const beforeLoading = ref.modelsRefreshedAt.value;
      streams[0]!.write(
        'data: {"model":"a","event":"model_status","data":{"status":"loading"}}\n\n',
      );
      await delay(800);
      assert.equal(reads(), 1);
      assert.deepEqual(ref.modelsRefreshedAt.value, beforeLoading);

      // Events within the settle window share one refresh.
      listed = ["event-model"];
      streams[0]!.write('data: {"model":"*","event":"models_reload"}\n\n');
      streams[0]!.write('data: {"model":"a","event":"model_remove"}\n\n');
      assert.ok(await eventually(() => reads() === 2));
      await waitForModels(ref, ctx, ["event-model"], "the event refresh");
      await delay(800);
      assert.equal(reads(), 2);

      // A stream that ends and opens again may be a restarted router.
      listed = ["reconnect-model"];
      streams[0]!.end();
      assert.ok(await eventually(() => streams.length === 2 && reads() === 3));
      await waitForModels(
        ref,
        ctx,
        ["reconnect-model"],
        "the reconnect refresh",
      );
    });
  } finally {
    await k.close();
    await router.close();
  }
});

it("reconnects after 408 and honors a 429 Retry-After delay", async () => {
  let streamRequests = 0;
  let firstAt = 0;
  let secondAt = 0;
  let thirdAt = 0;
  const router = await startFakeRouter((request, response) => {
    if (request.url === "/models/sse") {
      streamRequests++;
      if (streamRequests === 1) {
        firstAt = Date.now();
        json(response, {}, 408);
      } else if (streamRequests === 2) {
        secondAt = Date.now();
        response.writeHead(429, {
          "Content-Type": "application/json",
          "Retry-After": "1",
        });
        response.end("{}");
      } else {
        thirdAt = Date.now();
        openStream(response);
      }
      return;
    }
    json(
      response,
      request.url === "/models" ? { data: [] } : { models_autoload: true },
    );
  });
  const k = await kindServer(
    { name: llamaCppPlugin.name, root: ROOT, server: llamaServer },
    LlamaCppModels,
    context,
  );
  try {
    const { ann, provider } = await seededAdmin(k);
    await k.holding(ann, k.pi, provider, async (ref, ctx) => {
      await ref.setUrl!({ url: router.url }, ctx);
      assert.ok(
        await eventually(() => streamRequests === 2, Date.now() + 8000),
        "the 408 response reconnects after the default delay",
      );
      assert.ok(secondAt - firstAt >= 4000);
      assert.ok(
        await eventually(() => streamRequests === 3, Date.now() + 3500),
        "the 429 response honors Retry-After",
      );
      assert.ok(thirdAt - secondAt >= 700);
      await until(
        ref.routerStatus!,
        ({ events }) => events === "supported",
        within("the reconnected event stream", ctx),
      );
    });
  } finally {
    await k.close();
    await router.close();
  }
});
