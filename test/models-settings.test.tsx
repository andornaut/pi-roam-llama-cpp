// The provider's status line on Pi Roam's page stand-ins.
import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import {
  type PageStandIns,
  pageStandIns,
} from "@earendil-works/pi-roam/v1/testing/page";
import { waitFor } from "@testing-library/dom";
import type { ComponentProps } from "react";
import { LlamaModelsStatus, LlamaUrlField } from "../models-settings.tsx";

const pi = ids.workspace("pi");
let page: PageStandIns;

beforeEach(async () => {
  page = await pageStandIns(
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
});
afterEach(() => page.close(context));

it("shows the local router sign-in status", async () => {
  const props = {
    held: { data: { info: { status: "signedIn" } } },
  } as unknown as ComponentProps<typeof LlamaModelsStatus>;
  page.render(<LlamaModelsStatus {...props} />);
  await page.screen.findByText("Signed in · local llama.cpp server");
  assert.equal(
    document
      .querySelector("[data-llama-cpp-status]")
      ?.getAttribute("data-llama-cpp-status"),
    "signedIn",
  );
  assert.deepEqual(page.errors, []);
});

it("edits and saves the router URL", async () => {
  let saved = "";
  const props = {
    url: "http://127.0.0.1:9931",
    configure: {
      setUrl: async ({ url }: { readonly url: string }) => {
        saved = url;
        return url;
      },
    },
  } as unknown as ComponentProps<typeof LlamaUrlField>;
  page.render(<LlamaUrlField {...props} />);
  const input = await page.screen.findByLabelText("llama.cpp URL");
  await page.user.clear(input);
  await page.user.type(input, "http://llamacpp.invalid:8080/v1");
  await page.user.click(page.screen.getByRole("button", { name: "Save URL" }));
  await waitFor(() => assert.equal(saved, "http://llamacpp.invalid:8080/v1"));
  assert.deepEqual(page.errors, []);
});
