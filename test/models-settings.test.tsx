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

import {
  LlamaModelsStatus,
  LlamaUrlField,
  RefreshIntervalField,
} from "../models-settings.tsx";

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
  const input = await page.screen.findByLabelText("URL");
  await page.user.clear(input);
  await page.user.type(input, "http://llamacpp.invalid:8080/v1");
  await page.user.click(page.screen.getByRole("button", { name: "Save URL" }));
  await waitFor(() => assert.equal(saved, "http://llamacpp.invalid:8080/v1"));
  assert.deepEqual(page.errors, []);
});

it("edits the refresh interval and restores the default with a blank value", async () => {
  let saved = 0;
  const props = {
    refreshSeconds: 60,
    configure: {
      setRefreshSeconds: async ({
        refreshSeconds,
      }: {
        readonly refreshSeconds: number;
      }) => {
        saved = refreshSeconds;
        return refreshSeconds;
      },
    },
  } as unknown as ComponentProps<typeof RefreshIntervalField>;
  page.render(<RefreshIntervalField {...props} />);
  const input = await page.screen.findByLabelText("Refresh interval (seconds)");
  await page.user.clear(input);
  await page.user.type(input, "120");
  await page.user.click(
    page.screen.getByRole("button", { name: "Save interval" }),
  );
  await waitFor(() => assert.equal(saved, 120));

  await page.user.clear(input);
  await page.user.click(
    page.screen.getByRole("button", { name: "Save interval" }),
  );
  await waitFor(() => assert.equal(saved, 3600));
  assert.deepEqual(page.errors, []);
});

it("shows the refresh interval read-only without an editor", async () => {
  page.render(
    <RefreshIntervalField refreshSeconds={3600} configure={undefined} />,
  );
  await page.screen.findByText("Refresh interval (seconds)");
  assert.equal(page.screen.getByText("3600") !== null, true);
  assert.equal(
    page.screen.queryByLabelText("Refresh interval (seconds)"),
    null,
  );
  assert.equal(
    page.screen.queryByRole("button", { name: "Save interval" }),
    null,
  );
  assert.deepEqual(page.errors, []);
});

it("rejects invalid refresh intervals without saving them", async () => {
  let saves = 0;
  const props = {
    refreshSeconds: 3600,
    configure: {
      setRefreshSeconds: async ({
        refreshSeconds,
      }: {
        readonly refreshSeconds: number;
      }) => {
        saves += 1;
        return refreshSeconds;
      },
    },
  } as unknown as ComponentProps<typeof RefreshIntervalField>;
  page.render(<RefreshIntervalField {...props} />);
  const input = await page.screen.findByLabelText("Refresh interval (seconds)");
  const save = page.screen.getByRole("button", { name: "Save interval" });
  for (const value of ["0", "86401", "1.5", "abc"]) {
    // eslint-disable-next-line no-await-in-loop -- Clear the field before entering the next value.
    await page.user.clear(input);
    // eslint-disable-next-line no-await-in-loop -- Type only after the field is clear.
    await page.user.type(input, value);
    assert.equal((save as HTMLButtonElement).disabled, true);
    // eslint-disable-next-line no-await-in-loop -- Read the error after this input is processed.
    await page.screen.findByText(
      "Enter a whole number from 1 to 86400, or leave blank for 3600 seconds.",
    );
  }
  assert.equal(saves, 0);
  assert.deepEqual(page.errors, []);
});
