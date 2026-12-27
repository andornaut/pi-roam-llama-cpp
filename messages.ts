import { llamaCppPlugin } from "./plugin.ts";

export const messages = llamaCppPlugin.messages({
  en: {
    modelsTitle: "llama.cpp",
    modelsStatus: "llama.cpp router · no sign-in required",
    settingsNote:
      "The router URL is shared with everyone and all agent workers, not a personal preference.",
    readOnlyNote:
      "Read-only here. Someone with Edit access can change the shared router URL.",
    configKeptReadOnlyNote:
      "Read-only here. This provider comes from configuration; edit the configuration to change the router URL.",
    catalogFailed: "Couldn't list llama.cpp models",
    catalogStale:
      "The catalog couldn't be refreshed. Showing the last good models, which remain selectable.",
    eventsUnsupported:
      "Automatic updates are unavailable for this router. Choose Refresh models after changing its models.",
    tickReadUrl: "Read the llama.cpp router settings",
    tickConfigure: "Change the llama.cpp router settings",
    tickEdit: "Change the llama.cpp router settings as an agent",
    tickSessionEdit:
      "Change the llama.cpp router settings from this session as an agent",
    sessionAdminRequired:
      "Admin in the calling session is required to change the shared router settings.",
    keptField: (file: string) =>
      `Set in this Pi's ${file}: edit the file to change the router settings.`,
    url: "URL",
    urlHint:
      "Router address, with or without /v1. Saved when you leave the field. " +
      "Clear it to use http://127.0.0.1:9931.",
    urlInvalid: "Enter an HTTP or HTTPS URL without embedded credentials.",
  },
});
