// Version 1 of the llama.cpp model provider kind, kept so existing providers evolve to the URL-enabled version.
import { obj } from "@earendil-works/pi-roam/v1";
import { ModelProvider } from "@earendil-works/pi-roam/v1/providers";

import { llamaCppPlugin } from "./plugin.ts";

/** The original seeded provider, before its URL became editable in Settings. */
export const LlamaCppModelsV1 = llamaCppPlugin.thing("models", {
  implements: ModelProvider,
  version: 1,
  ticks: {},
  input: obj({}),
  seed: { name: "llama.cpp", input: {} },
});
