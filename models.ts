// The live llama.cpp catalog and model provider on the server. Each provider stores its router URL; a blank URL uses
// the environment/default. Changing it resets the catalog and immediately fetches the new router.
import {
  BACKGROUND_CONTEXT,
  type Context,
  epochOf,
  evolve,
  type FacetHost,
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
  ModelRows,
  modelDefinition,
  modelInfo,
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
import { LLAMA_PROVIDER, LlamaCppModels, RouterUrl } from "./contract.ts";
import { messages } from "./messages.ts";
import { llamaCppPlugin } from "./plugin.ts";

export const CATALOG_REFRESH_MS = 5 * 60 * 1000;
export const CATALOG_RETRY_MS = 30 * 1000;

const Urls = llamaCppPlugin.table("urls", {
  version: 1,
  columns: { id: str(), url: json(RouterUrl, { version: 1 }) },
  key: ["id"],
});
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
export const LlamaModelsOffered = evolve(LlamaModelsOfferedV1, (e) =>
  e
    .addState("url", RouterUrl)
    .addMethod("setUrl", obj({ url: RouterUrl }), RouterUrl)
    .addMethod("remove", obj({}), nul()),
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
        if (ctx.abortSignal !== undefined) catalog.endsWith(ctx.abortSignal);
        const stored = await readUrl(ctx);
        storedUrl.set(stored);
        catalog.follow(effectiveUrl(stored));
      },
      () => {},
    );
    self.onLive((ctx) => catalog.schedule(ctx));
    return {
      rows: modelRows(
        self,
        self.derive([listing], ([state]) => state.models.map(modelInfo)),
      ),
      catalog: self.derive([listing], ([state]) => state.catalog),
      refreshedAt: self.derive([listing], ([state]) => state.refreshedAt),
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

  thingServer(host, LlamaCppModels, {
    values: [PromptCacheValue],
    implement: ({ thing, self }) => {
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

/** One refresh at a time, with a five-minute normal interval and a 30-second retry after failure. */
class LlamaCatalog {
  readonly #listing: Writable<Listing>;
  readonly #schedule = new CheckSchedule();
  readonly #line = new Queue();
  #runs = new AbortController();
  #ended: AbortSignal | undefined;
  #serverUrl = "";
  #followed = false;

  constructor(listing: Writable<Listing>) {
    this.#listing = listing;
    this.#schedule.dueAt(Number.POSITIVE_INFINITY);
  }

  /** Stops current and future refreshes when the offered object ends. */
  endsWith(ended: AbortSignal): void {
    this.#ended = ended;
    ended.addEventListener("abort", () => this.#runs.abort(), { once: true });
    if (ended.aborted) this.#runs.abort();
  }

  /** Follows a router address, cancelling the old catalog and fetching the new one at once. */
  follow(serverUrl: string): void {
    const normalized = normalizeServerUrl(serverUrl);
    if (this.#followed && normalized === this.#serverUrl) return;
    this.#followed = true;
    this.#serverUrl = normalized;
    this.#runs.abort();
    this.#runs = new AbortController();
    if (this.#ended?.aborted === true) this.#runs.abort();
    this.#listing.set(INITIAL);
    this.#schedule.dueAt(0);
  }

  /** Runs scheduled refreshes until the object's live context ends. */
  async schedule(ctx: Context): Promise<void> {
    await this.#schedule.run(async (context) => {
      try {
        await this.refresh(context);
      } catch (error) {
        if (context.abortSignal?.aborted === true) throw error;
        reportError(
          "andornaut.llama-cpp: the model catalog was not refreshed",
          error,
          context,
        );
      }
    }, ctx);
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
    const signals = [runs.signal, AbortSignal.timeout(15_000)];
    if (context.abortSignal !== undefined) signals.push(context.abortSignal);
    const signal = AbortSignal.any(signals);
    try {
      const models = await readRouterCatalog(this.#serverUrl, previous, signal);
      signal.throwIfAborted();
      this.#listing.set({
        models,
        catalog: { kind: "listed" },
        refreshedAt: { kind: "refreshed", at: epochOf(Date.now()) },
      });
      this.#schedule.dueIn(CATALOG_REFRESH_MS);
    } catch (error) {
      if (runs.signal.aborted) return;
      this.#schedule.dueIn(CATALOG_RETRY_MS);
      if (signal.aborted && context.abortSignal?.aborted === true) return;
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
