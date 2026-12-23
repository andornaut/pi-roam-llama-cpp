// The router's event stream: which events count, and that each one and a router restart refresh the live catalog.
import assert from "node:assert/strict";
import type { ServerResponse } from "node:http";
import { it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { kindServer } from "@earendil-works/pi-roam/v1/testing";

import { LlamaCppModels } from "../contract.ts";
import { llamaCppPlugin } from "../plugin.ts";
import {
  changesCatalog,
  followRouterEvents,
  sseReader,
} from "../router-events.ts";
import llamaServer from "../server.ts";
import { json, startFakeRouter } from "./fake-router.ts";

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

it("refreshes at the start, after an event and when the stream opens again, and not in between", async () => {
  const streams: ServerResponse[] = [];
  const router = await startFakeRouter((request, response) => {
    if (request.url === "/models/sse") {
      openStream(response);
      streams.push(response);
    } else {
      json(
        response,
        request.url === "/models" ? { data: [] } : { models_autoload: true },
      );
    }
  });
  const reads = () => router.requests.filter((url) => url === "/models").length;
  const oldUrl = process.env.PI_ROAM_LLAMA_CPP_URL;
  process.env.PI_ROAM_LLAMA_CPP_URL = router.url;
  const k = await kindServer(
    { name: llamaCppPlugin.name, root: ROOT, server: llamaServer },
    LlamaCppModels,
    context,
  );
  try {
    assert.ok(await eventually(() => reads() === 1 && streams.length === 1));
    streams[0]!.write(
      'data: {"model":"a","event":"model_status","data":{"status":"loading"}}\n\n',
    );
    await delay(800);
    assert.equal(reads(), 1);

    // Two events of one action are one refresh.
    streams[0]!.write('data: {"model":"*","event":"models_reload"}\n\n');
    streams[0]!.write('data: {"model":"a","event":"model_remove"}\n\n');
    assert.ok(await eventually(() => reads() === 2));
    await delay(800);
    assert.equal(reads(), 2);

    // A stream that ends and opens again may be a restarted router.
    streams[0]!.end();
    assert.ok(await eventually(() => streams.length === 2 && reads() === 3));
  } finally {
    await k.close();
    await router.close();
    if (oldUrl === undefined) {
      delete process.env.PI_ROAM_LLAMA_CPP_URL;
    } else {
      // eslint-disable-next-line require-atomic-updates -- Serialized cleanup restores the saved environment.
      process.env.PI_ROAM_LLAMA_CPP_URL = oldUrl;
    }
  }
});
