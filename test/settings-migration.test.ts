// Stored settings migrations: original defaults and custom intervals survive the current table history.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";

import {
  BACKGROUND_CONTEXT as context,
  createHost,
  defineFacet,
  type Facet,
  type Host,
  method,
  nul,
  obj,
  openStore,
  type PiRoamPrincipal,
  Server,
  sqliteBackend,
  unknown,
} from "@earendil-works/pi-roam/v1";
import {
  callerKey,
  openNodeSqliteDatabase,
} from "@earendil-works/pi-roam/v1/server";

import { DEFAULT_REFRESH_SECONDS, RouterUrl } from "../contract.ts";
import { Urls, UrlsV1, UrlsV2 } from "../models.ts";
import { llamaCppPlugin } from "../plugin.ts";

const SettingsStore = llamaCppPlugin.local("settings-store", {
  version: 1,
  params: {},
  members: {
    put: method(obj({ url: RouterUrl }), nul()),
    get: method(obj({}), unknown()),
  },
});

const oldFacet = defineFacet((host) => {
  host.serve(SettingsStore, (_params, self) => {
    const urls = self.table(UrlsV1);
    return {
      put: ({ url }: { readonly url: string }, ctx) =>
        self.tx(async (tx) => {
          tx.put(urls, { id: "local", url });
          return null;
        }, ctx),
      get: (_args, ctx) =>
        self.tx(async (tx) => tx.get(urls, { id: "local" }), ctx),
    };
  });
});

const v2Facet = defineFacet((host) => {
  host.serve(SettingsStore, (_params, self) => {
    const urls = self.table(UrlsV2);
    return {
      put: ({ url }: { readonly url: string }, ctx) =>
        self.tx(async (tx) => {
          tx.put(urls, { id: "local", url, refreshSeconds: 60 });
          return null;
        }, ctx),
      get: (_args, ctx) =>
        self.tx(async (tx) => tx.get(urls, { id: "local" }), ctx),
    };
  });
});

const newFacet = defineFacet((host) => {
  host.serve(SettingsStore, (_params, self) => {
    const urls = self.table(Urls);
    return {
      put: ({ url }: { readonly url: string }, ctx) =>
        self.tx(async (tx) => {
          tx.put(urls, {
            id: "local",
            url,
            refreshSeconds: DEFAULT_REFRESH_SECONDS,
          });
          return null;
        }, ctx),
      get: (_args, ctx) =>
        self.tx(async (tx) => tx.get(urls, { id: "local" }), ctx),
    };
  });
});

it("preserves the original default and URL through the current migration", async () => {
  const directory = await mkdtemp(join(tmpdir(), "llama-settings-"));
  const path = join(directory, "store.sqlite");
  try {
    await on(path, oldFacet, async (host) => {
      const store = await host.get(SettingsStore, {}, context);
      await store.put({ url: "http://llamacpp.invalid:8080" }, context);
    });
    await on(path, newFacet, async (host) => {
      const store = await host.get(SettingsStore, {}, context);
      assert.deepEqual(await store.get({}, context), {
        id: "local",
        url: "http://llamacpp.invalid:8080",
        refreshSeconds: 300,
      });
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("preserves a custom refresh interval through the current migration", async () => {
  const directory = await mkdtemp(join(tmpdir(), "llama-settings-"));
  const path = join(directory, "store.sqlite");
  try {
    await on(path, v2Facet, async (host) => {
      const store = await host.get(SettingsStore, {}, context);
      await store.put({ url: "http://llamacpp.invalid:8080" }, context);
    });
    await on(path, newFacet, async (host) => {
      const store = await host.get(SettingsStore, {}, context);
      assert.deepEqual(await store.get({}, context), {
        id: "local",
        url: "http://llamacpp.invalid:8080",
        refreshSeconds: 60,
      });
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

/** A host on `path` with `facet` loaded, for `work`, closed afterward. */
async function on(
  path: string,
  facet: Facet<PiRoamPrincipal>,
  work: (host: Host<PiRoamPrincipal>) => Promise<void>,
): Promise<void> {
  const store = await openStore(
    sqliteBackend(await openNodeSqliteDatabase(path)),
    context,
  );
  const host = createHost<PiRoamPrincipal>({
    address: Server(),
    principal: { kind: "server" },
    principalKey: callerKey,
    store,
    onError: (error) => assert.fail(error.kind),
  });
  try {
    await host.load([{ name: llamaCppPlugin.name, facet }], context);
    await work(host);
  } finally {
    await host.close(context);
    await store.close(context);
  }
}
