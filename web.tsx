// The llama.cpp provider's page facet: its Settings face, status and translations.
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { ComputerIcon, thingPage } from "@earendil-works/pi-roam/v1/web";

import { LlamaCppModels } from "./contract.ts";
import { messages } from "./messages.ts";
import {
  LlamaModelsSettings,
  LlamaModelsStatus,
  SETTINGS_READ,
  STATUS_READ,
} from "./models-settings.tsx";

export default defineFacet((_host, self) => {
  thingPage(self, LlamaCppModels, {
    title: messages.message("modelsTitle"),
    icon: ComputerIcon,
    views: [],
    settings: { component: LlamaModelsSettings, read: SETTINGS_READ },
    status: { component: LlamaModelsStatus, read: STATUS_READ },
  });
  self.contribute(Translations, messages.translations);
});
