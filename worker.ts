// The llama.cpp provider on a session's worker: OpenAI chat completions through pi-ai's request code.
import { defineFacet, type Provider } from "@earendil-works/pi-roam/v1";
import { openAICompletionsApi } from "@earendil-works/pi-roam/v1/worker";
import { thingHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { ModelProviderCode } from "@earendil-works/pi-roam/v1/worker/providers";

import { LLAMA_PROVIDER, LlamaCppModels } from "./contract.ts";

export default defineFacet((_host, self) => {
  thingHarness(self, LlamaCppModels);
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
    stream: (model, context, options) =>
      completions.stream(model, context, options),
    streamSimple: (model, context, options) =>
      completions.streamSimple(model, context, options),
  };
}
