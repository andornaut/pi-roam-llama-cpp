// Version 1 is kept so existing providers can evolve to the URL-enabled version.
import { obj } from "@earendil-works/pi-roam/v1";
import { ModelProvider } from "@earendil-works/pi-roam/v1/providers";

import { llamaCppPlugin } from "./plugin.ts";

export const LlamaCppModelsV1 = llamaCppPlugin.thing("models", {
  implements: ModelProvider,
  version: 1,
  ticks: {},
  input: obj({}),
  seed: { name: "llama.cpp", input: {} },
});
