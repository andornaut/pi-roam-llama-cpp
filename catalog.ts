// llama.cpp router catalog reading and conversion to pi-ai chat models. Adapted from Pi's native llama.cpp provider;
// this module has no Pi Roam facet state, so the router protocol can be tested against an independent fake server.
import type { Api, Model } from "@earendil-works/pi-roam/v1";
import type { ModelId } from "@earendil-works/pi-roam/v1/providers";

import { LLAMA_PROVIDER } from "./contract.ts";

export type ChatModel = Model<Api>;

export type RouterModel = {
  readonly id: string;
  readonly status: {
    readonly value: string;
    readonly failed?: boolean;
    readonly args?: readonly string[];
  };
  readonly context_length?: number;
  readonly meta?: { readonly n_ctx?: number; readonly n_ctx_train?: number };
  readonly source?: string;
  readonly architecture?: {
    readonly input_modalities?: readonly string[];
    readonly output_modalities?: readonly string[];
  };
};

export type RouterProps = {
  readonly models_autoload?: boolean;
  readonly chat_template?: string;
  readonly chat_template_caps?: {
    readonly reasoning_effort_levels?: readonly string[];
  };
};

type ModelKind =
  | { readonly type: "preset" | "models-dir" | "cache" | "unknown" }
  | { readonly type: "preset-repo" | "preset-draft"; readonly preset: string };

type PresetRepo = { readonly preset: string; readonly repo: string };

type Thinking = {
  readonly reasoning: boolean;
  readonly thinkingLevelMap?: Model<Api>["thinkingLevelMap"];
  readonly compat: NonNullable<Model<Api>["compat"]>;
};

const NO_THINKING_COMPAT = { supportsReasoningEffort: false } as const;
const EFFORT_LEVELS = [
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;
const CONTEXT_FLAGS: readonly string[] = ["--ctx-size", "-c", "-ctx"];
const REQUEST_TIMEOUT_MS = 15_000;
const EFFORT_KWARGS = {
  enable_thinking: { $var: "thinking.enabled" },
  reasoning_effort: { $var: "thinking.effort" },
};

/** A router address without a trailing slash or `/v1`; query strings and fragments are discarded. */
export function normalizeServerUrl(value: string): string {
  const url = new URL(value.trim());
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Server URL must use http or https");
  }
  if (url.username !== "" || url.password !== "") {
    throw new Error("Server URL must not include credentials");
  }
  url.hash = "";
  url.search = "";
  url.pathname = url.pathname.replace(/\/+$/u, "").replace(/\/v1$/u, "") || "/";
  return url.toString().replace(/\/$/u, "");
}

/** The OpenAI-compatible inference base for a router address. */
export function inferenceUrl(serverUrl: string): string {
  return `${normalizeServerUrl(serverUrl)}/v1`;
}

/** The owner-configured router address, Pi's default when the variable is unset. */
export function serverUrlFromEnv(env: NodeJS.ProcessEnv = process.env): string {
  return normalizeServerUrl(
    env.PI_ROAM_LLAMA_CPP_URL || "http://127.0.0.1:9931",
  );
}

/**
 * Reads the router's current selectable chat models. Loaded and sleeping models always appear; unloaded models appear
 * only with router autoload. Loaded models' `/props` supplies thinking metadata; unloaded models retain the previous
 * catalog's metadata when this refresh has it.
 */
export async function readRouterCatalog(
  serverUrl: string,
  previous: ReadonlyMap<string, ChatModel> = new Map(),
  signal?: AbortSignal,
): Promise<ChatModel[]> {
  const normalized = normalizeServerUrl(serverUrl);
  const payload = await requestJson(normalized, "/models", signal);
  const entries = parseCatalog(payload);
  const global = await requestProps(normalized, "/props", signal);
  const autoload = global.models_autoload === true;
  const selectable = classifyLlamaModels(entries).filter(
    ({ model }) => modelIsSelectable(model, autoload) && isChatModel(model),
  );
  return Promise.all(
    selectable.map(async ({ kind, model }) => {
      const props = isLoadedOrSleeping(model)
        ? await requestProps(
            normalized,
            `/props?${new URLSearchParams({ model: model.id, autoload: "false" })}`,
            signal,
          )
        : undefined;
      return toChatModel(
        model,
        kind,
        normalized,
        previous.get(model.id),
        props,
      );
    }),
  );
}

/** Whether the router offers this entry for a chat request now. */
export function modelIsSelectable(
  model: RouterModel,
  routerAutoload: boolean,
): boolean {
  if (isLoadedOrSleeping(model)) {
    return true;
  }
  return (
    routerAutoload &&
    model.status.value === "unloaded" &&
    model.status.failed !== true
  );
}

function isLoadedOrSleeping(model: RouterModel): boolean {
  return model.status.value === "loaded" || model.status.value === "sleeping";
}

/** Decision-only entries are classifiers, not chat models. */
export function isChatModel(model: RouterModel): boolean {
  const outputs = model.architecture?.output_modalities ?? [];
  return !outputs.includes("decisions") || outputs.includes("text");
}

async function requestProps(
  serverUrl: string,
  path: string,
  signal?: AbortSignal,
): Promise<RouterProps> {
  const value = await requestJson(serverUrl, path, signal);
  if (!isRecord(value)) {
    throw new Error("llama.cpp returned invalid router properties");
  }
  const caps = isRecord(value.chat_template_caps)
    ? value.chat_template_caps
    : undefined;
  const levels = caps?.reasoning_effort_levels;
  return {
    ...(typeof value.models_autoload === "boolean"
      ? { models_autoload: value.models_autoload }
      : {}),
    ...(typeof value.chat_template === "string"
      ? { chat_template: value.chat_template }
      : {}),
    ...(Array.isArray(levels) &&
    levels.every((level) => typeof level === "string")
      ? { chat_template_caps: { reasoning_effort_levels: levels } }
      : {}),
  };
}

async function requestJson(
  serverUrl: string,
  path: string,
  signal?: AbortSignal,
): Promise<unknown> {
  const normalized = normalizeServerUrl(serverUrl);
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const linked =
    signal === undefined ? timeout : AbortSignal.any([signal, timeout]);
  let response: Response;
  try {
    response = await fetch(`${normalized}${path}`, {
      headers: { Accept: "application/json" },
      signal: linked,
    });
  } catch (error) {
    if (linked.aborted) {
      throw error;
    }
    throw new Error(`Could not reach llama.cpp server at ${normalized}`, {
      cause: error,
    });
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    payload = undefined;
  }
  if (!response.ok) {
    const message =
      isRecord(payload) &&
      isRecord(payload.error) &&
      typeof payload.error.message === "string"
        ? payload.error.message
        : `llama.cpp returned HTTP ${response.status}`;
    throw new Error(message);
  }
  return payload;
}

function parseCatalog(payload: unknown): RouterModel[] {
  if (!isRecord(payload) || !Array.isArray(payload.data)) {
    throw new Error("llama.cpp returned an invalid model catalog");
  }
  return payload.data.map((entry) => {
    if (
      !isRecord(entry) ||
      typeof entry.id !== "string" ||
      !isRecord(entry.status) ||
      typeof entry.status.value !== "string"
    ) {
      throw new Error("Server is not running in llama.cpp router mode");
    }
    return entry as unknown as RouterModel;
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function toChatModel(
  model: RouterModel,
  kind: ModelKind,
  serverUrl: string,
  previous: ChatModel | undefined,
  props: RouterProps | undefined,
): ChatModel {
  const contextWindow = contextWindowOf(model, previous);
  const thinking =
    props === undefined ? storedThinking(previous) : thinkingFromProps(props);
  const { label, rank } = llamaModelMetadata(kind);
  return {
    id: model.id as ModelId,
    name: model.id,
    api: "openai-completions",
    provider: LLAMA_PROVIDER,
    baseUrl: inferenceUrl(serverUrl),
    reasoning: thinking.reasoning,
    ...(thinking.thinkingLevelMap === undefined
      ? {}
      : { thinkingLevelMap: thinking.thinkingLevelMap }),
    input: model.architecture?.input_modalities?.includes("image")
      ? ["text", "image"]
      : ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow,
    maxTokens: contextWindow,
    rank,
    ...(label === undefined ? {} : { label }),
    compat: {
      supportsStore: false,
      supportsUsageInStreaming: true,
      supportsStrictMode: false,
      maxTokensField: "max_tokens",
      ...thinking.compat,
    },
  } as ChatModel;
}

function contextWindowOf(
  model: RouterModel,
  previous: ChatModel | undefined,
): number {
  const runtime = model.meta?.n_ctx;
  if (runtime !== undefined && runtime > 0) {
    return runtime;
  }
  const args = model.status.args ?? [];
  for (let index = 0; index < args.length - 1; index++) {
    if (!CONTEXT_FLAGS.includes(args[index] ?? "")) {
      continue;
    }
    const configured = Number(args[index + 1]);
    if (Number.isSafeInteger(configured) && configured > 0) {
      return configured;
    }
  }
  if (previous !== undefined && previous.contextWindow > 0) {
    return previous.contextWindow;
  }
  const trained = model.meta?.n_ctx_train ?? model.context_length;
  return trained !== undefined && trained > 0 ? trained : 128_000;
}

function storedThinking(model: ChatModel | undefined): Thinking {
  if (model === undefined) {
    return { reasoning: false, compat: NO_THINKING_COMPAT };
  }
  const { chatTemplateKwargs, thinkingFormat } = (model.compat ?? {}) as {
    readonly thinkingFormat?: string;
    readonly chatTemplateKwargs?: unknown;
  };
  return {
    reasoning: model.reasoning,
    ...(model.thinkingLevelMap === undefined
      ? {}
      : { thinkingLevelMap: model.thinkingLevelMap }),
    compat: {
      supportsReasoningEffort: false,
      ...(thinkingFormat === undefined ? {} : { thinkingFormat }),
      ...(chatTemplateKwargs === undefined ? {} : { chatTemplateKwargs }),
    },
  } as Thinking;
}

/** Thinking levels and request fields rendered by a model's chat template. */
export function thinkingFromProps(props: RouterProps): Thinking {
  const levels = new Set(
    props.chat_template_caps?.reasoning_effort_levels ?? [],
  );
  if (EFFORT_LEVELS.some((level) => levels.has(level))) {
    const map: Record<string, string | null> = levels.has("none")
      ? { off: "none" }
      : {};
    for (const level of EFFORT_LEVELS) {
      map[level] = levels.has(level) ? level : null;
    }
    return {
      reasoning: true,
      thinkingLevelMap: map as Model<Api>["thinkingLevelMap"],
      compat: {
        supportsReasoningEffort: false,
        thinkingFormat: "chat-template",
        chatTemplateKwargs: EFFORT_KWARGS,
      },
    } as Thinking;
  }
  if (props.chat_template?.includes("enable_thinking")) {
    return {
      reasoning: true,
      thinkingLevelMap: {
        off: "off",
        minimal: null,
        low: null,
        medium: "medium",
        high: null,
        xhigh: null,
      },
      compat: {
        supportsReasoningEffort: false,
        thinkingFormat: "qwen-chat-template",
      },
    } as Thinking;
  }
  return { reasoning: false, compat: NO_THINKING_COMPAT };
}

/** Each catalog entry with its source kind, in router order. */
export function classifyLlamaModels(
  catalog: readonly RouterModel[],
): { model: RouterModel; kind: ModelKind }[] {
  const repos = presetRepos(catalog, "--hf-repo");
  const drafts = presetRepos(catalog, "--hf-repo-draft");
  return catalog.map((model) => ({
    model,
    kind: kindOf(model, repos, drafts),
  }));
}

function presetRepos(
  catalog: readonly RouterModel[],
  flag: string,
): PresetRepo[] {
  const repos: PresetRepo[] = [];
  for (const model of catalog) {
    if (model.source !== "preset") {
      continue;
    }
    const args = model.status.args ?? [];
    for (let index = 0; index < args.length - 1; index++) {
      if (args[index] === flag) {
        repos.push({
          preset: model.id,
          repo: (args[index + 1] ?? "").toLowerCase(),
        });
      }
    }
  }
  return repos;
}

function kindOf(
  model: RouterModel,
  repos: readonly PresetRepo[],
  drafts: readonly PresetRepo[],
): ModelKind {
  switch (model.source) {
    case "preset":
      return { type: "preset" };
    case "models_dir":
      return { type: "models-dir" };
    case "cache": {
      const repo = repos.find((entry) => cacheEntryOf(model.id, entry.repo));
      if (repo) {
        return { type: "preset-repo", preset: repo.preset };
      }
      const draft = drafts.find((entry) => cacheEntryOf(model.id, entry.repo));
      return draft
        ? { type: "preset-draft", preset: draft.preset }
        : { type: "cache" };
    }
    default:
      return { type: "unknown" };
  }
}

function cacheEntryOf(id: string, repo: string): boolean {
  const lower = id.toLowerCase();
  return repo.includes(":") ? lower === repo : lower.startsWith(`${repo}:`);
}

function llamaModelMetadata(kind: ModelKind): { rank: number; label?: string } {
  let metadata: { rank: number; label?: string };
  switch (kind.type) {
    case "preset":
      metadata = { rank: 0, label: "preset" };
      break;
    case "models-dir":
      metadata = { rank: 0, label: "models-dir" };
      break;
    case "cache":
      metadata = { rank: 1, label: "hf cache" };
      break;
    case "preset-repo":
      metadata = { rank: 2, label: `hf cache · same repo as ${kind.preset}` };
      break;
    case "preset-draft":
      metadata = { rank: 3, label: `hf cache · draft for ${kind.preset}` };
      break;
    case "unknown":
      metadata = { rank: 0 };
      break;
  }
  return metadata;
}
