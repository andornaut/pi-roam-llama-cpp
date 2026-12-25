import {
  BACKGROUND_CONTEXT as context,
  type Context,
  type ListOf,
  type NativeWatchable,
  until,
} from "@earendil-works/pi-roam/v1";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import { type KindServer, within } from "@earendil-works/pi-roam/v1/testing";

import { LlamaCppModels } from "../contract.ts";

type ModelRow = { readonly model: string };
type ModelsReference<T extends ModelRow> = {
  readonly models: NativeWatchable<ListOf<T>>;
};

export async function waitForModels<T extends ModelRow>(
  ref: ModelsReference<T>,
  ctx: Context,
  expected: readonly string[],
  label: string,
): Promise<void> {
  await until(
    ref.models,
    (list) =>
      list.rows.length === expected.length &&
      list.rows.every((row, index) => row.model === expected[index]),
    within(label, ctx),
  );
}

export async function seededProvider(k: KindServer<typeof LlamaCppModels>) {
  return k.host.root(async (ctx) => {
    const one = await ctx.get(OneThing, { kind: LlamaCppModels.name });
    return until(
      one.thing,
      (thing) => thing !== "",
      within("the seeded provider", ctx),
    );
  }, context);
}

export async function seededAdmin(k: KindServer<typeof LlamaCppModels>) {
  const ann = await k.person("Ann");
  const provider = await seededProvider(k);
  await k.role(k.pi, provider, { kind: "person", person: ann.person }, "admin");
  return { ann, provider };
}
