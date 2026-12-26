import { Field, Input, Stack, Text } from "@earendil-works/elanor-react";
import type { Context } from "@earendil-works/pi-roam/v1";
import {
  ErrorLine,
  type Owned,
  RowList,
  RowNote,
  type ThingSettingsProps,
  useAction,
  useMessages,
  ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import {
  ModelsRefreshedRow,
  ModelsRow,
} from "@earendil-works/pi-roam/v1/web/providers";
import { useState } from "react";

import type { LlamaCppModels } from "./contract.ts";
import { messages } from "./messages.ts";

export const STATUS_READ = ["info"] as const;
export const SETTINGS_READ = [
  "info",
  "models",
  "modelsRefreshedAt",
  "url",
  "routerStatus",
] as const;

type UrlConfigure = Owned & {
  readonly setUrl: (
    args: { readonly url: string },
    context: Context,
  ) => Promise<string>;
};

export function LlamaModelsStatus({
  held,
}: ThingSettingsProps<typeof LlamaCppModels, typeof STATUS_READ>) {
  const { t } = useMessages(messages);
  const { status } = held.data.info;
  return <Text data-llama-cpp-status={status}>{t("modelsStatus")}</Text>;
}

export function LlamaModelsSettings({
  held,
  kept,
  readOnly,
}: ThingSettingsProps<typeof LlamaCppModels, typeof SETTINGS_READ>) {
  const {
    info,
    models,
    modelsRefreshedAt: refreshed,
    routerStatus,
    url,
  } = held.data;
  const { t } = useMessages(messages);
  const manage = readOnly || kept !== null ? undefined : held.can.manage;
  const configure = readOnly || kept !== null ? undefined : held.can.configure;
  const refresh = manage?.refreshModels;
  const refreshing = useAction(manage);
  const catalogError =
    info.catalog.kind === "failed" ? info.catalog.details : undefined;
  const error =
    refreshing.error ?? (routerStatus.catalogStale ? undefined : catalogError);
  return (
    <Stack align="stretch" gap="small">
      <RowNote>{t("settingsNote")}</RowNote>
      {configure === undefined ? (
        <RowNote>
          {t(kept !== null ? "configKeptReadOnlyNote" : "readOnlyNote")}
        </RowNote>
      ) : null}
      {typeof url === "string" ? (
        <LlamaUrlField url={url} configure={configure} />
      ) : null}
      <RowList data={{ "data-llama-cpp-settings": "" }}>
        <ModelsRow models={models.rows} providerName={info.providerName} />
        <ModelsRefreshedRow
          refresh={
            refresh === undefined
              ? undefined
              : {
                  run: () => void refreshing.run((ctx) => refresh({}, ctx)),
                  pending: refreshing.pending,
                }
          }
          refreshedAt={refreshed}
        />
      </RowList>
      <ErrorLine text={error} />
      {routerStatus.catalogStale ? (
        <RowNote>{t("catalogStale")}</RowNote>
      ) : null}
      {routerStatus.events === "unsupported" ? (
        <RowNote>{t("eventsUnsupported")}</RowNote>
      ) : null}
    </Stack>
  );
}

/**
 * An editor's URL field, saved on Enter or when it loses the focus. An invalid draft is never sent. The field is
 * read-only while a save is out, so an older save cannot replace a newer draft. A failed draft stays for a retry.
 */
export function LlamaUrlField({
  configure,
  url,
}: {
  readonly url: string;
  readonly configure: UrlConfigure | undefined;
}) {
  const { t } = useMessages(messages);
  const action = useAction(configure);
  const [draft, setDraft] = useState<string>();
  if (configure === undefined) {
    return (
      <RowList>
        <ValueRow
          data={{ "data-llama-cpp-url": url }}
          label={t("url")}
          value={url}
        />
      </RowList>
    );
  }
  const shown = draft ?? url;
  const typed = shown.trim();
  const invalid = !validUrl(typed);
  const save = async () => {
    if (draft === undefined || invalid || action.pending) {
      return;
    }
    if (typed === url) {
      setDraft(undefined);
      return;
    }
    const result = await action.run((ctx) =>
      configure.setUrl({ url: typed }, ctx),
    );
    if (result.kind === "done") {
      setDraft(undefined);
    }
  };
  return (
    <Field.Root invalid={invalid}>
      <Field.Label>{t("url")}</Field.Label>
      <Input
        autoCapitalize="none"
        autoComplete="off"
        data-llama-cpp-url={url}
        onBlur={() => void save()}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
            void save();
          }
        }}
        onValueChange={(next: string) => setDraft(next)}
        placeholder="http://127.0.0.1:9931"
        readOnly={action.pending}
        spellCheck={false}
        value={shown}
      />
      <Field.Description>{t("urlHint")}</Field.Description>
      <ErrorLine text={invalid ? t("urlInvalid") : action.error} />
    </Field.Root>
  );
}

function validUrl(value: string): boolean {
  if (value === "") {
    return true;
  }
  try {
    const url = new URL(value);
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      url.username === "" &&
      url.password === ""
    );
  } catch {
    return false;
  }
}
