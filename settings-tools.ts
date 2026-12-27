import { described, nul, obj } from "@earendil-works/pi-roam/v1";
import {
  PromptCache,
  PromptCacheChange,
} from "@earendil-works/pi-roam/v1/providers";
import { chord } from "@earendil-works/pi-roam/v1/worker";
import {
  answered,
  defineTool,
  getThingWith,
  type KindToolsDeclaration,
} from "@earendil-works/pi-roam/v1/worker/harness";

import {
  LlamaCppModels,
  LlamaCppModelsId,
  LlamaSettings,
  RouterUrl,
} from "./contract.ts";

const Provider = described(
  LlamaCppModelsId,
  "The llama.cpp provider id from `pi__things__workspace__things`.",
);

/** The provider's public Settings tools, each opening its target and rechecking permission for one call. */
export const AGENT_TOOLS: KindToolsDeclaration = {
  description:
    "llama.cpp provider Settings: read shared router Settings and change them with session Admin.",
  instructions:
    "Use `provider` from `pi__things__workspace__things`. `config` reads the shared Settings. " +
    "Writes need Admin in the calling session and refuse a config-kept provider. " +
    "`set-url` accepts HTTP(S) without embedded credentials; a blank URL restores loopback. " +
    "`refresh-models` fetches the catalog now. " +
    "`set-prompt-cache` changes only the fields given.",
  tools: () => [config(), setUrl(), refreshModels(), setPromptCache()],
};

/** Read all shared Settings, following the model list only for this call. */
function config() {
  return defineTool({
    name: "config",
    description:
      "Reads a llama.cpp provider's shared Settings: router URL and status, catalog information, models, " +
      "refresh time and prompt-cache settings.",
    parameters: obj({ provider: Provider }),
    structuredOutputSchema: LlamaSettings,
    replay: "safe",
    execute: async ({ provider }, _api, context) =>
      answered(
        await chord(async (ctx) => {
          const ref = await getThingWith(
            LlamaCppModels,
            provider,
            "readUrl",
            ctx,
          );
          const models = await ref.models.watch(ctx);
          try {
            return {
              info: ref.info.value,
              models: models.value.rows,
              modelsRefreshedAt: ref.modelsRefreshedAt.value,
              promptCache: ref.promptCache.value,
              routerStatus: ref.routerStatus.value,
              url: ref.url.value,
            };
          } finally {
            await models.stop();
          }
        }, context),
      ),
  });
}

/** Save and normalize the shared router URL, immediately following the new router. */
function setUrl() {
  return defineTool({
    name: "set-url",
    description:
      "Saves a llama.cpp provider's shared router URL (Admin in the calling session). " +
      "HTTP and HTTPS addresses are accepted, with or without a trailing `/v1`; embedded credentials are refused. " +
      "A blank URL restores loopback. Answers the effective URL after clearing the old catalog " +
      "and starting the new fetch.",
    parameters: obj({ provider: Provider, url: RouterUrl }),
    structuredOutputSchema: RouterUrl,
    execute: async ({ provider, url }, _api, context) =>
      answered(
        await chord(
          async (ctx) =>
            (
              await getThingWith(LlamaCppModels, provider, "sessionEdit", ctx)
            ).setUrlByAgent({ url }, ctx),
          context,
        ),
      ),
  });
}

/** Fetch the shared catalog now, surfacing any router error to the caller. */
function refreshModels() {
  return defineTool({
    name: "refresh-models",
    description:
      "Fetches a llama.cpp provider's shared model catalog now (Admin in the calling session). " +
      "Answers `null` after the refresh; a router failure is returned to the caller.",
    parameters: obj({ provider: Provider }),
    structuredOutputSchema: nul(),
    execute: async ({ provider }, _api, context) =>
      answered(
        await chord(
          async (ctx) =>
            (
              await getThingWith(LlamaCppModels, provider, "sessionEdit", ctx)
            ).refreshModelsByAgent({}, ctx),
          context,
        ),
      ),
  });
}

/** Change the given prompt-cache fields, keeping the others, and answer the committed settings. */
function setPromptCache() {
  return defineTool({
    name: "set-prompt-cache",
    description:
      "Changes a llama.cpp provider's prompt-cache settings (Admin in the calling session). " +
      "`change` may contain `retention` and `warm`; omitted fields stay unchanged. " +
      "Answers the committed settings.",
    parameters: obj({ provider: Provider, change: PromptCacheChange }),
    structuredOutputSchema: PromptCache,
    execute: async ({ change, provider }, _api, context) =>
      answered(
        await chord(
          async (ctx) =>
            (
              await getThingWith(LlamaCppModels, provider, "sessionEdit", ctx)
            ).setPromptCacheByAgent(change, ctx),
          context,
        ),
      ),
  });
}
