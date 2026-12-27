import {
  admin,
  arr,
  bool,
  editor,
  type IdOf,
  int,
  obj,
  oneOf,
  opt,
  type Static,
  str,
  viewer,
} from "@earendil-works/pi-roam/v1";
import {
  ModelInfo,
  ModelProviderInfo,
  ModelsRefreshedAt,
  PromptCache,
  type ProviderTypeId,
} from "@earendil-works/pi-roam/v1/providers";

import { LlamaCppModelsV1 } from "./contract-v1.ts";
import { messages } from "./messages.ts";

/** The pi-ai provider id shared by the models this plugin defines. */
export const LLAMA_PROVIDER = "llama.cpp" as ProviderTypeId;

/** A router URL as entered in Settings. Empty restores the loopback address. */
export const RouterUrl = str({ max: 2048 });

/** Router state for the Settings catalog and event notices. */
export const RouterStatus = obj({
  catalogStale: bool(),
  events: oneOf("unknown", "supported", "unsupported"),
});
export type RouterStatus = Static<typeof RouterStatus>;

/** The shared provider Settings read by the public config tool. */
export const LlamaSettings = obj({
  info: ModelProviderInfo,
  models: arr(ModelInfo),
  modelsRefreshedAt: ModelsRefreshedAt,
  promptCache: PromptCache,
  routerStatus: RouterStatus,
  url: RouterUrl,
});
export type LlamaSettings = Static<typeof LlamaSettings>;

/** The refresh interval stored by version 3, in seconds. */
const RefreshSeconds = int({ min: 1, max: 24 * 60 * 60 });

/** Version 2: adds the editable router URL. */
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

/** Version 3: adds the shared refresh interval. */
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

/** Version 4: removes the interval; supported router events trigger refreshes. */
export const LlamaCppModelsV4 = LlamaCppModelsV3.evolve(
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

/** Version 5: adds router status for Settings notices. */
export const LlamaCppModelsV5 = LlamaCppModelsV4.evolve(
  (e) =>
    e
      .addState("routerStatus", RouterStatus)
      .changeTick("configure", {
        label: messages.message("tickConfigure"),
        gives: ["read", "url", "setUrl", "routerStatus"],
      })
      .changeTick("readUrl", {
        label: messages.message("tickReadUrl"),
        gives: ["url", "routerStatus"],
      }),
  {
    for: { configure: "people" },
    atLeast: { configure: editor, readUrl: viewer },
    input: obj({ url: opt(RouterUrl) }),
  },
);

/** Version 6: agents at Admin can use the public Settings tools; people's ticks are unchanged. */
export const LlamaCppModels = LlamaCppModelsV5.evolve(
  (e) =>
    e.addTick("edit", {
      label: messages.message("tickEdit"),
      gives: ["readUrl", "setUrl", "refreshModels", "setPromptCache"],
    }),
  {
    for: { configure: "people", edit: "agents" },
    atLeast: { configure: editor, readUrl: viewer, edit: admin },
    input: obj({ url: opt(RouterUrl) }),
  },
);

export type LlamaCppModelsId = IdOf<typeof LlamaCppModels>;
export const LlamaCppModelsId = str<LlamaCppModelsId>();
