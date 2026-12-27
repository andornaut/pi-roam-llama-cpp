import { defineFacet, type Provider } from "@earendil-works/pi-roam/v1";
import { openAICompletionsApi } from "@earendil-works/pi-roam/v1/worker";
import {
  thingHarness,
  thingTools,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { ModelProviderCode } from "@earendil-works/pi-roam/v1/worker/providers";

import { LLAMA_PROVIDER, LlamaCppModels } from "./contract.ts";
import { AGENT_TOOLS } from "./settings-tools.ts";

export default defineFacet((_host, self) => {
  thingHarness(self, LlamaCppModels);
  thingTools(self, LlamaCppModels, AGENT_TOOLS);
  self.contribute(ModelProviderCode, [
    { kind: LlamaCppModels.name, load: async () => llamaProvider() },
  ]);
});

/** Request code for the router's OpenAI-compatible chat endpoint. Models and auth come from the held provider. */
export function llamaProvider(): Provider {
  const completions = openAICompletionsApi();
  return {
    id: LLAMA_PROVIDER,
    name: "llama.cpp",
    auth: {
      apiKey: { name: "llama.cpp server", resolve: async () => undefined },
    },
    chatApis: ["openai-completions"],
    getModels: () => [],
    stream: completions.stream,
    streamSimple: completions.streamSimple,
  };
}
