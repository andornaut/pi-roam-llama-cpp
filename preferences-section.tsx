// The global Preferences section linking to the shared llama.cpp provider Settings.
import { Stack } from "@earendil-works/elanor-react";
import {
  idOf,
  PI_WORKSPACE,
  type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import {
  RowNote,
  useLinks,
  useMessages,
  useThing,
  useThings,
  useWorkspace,
  ValueRow,
} from "@earendil-works/pi-roam/v1/web";

import { LlamaCppModels } from "./contract.ts";
import { messages } from "./messages.ts";

/** The Preferences section once Global's provider information is present. */
export function LlamaPreferencesSection() {
  const hold = useWorkspace(PI_WORKSPACE, INFO);
  const info = hold.kind === "ready" ? hold.held.data.info : undefined;
  return info?.present === true ? <OpenLlama pi={info.workspace} /> : null;
}

/** The row opening the discovered provider's Settings, only for readers let in on it. */
function OpenLlama({ pi }: { readonly pi: WorkspaceId }) {
  const { t } = useMessages(messages);
  const links = useLinks();
  const listed = useThings(pi, { kind: LlamaCppModels });
  const thing =
    listed.kind === "ready"
      ? listed.rows
          .map((row) => idOf(LlamaCppModels, row))
          .find((id) => id !== undefined)
      : undefined;
  const held = useThing(LlamaCppModels, pi, thing, NO_READ);
  if (thing === undefined || held.kind !== "ready") {
    return null;
  }
  if (
    held.held.can.readUrl === undefined &&
    held.held.can.configure === undefined
  ) {
    return null;
  }
  return (
    <Stack align="stretch" gap="small">
      <RowNote>{t("preferencesHint")}</RowNote>
      <ValueRow
        data={{ "data-llama-cpp-preferences-open": "" }}
        label={t("preferencesOpen")}
        href={links.href({ kind: "thing", workspace: pi, thing }, SETTINGS)}
      />
    </Stack>
  );
}

const INFO = ["info"] as const;
const NO_READ = [] as const;
const SETTINGS = { kind: "settings" } as const;
