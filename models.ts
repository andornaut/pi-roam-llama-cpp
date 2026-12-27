import {
  BACKGROUND_CONTEXT,
  type Context,
  type Ctx,
  epochOf,
  evolve,
  evolveTable,
  type FacetHost,
  forbidden,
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
  withTicks,
  Workspace,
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
import { Things, thingServer } from "@earendil-works/pi-roam/v1/server";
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
} from "./catalog.ts";
import {
  LLAMA_PROVIDER,
  LlamaCppModels,
  RouterStatus,
  RouterUrl,
} from "./contract.ts";
import { messages } from "./messages.ts";
import { llamaCppPlugin } from "./plugin.ts";
import { followRouterEvents, waitForRetry } from "./router-events.ts";

export const CATALOG_RETRY_MS = 30 * 1000;
const DEFAULT_SERVER_URL = "http://127.0.0.1:9931";
/** Default reconnect delay, so a restarted router is noticed soon; a valid 429 Retry-After overrides it. */
const EVENTS_RETRY_MS = 5 * 1000;
/** How long after a router event the catalog is read, so bursts share one refresh. */
const EVENT_SETTLE_MS = 500;

/** Version 1 of the stored router settings. */
export const UrlsV1 = llamaCppPlugin.table("urls", {
  version: 1,
  columns: { id: str(), url: json(RouterUrl, { version: 1 }) },
  key: ["id"],
});

const V2_DEFAULT_REFRESH_SECONDS = 5 * 60;

/** Version 2: adds the interval and preserves existing rows at five minutes. */
export const UrlsV2 = evolveTable(UrlsV1, (t) =>
  t.add("refreshSeconds", int({ default: V2_DEFAULT_REFRESH_SECONDS })),
);

const V3_DEFAULT_REFRESH_SECONDS = 60 * 60;

/** Version 3: defaults new rows to one hour and preserves existing intervals. */
const UrlsV3 = evolveTable(UrlsV2, (t) =>
  t
    .rename("refreshSeconds", "refreshSecondsV2")
    .add("refreshSeconds", int({ default: V3_DEFAULT_REFRESH_SECONDS }))
    .rows((row) => ({ refreshSeconds: row.refreshSecondsV2 }))
    .drop("refreshSecondsV2"),
);

/** Version 4: stores only the router URL. */
export const Urls = evolveTable(UrlsV3, (t) => t.drop("refreshSeconds"));
const URL_ID = "local";

/** Version 1 of the offered catalog. */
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

/** Version 2: adds URL editing and removal cleanup. */
export const LlamaModelsOfferedV2 = evolve(LlamaModelsOfferedV1, (e) =>
  e
    .addState("url", RouterUrl)
    .addMethod("setUrl", obj({ url: RouterUrl }), RouterUrl)
    .addMethod("remove", obj({}), nul()),
);

/** Version 3: adds router status for Settings notices. */
export const LlamaModelsOffered = evolve(LlamaModelsOfferedV2, (e) =>
  e.addState("routerStatus", RouterStatus),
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
  readonly routerStatus: RouterStatus;
};

const INITIAL: Listing = {
  models: [],
  catalog: { kind: "listed" },
  refreshedAt: { kind: "never" },
  routerStatus: { catalogStale: false, events: "unknown" },
};

export function serveLlamaModels(host: FacetHost<PiRoamPrincipal>): void {
  host.serve(LlamaModelsOffered, (_params, self) => {
    const urls = self.table(Urls);
    const storedUrl = self.writable("");
    const listing = self.writable<Listing>(INITIAL);
    const catalog = new LlamaCatalog(listing);
    const readUrl = (ctx: Context) =>
      self.tx(
        async (tx) => (await tx.get(urls, { id: URL_ID }))?.url ?? "",
        ctx,
      );
    const writeUrl = (url: string, ctx: Context) =>
      self.tx(async (tx) => {
        tx.put(urls, { id: URL_ID, url });
        return null;
      }, ctx);
    self.open(
      async (ctx) => {
        if (ctx.abortSignal !== undefined) {
          catalog.endsWith(ctx.abortSignal);
        }
        const stored = await readUrl(ctx);
        storedUrl.set(stored);
        catalog.follow(effectiveUrl(stored));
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
      routerStatus: self.derive([listing], ([state]) => state.routerStatus),
      url: self.derive([storedUrl], ([stored]) => effectiveUrl(stored)),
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
      remove: async (_args, ctx) => {
        await self.tx(async (tx) => {
          tx.delete(urls, { id: URL_ID });
          return null;
        }, ctx);
        return null;
      },
    };
  });

  serveLlamaProvider(host);
}

function serveLlamaProvider(host: FacetHost<PiRoamPrincipal>): void {
  thingServer(host, LlamaCppModels, {
    values: [PromptCacheValue],
    implement: ({ self, thing }) => {
      const offered = self.get(LlamaModelsOffered, {});
      const promptCache = PromptCacheValue.at(self, thing);
      const things = self.get(Things, {});
      const assertEditable = async (ctx: Context): Promise<void> => {
        const kept = await things.keptOf({ thing }, ctx);
        if (kept !== null) {
          throw invalid(
            "args",
            `andornaut.llama-cpp: ${thing} is kept from ${kept.file}`,
            { message: messages.message("keptField", kept.file) },
          );
        }
      };
      const assertSessionAdmin = async (
        ctx: Ctx<PiRoamPrincipal>,
      ): Promise<void> => {
        const principal = ctx.principal;
        const refusal = () =>
          forbidden(
            "andornaut.llama-cpp: shared Settings writes need Admin in the calling session",
            { message: messages.message("sessionAdminRequired") },
          );
        if (principal?.kind !== "worker") {
          throw refusal();
        }
        const here = await ctx.get(Workspace, {
          workspace: principal.session,
        });
        if (withTicks(here, "share") === undefined) {
          throw refusal();
        }
      };
      const assertAgentEditable = async (
        ctx: Ctx<PiRoamPrincipal>,
      ): Promise<void> => {
        await assertSessionAdmin(ctx);
        await assertEditable(ctx);
      };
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
        routerStatus: () => offered.routerStatus,
        setUrl: async ({ url }, ctx) => {
          await assertEditable(ctx);
          return offered.setUrl({ url }, ctx);
        },
        setUrlByAgent: async ({ url }, ctx) => {
          await assertAgentEditable(ctx);
          return offered.setUrl({ url }, ctx);
        },
        authorize: async () => ({
          auth: { apiKey: "local", baseUrl: inferenceUrl(offered.url.value) },
          source: "local",
        }),
        signInAgain: async () => {
          throw invalid(
            "args",
            "andornaut.llama-cpp: the llama.cpp router needs no sign-in",
          );
        },
        modelsRefreshedAt: self.derive([offered.refreshedAt], ([at]) => at),
        refreshModels: async (_args, ctx) => {
          await assertEditable(ctx);
          return offered.refresh({}, ctx);
        },
        refreshModelsByAgent: async (_args, ctx) => {
          await assertAgentEditable(ctx);
          return offered.refresh({}, ctx);
        },
        promptCache: promptCache.value,
        setPromptCache: async (change, ctx) => {
          await assertEditable(ctx);
          return setPromptCache(promptCache, change, ctx);
        },
        setPromptCacheByAgent: async (change, ctx) => {
          await assertAgentEditable(ctx);
          return setPromptCache(promptCache, change, ctx);
        },
      };
    },
    making: async ({ input }, ctx) => {
      const offered = await ctx.get(LlamaModelsOffered, {});
      await offered.setUrl({ url: input.url ?? "" }, ctx);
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
  return stored === "" ? DEFAULT_SERVER_URL : stored;
}

class LlamaCatalog {
  readonly #listing: Writable<Listing>;
  readonly #schedule = new CheckSchedule();
  readonly #line = new Queue();
  #runs = new AbortController();
  #ended: AbortSignal | undefined;
  #serverUrl = "";
  #followed = false;
  /** Tracks events so one arriving during a refresh schedules another. */
  #changes = 0;

  constructor(listing: Writable<Listing>) {
    this.#listing = listing;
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
    this.#schedule.dueAt(0);
  }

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
   * Follows the router's events until the object's live context ends, then reconnects after the default delay or a
   * valid 429 Retry-After. The router may have restarted meanwhile, so opening again counts as a change. A router
   * without events is not asked again until its address is saved or the plugin starts.
   */
  async followEvents(ctx: Context): Promise<void> {
    let followed: AbortController | undefined;
    while (ctx.abortSignal?.aborted !== true) {
      const runs = this.#runs;
      // The initial refresh already covers the first connection.
      const again = followed === runs;
      followed = runs;
      const signal =
        ctx.abortSignal === undefined
          ? runs.signal
          : AbortSignal.any([runs.signal, ctx.abortSignal]);
      let retryAfterMs: number | undefined;
      // eslint-disable-next-line no-await-in-loop -- one connection at a time
      const end = await followRouterEvents(
        this.#serverUrl,
        {
          opened: () => {
            if (runs === this.#runs) {
              this.#setEvents("supported");
            }
            if (again) {
              this.#changed();
            }
          },
          changed: () => this.#changed(),
        },
        signal,
        (milliseconds) => {
          retryAfterMs = milliseconds;
        },
      );
      if (end === "unsupported" && runs === this.#runs) {
        this.#setEvents("unsupported");
      }
      // Saving another router aborts this wait.
      const wait =
        end === "unsupported"
          ? aborted(signal)
          : waitForRetry(retryAfterMs ?? EVENTS_RETRY_MS, signal).catch(
              () => undefined,
            );
      // eslint-disable-next-line no-await-in-loop -- one connection at a time
      await wait;
    }
  }

  #setEvents(events: RouterStatus["events"]): void {
    const current = this.#listing.value;
    if (current.routerStatus.events === events) {
      return;
    }
    this.#listing.set({
      ...current,
      routerStatus: { ...current.routerStatus, events },
    });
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
        routerStatus: {
          ...this.#listing.value.routerStatus,
          catalogStale: false,
        },
      });
      this.#schedule.dueIn(
        changes === this.#changes ? Number.POSITIVE_INFINITY : EVENT_SETTLE_MS,
      );
    } catch (error) {
      if (runs.signal.aborted) {
        return;
      }
      this.#schedule.dueIn(CATALOG_RETRY_MS);
      if (signal.aborted && context.abortSignal?.aborted === true) {
        return;
      }
      const current = this.#listing.value;
      const stale = current.refreshedAt.kind === "refreshed";
      this.#listing.set({
        ...current,
        catalog: stale
          ? current.catalog
          : {
              kind: "failed",
              message: messages.message("catalogFailed"),
              details: error instanceof Error ? error.message : String(error),
            },
        routerStatus: { ...current.routerStatus, catalogStale: stale },
      });
      throw error;
    }
  }
}

/** Settles once `signal` is aborted. */
function aborted(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
    } else {
      signal.addEventListener("abort", () => resolve(), { once: true });
    }
  });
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
