// The llama.cpp provider's status and Settings face: router URL, models and catalog refresh.
import { Button, Stack, Text } from "@earendil-works/elanor-react";
import type { Context } from "@earendil-works/pi-roam/v1";
import {
  ErrorLine,
  InputRow,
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
] as const;

type UrlConfigure = Owned & {
  readonly setUrl: (
    args: { readonly url: string },
    context: Context,
  ) => Promise<string>;
};

/** The provider's status line. */
export function LlamaModelsStatus({
  held,
}: ThingSettingsProps<typeof LlamaCppModels, typeof STATUS_READ>) {
  const { t } = useMessages(messages);
  const { status } = held.data.info;
  return <Text data-llama-cpp-status={status}>{t("modelsStatus")}</Text>;
}

/** Router URL, models, last refresh with a Manage action, and any catalog error. */
export function LlamaModelsSettings({
  held,
  kept,
  readOnly,
}: ThingSettingsProps<typeof LlamaCppModels, typeof SETTINGS_READ>) {
  const { info, models, modelsRefreshedAt: refreshed, url } = held.data;
  const manage = readOnly || kept !== null ? undefined : held.can.manage;
  const configure = readOnly || kept !== null ? undefined : held.can.configure;
  const refresh = manage?.refreshModels;
  const refreshing = useAction(manage);
  return (
    <Stack align="stretch" gap="small">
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
      <ErrorLine text={refreshing.error} />
      {info.catalog.kind === "failed" ? (
        <ErrorLine text={info.catalog.details} />
      ) : null}
    </Stack>
  );
}

/** An editor's URL field. Saving normalizes the address and immediately follows the new router. */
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
  const shown = draft ?? url;
  const typed = shown.trim();
  const dirty = typed !== url;
  const invalid = !validUrl(typed);
  const save = async () => {
    if (configure === undefined || !dirty || invalid || action.pending) {
      return;
    }
    const result = await action.run((ctx) =>
      configure.setUrl({ url: typed }, ctx),
    );
    if (result.kind === "done") {
      setDraft((current) => (current === draft ? undefined : current));
    }
  };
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
  return (
    <Stack align="stretch" gap="small">
      <RowList>
        <InputRow
          data={{ "data-llama-cpp-url": url }}
          end={
            <Button
              data-llama-cpp-url-save=""
              disabled={!dirty || invalid}
              hierarchy="secondary"
              onClick={() => void save()}
              pending={action.pending}
            >
              {t("urlSave")}
            </Button>
          }
          label={t("url")}
          onChange={setDraft}
          onSubmit={() => void save()}
          placeholder="http://127.0.0.1:9931"
          value={shown}
        />
      </RowList>
      <RowNote>{t("urlHint")}</RowNote>
      <ErrorLine text={invalid ? t("urlInvalid") : action.error} />
    </Stack>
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
