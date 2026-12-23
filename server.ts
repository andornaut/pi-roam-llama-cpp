// The plugin's server facet: the live provider and its model definitions.
import { defineFacet, type JsonValue } from "@earendil-works/pi-roam/v1";
import { ModelDefinitions } from "@earendil-works/pi-roam/v1/server/providers";

import { LlamaCppModels } from "./contract.ts";
import { LlamaModelsOffered, serveLlamaModels } from "./models.ts";

export default defineFacet((host, self) => {
  serveLlamaModels(host);
  self.contribute(ModelDefinitions, [
    {
      kind: LlamaCppModels.name,
      definition: async (_thing, model, ctx) => {
        const offered = await ctx.get(LlamaModelsOffered, {});
        return ((await offered.definition({ model }, ctx)) ?? undefined) as
          JsonValue | undefined;
      },
    },
  ]);
});
