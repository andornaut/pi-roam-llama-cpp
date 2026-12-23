// Text shown by the provider's Settings face and catalog failures.
import { llamaCppPlugin } from "./plugin.ts";

export const messages = llamaCppPlugin.messages({
  en: {
    modelsTitle: "llama.cpp",
    modelsStatus: "Signed in · local llama.cpp server",
    catalogFailed: "Couldn't list llama.cpp models",
    tickReadUrl: "Read the llama.cpp router settings",
    tickConfigure: "Change the llama.cpp router settings",
    url: "URL",
    urlSave: "Save URL",
    urlHint:
      "Router address, with or without /v1. Leave blank to use the environment or default address.",
    urlInvalid: "Enter an HTTP or HTTPS URL without embedded credentials.",
    refreshSeconds: "Refresh interval (seconds)",
    refreshSecondsSave: "Save interval",
    refreshSecondsHint:
      "Seconds between catalog refreshes. Leave blank to restore 300 seconds (5 minutes). " +
      "Failures still retry after 30 seconds.",
    refreshSecondsInvalid:
      "Enter a whole number from 1 to 86400, or leave blank for 300 seconds.",
    preferencesHint:
      "The router URL and refresh interval are shared with everyone and all agent workers. " +
      "Edit them in the provider's Settings.",
    preferencesOpen: "Open llama.cpp provider Settings",
  },
});
