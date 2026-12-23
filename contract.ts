// The llama.cpp model provider kind. Data only: every facet imports it.
import { editor, int, obj, opt, str, viewer } from "@earendil-works/pi-roam/v1";
import type { ProviderTypeId } from "@earendil-works/pi-roam/v1/providers";

import { LlamaCppModelsV1 } from "./contract-v1.ts";
import { messages } from "./messages.ts";

/** The pi-ai provider id shared by the models this plugin defines. */
export const LLAMA_PROVIDER = "llama.cpp" as ProviderTypeId;

/** A router URL as entered in Settings. Empty restores the environment/default address. */
export const RouterUrl = str({ max: 2048 });

/** The catalog refresh interval of version 3, in seconds. */
const RefreshSeconds = int({ min: 1, max: 24 * 60 * 60 });

/** Version 2: the original provider plus an editable, world-readable URL and an editor's URL method. */
export const LlamaCppModelsV2 = LlamaCppModelsV1.evolve(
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

/** Version 3: the URL-enabled provider plus a shared, editable catalog refresh interval. */
export const LlamaCppModelsV3 = LlamaCppModelsV2.evolve(
  (e) =>
    e
      .addState("refreshSeconds", RefreshSeconds)
      .addMethod(
        "setRefreshSeconds",
        obj({ refreshSeconds: RefreshSeconds }),
        RefreshSeconds,
      )
      .changeTick("configure", {
        label: messages.message("tickConfigure"),
        gives: ["read", "url", "setUrl", "refreshSeconds", "setRefreshSeconds"],
      })
      .changeTick("readUrl", {
        label: messages.message("tickReadUrl"),
        gives: ["url", "refreshSeconds"],
      }),
  {
    for: { configure: "people" },
    atLeast: { configure: editor, readUrl: viewer },
    input: obj({ url: opt(RouterUrl), refreshSeconds: opt(RefreshSeconds) }),
  },
);

/** Version 4: no refresh interval, since the router's events keep the catalog current. */
export const LlamaCppModels = LlamaCppModelsV3.evolve(
  (e) =>
    e
      .changeTick("configure", {
        label: messages.message("tickConfigure"),
        gives: ["read", "url", "setUrl"],
      })
      .changeTick("readUrl", {
        label: messages.message("tickReadUrl"),
        gives: ["url"],
      })
      .removeMethod("setRefreshSeconds")
      .removeState("refreshSeconds"),
  {
    for: { configure: "people" },
    atLeast: { configure: editor, readUrl: viewer },
    input: obj({ url: opt(RouterUrl) }),
  },
);
