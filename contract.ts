// The llama.cpp model provider kind. Data only: every facet imports it.
import { editor, obj, opt, str, viewer } from "@earendil-works/pi-roam/v1";
import type { ProviderTypeId } from "@earendil-works/pi-roam/v1/providers";
import { LlamaCppModelsV1 } from "./contract-v1.ts";
import { messages } from "./messages.ts";

/** The pi-ai provider id shared by the models this plugin defines. */
export const LLAMA_PROVIDER = "llama.cpp" as ProviderTypeId;

/** A router URL as entered in Settings. Empty restores the environment/default address. */
export const RouterUrl = str({ max: 2048 });

/** Version 2: the original provider plus an editable, world-readable URL and an editor's URL method. */
export const LlamaCppModels = LlamaCppModelsV1.evolve(
  (e) =>
    e
      .addState("url", RouterUrl)
      .addMethod("setUrl", obj({ url: RouterUrl }), RouterUrl)
      .addTick("configure", {
        label: messages.message("tickConfigure"),
        gives: ["read", "url", "setUrl"],
      })
      .addTick("readUrl", {
        label: messages.message("tickReadUrl"),
        gives: ["url"],
      }),
  {
    for: { configure: "people" },
    atLeast: { configure: editor, readUrl: viewer },
    input: obj({ url: opt(RouterUrl) }),
  },
);
