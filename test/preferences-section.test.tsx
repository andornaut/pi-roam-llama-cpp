// The global Preferences section on page stand-ins: registration, dynamic provider discovery and access checks.
import assert from "node:assert/strict";
import { afterEach, it } from "node:test";

import {
  BACKGROUND_CONTEXT as context,
  type ListOf,
} from "@earendil-works/pi-roam/v1";
import type {
  ModelInfo,
  ModelProviderInfo,
  ModelsRefreshedAt,
  PromptCache,
} from "@earendil-works/pi-roam/v1/providers";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import {
  type PageStandIns,
  pageStandIns,
  standIn,
  standInValue,
} from "@earendil-works/pi-roam/v1/testing/page";
import { useRegistry } from "@earendil-works/pi-roam/v1/web";
import { PreferenceSections } from "@earendil-works/pi-roam/v1/web/preferences";
import { waitFor } from "@testing-library/dom";

import { LLAMA_PROVIDER, LlamaCppModels } from "../contract.ts";
import { llamaCppPlugin } from "../plugin.ts";
import { LlamaPreferencesSection } from "../preferences-section.tsx";
import web from "../web.tsx";

const pi = ids.workspace("pi");
const provider = ids.thing("llama", LlamaCppModels);
let page: PageStandIns | undefined;
afterEach(() => page?.close(context));

function SectionNames() {
  const sections = useRegistry(PreferenceSections);
  return (
    <div data-section-names>
      {(sections ?? []).map((section) => section.name).join(",")}
    </div>
  );
}

async function open(ticks: readonly string[]): Promise<void> {
  page = await pageStandIns(
    {
      tree: {
        workspace: pi,
        kind: ids.kind("pi.things.pi"),
        name: "Root",
        things: [
          {
            thing: provider,
            kind: LlamaCppModels.name,
            name: "llama.cpp",
            ticks,
          },
        ],
      },
      builtIns: ["things", "preferences"],
      serve: [
        standIn(LlamaCppModels, ({ self }) => ({
          info: standInValue<ModelProviderInfo>({
            providerType: LLAMA_PROVIDER,
            providerName: "llama.cpp",
            method: "api_key",
            status: "signedIn",
            catalog: { kind: "listed" },
          }).watch(self),
          models: standInValue<ListOf<ModelInfo>>({
            rows: [],
            moreAfter: false,
          }).watch(self),
          modelsRefreshedAt: standInValue<ModelsRefreshedAt>({
            kind: "none",
          }).watch(self),
          promptCache: standInValue<PromptCache>({
            retention: "short",
            warm: true,
          }).watch(self),
          url: () =>
            standInValue<string>("http://llamacpp.invalid:8080").watch(self),
          refreshSeconds: () => standInValue<number>(3600).watch(self),
          authorize: async () => ({ auth: {} }),
          signInAgain: async () => null,
          refreshModels: async () => null,
          setPromptCache: async (change) => ({
            retention: change.retention ?? "short",
            warm: change.warm ?? true,
          }),
          setUrl: async ({ url }) => url,
          setRefreshSeconds: async ({ refreshSeconds }) => refreshSeconds,
        })),
      ],
      facets: [{ name: llamaCppPlugin.name, facet: web }],
    },
    context,
  );
  page.render(
    <>
      <SectionNames />
      <LlamaPreferencesSection />
    </>,
  );
}

it("registers the section and links to the discovered provider Settings", async () => {
  await open(["readUrl"]);
  const link = await page!.screen.findByRole("link", {
    name: "Open llama.cpp provider Settings",
  });
  assert.ok(link.getAttribute("href")?.includes("settings"));
  assert.ok(link.getAttribute("href")?.includes(provider));
  await waitFor(() =>
    assert.equal(
      document
        .querySelector("[data-section-names]")
        ?.textContent?.includes("llama-cpp"),
      true,
    ),
  );
  assert.deepEqual(page!.errors, []);
});

it("offers the Settings link to a provider editor", async () => {
  await open(["configure"]);
  const link = await page!.screen.findByRole("link", {
    name: "Open llama.cpp provider Settings",
  });
  assert.ok(link.getAttribute("href")?.includes("settings"));
  assert.deepEqual(page!.errors, []);
});

it("does not offer the Settings link without read permission", async () => {
  await open([]);
  await waitFor(() =>
    assert.equal(
      document
        .querySelector("[data-section-names]")
        ?.textContent?.includes("llama-cpp"),
      true,
    ),
  );
  assert.equal(
    page!.screen.queryByRole("link", {
      name: "Open llama.cpp provider Settings",
    }),
    null,
  );
  assert.deepEqual(page!.errors, []);
});
