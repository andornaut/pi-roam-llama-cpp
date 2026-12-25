// The provider's status and Settings part on page stand-ins: public ThingPart registration, URL validation and writes,
// configure/manage ticks, and viewer, embedding and kept-file read-only behavior.
import assert from "node:assert/strict";
import { afterEach, it } from "node:test";

import {
  BACKGROUND_CONTEXT as context,
  type KeptFrom,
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
import { ThingPart } from "@earendil-works/pi-roam/v1/web";
import { ThingPages } from "@earendil-works/pi-roam/v1/web/kit";
import { PreferenceSections } from "@earendil-works/pi-roam/v1/web/preferences";
import { waitFor } from "@testing-library/dom";
import type { ComponentProps, ReactNode } from "react";

import { LLAMA_PROVIDER, LlamaCppModels } from "../contract.ts";
import { LlamaModelsStatus, LlamaUrlField } from "../models-settings.tsx";
import { llamaCppPlugin } from "../plugin.ts";
import web from "../web.tsx";

const pi = ids.workspace("pi");
const provider = ids.thing("llama", LlamaCppModels);
const initialUrl = "http://127.0.0.1:9931";
const embedded = <ThingPart part="Settings" thing={provider} workspace={pi} />;

let page: PageStandIns | undefined;
afterEach(() => page?.close(context));

async function openBase(): Promise<PageStandIns> {
  const on = await pageStandIns(
    {
      tree: {
        workspace: pi,
        kind: ids.kind("pi.things.pi"),
        name: "Root",
        things: [],
      },
      builtIns: ["things"],
      facets: [],
    },
    context,
  );
  page = on;
  return on;
}

/** Open the registered Settings part with the signed-in person's ticks on the provider. */
async function openSettings(
  node: ReactNode = embedded,
  ticks: readonly string[] = ["configure", "manage"],
  kept: KeptFrom | null = null,
): Promise<PageStandIns> {
  const url = standInValue<string>(initialUrl);
  const on = await pageStandIns(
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
            kept,
          },
        ],
      },
      builtIns: [
        "things",
        "transcript",
        "mentions",
        "preferences",
        "providers",
      ],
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
            kind: "never",
          }).watch(self),
          promptCache: standInValue<PromptCache>({
            retention: "short",
            warm: true,
          }).watch(self),
          url: () => url.watch(self),
          authorize: async () => ({ auth: {} }),
          signInAgain: async () => null,
          refreshModels: async () => null,
          setPromptCache: async (change) => ({
            retention: change.retention ?? "short",
            warm: change.warm ?? true,
          }),
          setUrl: async ({ url: next }) => {
            url.set(next);
            return next;
          },
        })),
      ],
      facets: [{ name: llamaCppPlugin.name, facet: web }],
    },
    context,
  );
  page = on;
  on.render(node);
  await waitFor(() =>
    assert.notEqual(document.querySelector("[data-llama-cpp-settings]"), null),
  );
  return on;
}

function calls(on: PageStandIns, method: string) {
  return on.log.calls.filter((call) => call.method === method);
}

function assertReadOnly(on: PageStandIns): void {
  assert.equal(on.screen.queryByLabelText("URL") === null, true);
  assert.equal(on.screen.queryByText(initialUrl) !== null, true);
  assert.equal(
    on.screen.queryByRole("button", { name: "Refresh models" }) === null,
    true,
  );
  assert.deepEqual(on.errors, []);
}

it("registers provider Settings without a global Preferences section", () => {
  const contributions: [unknown, unknown][] = [];
  const self = {
    contribute: (registry: unknown, value: unknown) => {
      contributions.push([registry, value]);
    },
  } as unknown as Parameters<typeof web.setup>[1];
  web.setup({} as Parameters<typeof web.setup>[0], self);
  const pages = contributions.find(
    ([registry]) => registry === ThingPages,
  )?.[1] as readonly { kind: string; settings?: unknown }[] | undefined;
  assert.equal(pages?.length, 1);
  assert.equal(pages?.[0]?.kind, LlamaCppModels.name);
  assert.notEqual(pages?.[0]?.settings, undefined);
  assert.equal(
    contributions.some(([registry]) => registry === PreferenceSections),
    false,
  );
});

it("shows the local router sign-in status", async () => {
  const on = await openBase();
  const props = {
    held: { data: { info: { status: "signedIn" } } },
  } as unknown as ComponentProps<typeof LlamaModelsStatus>;
  on.render(<LlamaModelsStatus {...props} />);
  await on.screen.findByText("Signed in · local llama.cpp server");
  assert.equal(
    document
      .querySelector("[data-llama-cpp-status]")
      ?.getAttribute("data-llama-cpp-status"),
    "signedIn",
  );
  assert.deepEqual(on.errors, []);
});

type SetUrl = (args: { readonly url: string }) => Promise<string>;

/** Render the URL field alone with `setUrl` as its write. */
async function openField(
  setUrl: SetUrl,
): Promise<{ on: PageStandIns; input: HTMLInputElement }> {
  const on = await openBase();
  const props = {
    url: initialUrl,
    configure: { setUrl },
  } as unknown as ComponentProps<typeof LlamaUrlField>;
  on.render(<LlamaUrlField {...props} />);
  const input = (await on.screen.findByLabelText("URL")) as HTMLInputElement;
  return { on, input };
}

it("saves the router URL once on Enter, not again on blur", async () => {
  const saved: string[] = [];
  const { input, on } = await openField(async ({ url }) => {
    saved.push(url);
    return url;
  });
  await on.user.clear(input);
  await on.user.type(input, " http://llamacpp.invalid:8080/v1 {Enter}");
  await waitFor(() =>
    assert.deepEqual(saved, ["http://llamacpp.invalid:8080/v1"]),
  );
  await waitFor(() => assert.equal(input.value, initialUrl));
  await on.user.tab();
  assert.equal(saved.length, 1);
  assert.deepEqual(on.errors, []);
});

it("does not save an unchanged URL on blur", async () => {
  const saved: string[] = [];
  const { input, on } = await openField(async ({ url }) => {
    saved.push(url);
    return url;
  });
  await on.user.type(input, "0");
  await on.user.type(input, "{Backspace} ");
  await on.user.tab();
  await waitFor(() => assert.equal(input.value, initialUrl));
  assert.deepEqual(saved, []);
});

it("takes no edits or second save while a save is out", async () => {
  const saved: string[] = [];
  const answer = Promise.withResolvers<string>();
  const { input, on } = await openField(({ url }) => {
    saved.push(url);
    return answer.promise;
  });
  await on.user.clear(input);
  await on.user.type(input, "http://first.invalid{Enter}");
  await waitFor(() => assert.equal(input.readOnly, true));
  await on.user.type(input, "/late{Enter}");
  await on.user.tab();
  assert.equal(input.value, "http://first.invalid");
  assert.deepEqual(saved, ["http://first.invalid"]);
  answer.resolve("http://first.invalid");
  await waitFor(() => assert.equal(input.readOnly, false));
  assert.deepEqual(on.errors, []);
});

it("keeps a draft whose save failed and retries it", async () => {
  const saved: string[] = [];
  const { input, on } = await openField(async ({ url }) => {
    saved.push(url);
    if (saved.length === 1) {
      throw new Error("refused");
    }
    return url;
  });
  await on.user.clear(input);
  await on.user.type(input, "http://retry.invalid");
  await on.user.tab();
  await waitFor(() => assert.equal(saved.length, 1));
  await waitFor(() => assert.equal(input.readOnly, false));
  assert.equal(input.value, "http://retry.invalid");
  await on.user.type(input, "{Enter}");
  await waitFor(() => assert.equal(saved.length, 2));
  await waitFor(() => assert.equal(input.value, initialUrl));
});

it("renders the registered Settings part, saves a valid URL on blur and refreshes separately", async () => {
  const on = await openSettings();
  const input = (await on.screen.findByLabelText("URL")) as HTMLInputElement;
  assert.equal(input.value, initialUrl);
  assert.equal(on.screen.queryByRole("button", { name: /save/i }), null);

  await on.user.clear(input);
  await on.user.type(input, "http://user:secret@example.com");
  await on.screen.findByText(
    "Enter an HTTP or HTTPS URL without embedded credentials.",
  );
  await on.user.tab();
  assert.equal(input.value, "http://user:secret@example.com");
  assert.equal(calls(on, "setUrl").length, 0);

  await on.user.clear(input);
  await on.user.type(input, "http://llamacpp.invalid:8080/v1");
  assert.equal(calls(on, "setUrl").length, 0);
  await on.user.tab();
  await waitFor(() => assert.equal(calls(on, "setUrl").length, 1));
  assert.deepEqual(calls(on, "setUrl")[0]?.args, {
    url: "http://llamacpp.invalid:8080/v1",
  });
  assert.equal(calls(on, "refreshModels").length, 0);

  await on.user.click(
    on.screen.getByRole("button", { name: "Refresh models" }),
  );
  await waitFor(() => assert.equal(calls(on, "refreshModels").length, 1));
  assert.deepEqual(on.errors, []);
});

it("restores the fallback address when the URL is cleared", async () => {
  const on = await openSettings();
  const input = await on.screen.findByLabelText("URL");
  await on.user.clear(input);
  await on.user.tab();
  await waitFor(() => assert.equal(calls(on, "setUrl").length, 1));
  assert.deepEqual(calls(on, "setUrl")[0]?.args, { url: "" });
});

it("shows labelled values without actions for a viewer", async () => {
  const on = await openSettings(embedded, ["read", "readUrl"]);
  assertReadOnly(on);
  assert.equal(calls(on, "setUrl").length, 0);
  assert.equal(calls(on, "refreshModels").length, 0);
});

it("shows labelled values without actions for a read-only ThingPart", async () => {
  const on = await openSettings(
    <ThingPart part="Settings" readOnly thing={provider} workspace={pi} />,
  );
  assertReadOnly(on);
  assert.equal(calls(on, "setUrl").length, 0);
  assert.equal(calls(on, "refreshModels").length, 0);
});

it("shows labelled values without actions for a config-kept provider", async () => {
  const on = await openSettings(embedded, ["configure", "manage"], {
    keeper: llamaCppPlugin.name,
    layer: "pi",
    file: "pi.json",
  });
  assertReadOnly(on);
  assert.equal(calls(on, "setUrl").length, 0);
  assert.equal(calls(on, "refreshModels").length, 0);
});
