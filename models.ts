// The live llama.cpp catalog and model provider on the server. Each provider stores its router URL; a blank URL uses
// the environment/default. Changing it resets the catalog and immediately fetches the new router.
import { setTimeout as delay } from "node:timers/promises";

import {
  BACKGROUND_CONTEXT,
  type Context,
  epochOf,
  evolve,
  evolveTable,
  type FacetHost,
  int,
  invalid,
  json,
  method,
  nul,
  obj,
  type PiRoamPrincipal,
  reportError,
  str,
  unknown,
  type Writable,
} from "@earendil-works/pi-roam/v1";
import {
  DEFAULT_PROMPT_CACHE,
  ModelCatalog,
  ModelId,
  type ModelProviderInfo,
  ModelsRefreshedAt,
  PromptCache,
} from "@earendil-works/pi-roam/v1/providers";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import {
  CheckSchedule,
  modelDefinition,
  modelInfo,
  ModelRows,
  modelRows,
  setPromptCache,
} from "@earendil-works/pi-roam/v1/server/providers";

import {
  type ChatModel,
  inferenceUrl,
  normalizeServerUrl,
  readRouterCatalog,
  serverUrlFromEnv,
} from "./catalog.ts";
import {
  DEFAULT_REFRESH_SECONDS,
  LLAMA_PROVIDER,
  LlamaCppModels,
  RefreshSeconds,
  RouterUrl,
} from "./contract.ts";
import { messages } from "./messages.ts";
import { llamaCppPlugin } from "./plugin.ts";
import { followRouterEvents } from "./router-events.ts";

export const CATALOG_REFRESH_MS = DEFAULT_REFRESH_SECONDS * 1000;
export const CATALOG_RETRY_MS = 30 * 1000;
/** How long after the event stream ended it is opened again: a restarted router is noticed soon. */
const EVENTS_RETRY_MS = 5 * 1000;
/** How long after a router event the catalog is read: one action may send several. */
const EVENT_SETTLE_MS = 500;

/** Version 1 of the stored router settings, before the refresh interval was editable. */
export const UrlsV1 = llamaCppPlugin.table("urls", {
  version: 1,
  columns: { id: str(), url: json(RouterUrl, { version: 1 }) },
  key: ["id"],
});

const V2_DEFAULT_REFRESH_SECONDS = 5 * 60;

/** Version 2: the stored URL plus its shared refresh interval, with its original default preserved. */
export const UrlsV2 = evolveTable(UrlsV1, (t) =>
  t.add("refreshSeconds", int({ default: V2_DEFAULT_REFRESH_SECONDS })),
);

/** Version 3: defaults new rows to one hour and copies every existing interval unchanged. */
export const Urls = evolveTable(UrlsV2, (t) =>
  t
    .rename("refreshSeconds", "refreshSecondsV2")
    .add("refreshSeconds", int({ default: DEFAULT_REFRESH_SECONDS }))
    .rows((row) => ({ refreshSeconds: row.refreshSecondsV2 }))
    .drop("refreshSecondsV2"),
);
const URL_ID = "local";

/** Version 1 of the offered catalog, before URL editing. */
const LlamaModelsOfferedV1 = llamaCppPlugin.local("models-offered", {
  version: 1,
  params: {},
  members: {
    rows: ModelRows,
    catalog: ModelCatalog,
    refreshedAt: ModelsRefreshedAt,
    definition: method(obj({ model: ModelId }), unknown()),
    refresh: method(obj({})),
  },
});

/** Version 2: the offered catalog plus its editable URL and removal cleanup. */
export const LlamaModelsOfferedV2 = evolve(LlamaModelsOfferedV1, (e) =>
  e
    .addState("url", RouterUrl)
    .addMethod("setUrl", obj({ url: RouterUrl }), RouterUrl)
    .addMethod("remove", obj({}), nul()),
);

/** Version 3: the offered catalog plus its shared refresh interval. */
export const LlamaModelsOffered = evolve(LlamaModelsOfferedV2, (e) =>
  e
    .addState("refreshSeconds", RefreshSeconds)
    .addMethod(
      "setRefreshSeconds",
      obj({ refreshSeconds: RefreshSeconds }),
      RefreshSeconds,
    ),
);

const PromptCacheValue = llamaCppPlugin.thingValue(
  LlamaCppModels,
  "prompt-cache",
  {
    version: 1,
    schema: PromptCache,
    empty: DEFAULT_PROMPT_CACHE,
  },
);

type Listing = {
  readonly models: readonly ChatModel[];
  readonly catalog: ModelCatalog;
  readonly refreshedAt: ModelsRefreshedAt;
};

const INITIAL: Listing = {
  models: [],
  catalog: { kind: "listed" },
  refreshedAt: { kind: "never" },
};

/** Serves the live catalog and the seeded model provider on `host`. */
export function serveLlamaModels(host: FacetHost<PiRoamPrincipal>): void {
  host.serve(LlamaModelsOffered, (_params, self) => {
    const urls = self.table(Urls);
    const storedUrl = self.writable("");
    const storedRefreshSeconds = self.writable(DEFAULT_REFRESH_SECONDS);
    const listing = self.writable<Listing>(INITIAL);
    const catalog = new LlamaCatalog(listing, storedRefreshSeconds);
    const readSettings = (ctx: Context) =>
      self.tx(async (tx) => {
        const row = await tx.get(urls, { id: URL_ID });
        return {
          url: row?.url ?? "",
          refreshSeconds: row?.refreshSeconds ?? DEFAULT_REFRESH_SECONDS,
        };
      }, ctx);
    const writeUrl = (url: string, ctx: Context) =>
      self.tx(async (tx) => {
        const current = await tx.get(urls, { id: URL_ID });
        if (current === undefined) {
          tx.put(urls, {
            id: URL_ID,
            url,
            refreshSeconds: DEFAULT_REFRESH_SECONDS,
          });
        } else {
          tx.update(urls, { id: URL_ID }, { url });
        }
        return null;
      }, ctx);
    const writeRefreshSeconds = (refreshSeconds: number, ctx: Context) =>
      self.tx(async (tx) => {
        const current = await tx.get(urls, { id: URL_ID });
        if (current === undefined) {
          tx.put(urls, { id: URL_ID, url: "", refreshSeconds });
        } else {
          tx.update(urls, { id: URL_ID }, { refreshSeconds });
        }
        return null;
      }, ctx);
    self.open(
      async (ctx) => {
        if (ctx.abortSignal !== undefined) {
          catalog.endsWith(ctx.abortSignal);
        }
        const stored = await readSettings(ctx);
        storedUrl.set(stored.url);
        storedRefreshSeconds.set(stored.refreshSeconds);
        catalog.follow(effectiveUrl(stored.url));
      },
      () => {},
    );
    self.onLive((ctx) => catalog.schedule(ctx));
    self.onLive((ctx) => catalog.followEvents(ctx));
    return {
      rows: modelRows(
        self,
        self.derive([listing], ([state]) => state.models.map(modelInfo)),
      ),
      catalog: self.derive([listing], ([state]) => state.catalog),
      refreshedAt: self.derive([listing], ([state]) => state.refreshedAt),
      url: self.derive([storedUrl], ([stored]) => effectiveUrl(stored)),
      refreshSeconds: self.derive(
        [storedRefreshSeconds],
        ([refreshSeconds]) => refreshSeconds,
      ),
      definition: async ({ model }) => {
        const found = listing.value.models.find(({ id }) => id === model);
        return found === undefined ? null : modelDefinition(found);
      },
      refresh: async () => {
        await catalog.refresh(BACKGROUND_CONTEXT);
        return null;
      },
      setUrl: async ({ url }, ctx) => {
        const stored = normalizeStoredUrl(url);
        const effective = effectiveUrl(stored);
        await writeUrl(stored, ctx);
        storedUrl.set(stored);
        catalog.follow(effective);
        return effective;
      },
      setRefreshSeconds: async ({ refreshSeconds }, ctx) => {
        await writeRefreshSeconds(refreshSeconds, ctx);
        catalog.refreshInterval(refreshSeconds);
        return refreshSeconds;
      },
      remove: async (_args, ctx) => {
        await self.tx(async (tx) => {
          tx.delete(urls, { id: URL_ID });
          return null;
        }, ctx);
        return null;
      },
    };
  });

  thingServer(host, LlamaCppModels, {
    values: [PromptCacheValue],
    implement: ({ self, thing }) => {
      const offered = self.get(LlamaModelsOffered, {});
      const promptCache = PromptCacheValue.at(self, thing);
      return {
        info: self.derive(
          [offered.catalog],
          ([catalog]): ModelProviderInfo => ({
            providerType: LLAMA_PROVIDER,
            providerName: "llama.cpp",
            method: "api_key",
            status: "signedIn",
            catalog,
          }),
        ),
        models: self.list("models", offered.rows).value,
        url: () => offered.url,
        setUrl: ({ url }, ctx) => offered.setUrl({ url }, ctx),
        refreshSeconds: () => offered.refreshSeconds,
        setRefreshSeconds: ({ refreshSeconds }, ctx) =>
          offered.setRefreshSeconds({ refreshSeconds }, ctx),
        authorize: async () => ({
          auth: { apiKey: "local", baseUrl: inferenceUrl(offered.url.value) },
          source: "local",
        }),
        signInAgain: async () => {
          throw invalid(
            "args",
            "andornaut.llama-cpp: the local router needs no sign-in",
          );
        },
        modelsRefreshedAt: self.derive([offered.refreshedAt], ([at]) => at),
        refreshModels: (_args, ctx) => offered.refresh({}, ctx),
        promptCache: promptCache.value,
        setPromptCache: (change, ctx) =>
          setPromptCache(promptCache, change, ctx),
      };
    },
    making: async ({ input }, ctx) => {
      const offered = await ctx.get(LlamaModelsOffered, {});
      await offered.setUrl({ url: input.url ?? "" }, ctx);
      if (input.refreshSeconds !== undefined) {
        await offered.setRefreshSeconds(
          { refreshSeconds: input.refreshSeconds },
          ctx,
        );
      }
    },
    deleted: async (_thing, ctx) => {
      const offered = await ctx.get(LlamaModelsOffered, {});
      await offered.remove({}, ctx);
    },
  });
}

function normalizeStoredUrl(url: string): string {
  return url.trim() === "" ? "" : normalizeServerUrl(url);
}

function effectiveUrl(stored: string): string {
  return stored === "" ? serverUrlFromEnv() : stored;
}

/**
 * One refresh at a time: at the start, after a router event, at a configurable interval, and 30 seconds after a
 * failure.
 */
class LlamaCatalog {
  readonly #listing: Writable<Listing>;
  readonly #refreshSeconds: Writable<number>;
  readonly #schedule = new CheckSchedule();
  readonly #line = new Queue();
  #runs = new AbortController();
  #ended: AbortSignal | undefined;
  #serverUrl = "";
  #followed = false;
  #lastRefreshFailed = false;
  /** How many changes the router told of, so one that arrives during a refresh starts another. */
  #changes = 0;

  constructor(listing: Writable<Listing>, refreshSeconds: Writable<number>) {
    this.#listing = listing;
    this.#refreshSeconds = refreshSeconds;
    this.#schedule.dueAt(Number.POSITIVE_INFINITY);
  }

  /** Stops current and future refreshes when the offered object ends. */
  endsWith(ended: AbortSignal): void {
    this.#ended = ended;
    ended.addEventListener("abort", () => this.#runs.abort(), { once: true });
    if (ended.aborted) {
      this.#runs.abort();
    }
  }

  /** Follows a router address, cancelling the old catalog and fetching the new one at once. */
  follow(serverUrl: string): void {
    const normalized = normalizeServerUrl(serverUrl);
    if (this.#followed && normalized === this.#serverUrl) {
      return;
    }
    this.#followed = true;
    this.#serverUrl = normalized;
    this.#runs.abort();
    this.#runs = new AbortController();
    if (this.#ended?.aborted === true) {
      this.#runs.abort();
    }
    this.#listing.set(INITIAL);
    this.#lastRefreshFailed = false;
    this.#schedule.dueAt(0);
  }

  /** Applies a new normal interval after a success, without displacing an initial fetch or failure retry. */
  refreshInterval(refreshSeconds: number): void {
    this.#refreshSeconds.set(refreshSeconds);
    if (
      this.#listing.value.refreshedAt.kind === "refreshed" &&
      !this.#lastRefreshFailed
    ) {
      this.#schedule.dueIn(refreshSeconds * 1000);
    }
  }

  /** Runs scheduled refreshes until the object's live context ends. */
  async schedule(ctx: Context): Promise<void> {
    await this.#schedule.run(async (context) => {
      try {
        await this.refresh(context);
      } catch (error) {
        if (context.abortSignal?.aborted === true) {
          throw error;
        }
        reportError(
          "andornaut.llama-cpp: the model catalog was not refreshed",
          error,
          context,
        );
      }
    }, ctx);
  }

  /**
   * Follows the router's events until the object's live context ends, and connects again shortly after a
   * connection ends. The router may have restarted meanwhile, so opening again counts as a change. A router without
   * events is asked again after the normal interval, which then alone keeps the catalog current.
   */
  async followEvents(ctx: Context): Promise<void> {
    let followed: AbortController | undefined;
    while (ctx.abortSignal?.aborted !== true) {
      const runs = this.#runs;
      // The first connection to a router opens beside its first refresh.
      const again = followed === runs;
      followed = runs;
      const signal =
        ctx.abortSignal === undefined
          ? runs.signal
          : AbortSignal.any([runs.signal, ctx.abortSignal]);
      // eslint-disable-next-line no-await-in-loop -- one connection at a time
      const end = await followRouterEvents(
        this.#serverUrl,
        {
          opened: () => {
            if (again) {
              this.#changed();
            }
          },
          changed: () => this.#changed(),
        },
        signal,
      );
      // eslint-disable-next-line no-await-in-loop -- the wait before the next connection; another router ends it
      await delay(
        end === "unsupported"
          ? this.#refreshSeconds.value * 1000
          : EVENTS_RETRY_MS,
        undefined,
        { signal },
      ).catch(() => undefined);
    }
  }

  #changed(): void {
    this.#changes++;
    this.#schedule.dueIn(EVENT_SETTLE_MS);
  }

  /** Refreshes now, after any refresh already running. */
  refresh(context: Context): Promise<void> {
    return this.#line.run(() => this.#refresh(context));
  }

  async #refresh(context: Context): Promise<void> {
    const previous = new Map(
      this.#listing.value.models.map((model) => [model.id, model]),
    );
    const runs = this.#runs;
    const changes = this.#changes;
    const signals = [runs.signal, AbortSignal.timeout(15_000)];
    if (context.abortSignal !== undefined) {
      signals.push(context.abortSignal);
    }
    const signal = AbortSignal.any(signals);
    try {
      const models = await readRouterCatalog(this.#serverUrl, previous, signal);
      signal.throwIfAborted();
      this.#listing.set({
        models,
        catalog: { kind: "listed" },
        refreshedAt: { kind: "refreshed", at: epochOf(Date.now()) },
      });
      this.#lastRefreshFailed = false;
      this.#schedule.dueIn(
        changes === this.#changes
          ? this.#refreshSeconds.value * 1000
          : EVENT_SETTLE_MS,
      );
    } catch (error) {
      if (runs.signal.aborted) {
        return;
      }
      this.#lastRefreshFailed = true;
      this.#schedule.dueIn(CATALOG_RETRY_MS);
      if (signal.aborted && context.abortSignal?.aborted === true) {
        return;
      }
      if (this.#listing.value.refreshedAt.kind === "never") {
        this.#listing.set({
          ...this.#listing.value,
          catalog: {
            kind: "failed",
            message: messages.message("catalogFailed"),
            details: error instanceof Error ? error.message : String(error),
          },
        });
      }
      throw error;
    }
  }
}

/** Runs work one at a time, in the order asked. */
class Queue {
  #tail: Promise<unknown> = Promise.resolve();

  run<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.#tail.then(fn, fn);
    this.#tail = run.catch(() => undefined);
    return run;
  }
}
