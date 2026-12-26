// This module uses node:http because fetch ends a response whose body is idle
// for five minutes, and a quiet router sends none.
import http from "node:http";
import https from "node:https";
import { setTimeout as delay } from "node:timers/promises";

/** How long the router may take to answer the request; the stream itself has no limit. */
const ANSWER_TIMEOUT_MS = 15_000;
/** How long a silent connection waits before TCP checks that the router is still there. */
const KEEP_ALIVE_MS = 60_000;
/** Largest delay accepted by Node timers, about 24.8 days. */
export const MAX_TIMER_DELAY_MS = 2_147_483_647;

export type RouterEventsHandler = {
  readonly opened: () => void;
  readonly changed: () => void;
};

/** How one connection ended; `unsupported`: this router has no such stream. */
export type RouterEventsEnd = "ended" | "unsupported";

/** Parses Retry-After seconds or an HTTP-date, answering undefined for a missing or invalid value. */
export function retryAfterMs(
  value: string | string[] | undefined,
  now = Date.now(),
): number | undefined {
  const header = Array.isArray(value) ? value[0] : value;
  if (header === undefined) {
    return undefined;
  }
  const text = header.trim();
  if (/^\d+$/u.test(text)) {
    const seconds = Number(text);
    if (
      !Number.isSafeInteger(seconds) ||
      seconds > Math.floor(Number.MAX_SAFE_INTEGER / 1000)
    ) {
      return undefined;
    }
    return seconds * 1000;
  }
  if (!text.endsWith("GMT")) {
    return undefined;
  }
  const at = Date.parse(text);
  return Number.isNaN(at) ? undefined : Math.max(0, at - now);
}

/** Waits for the full delay in chunks that Node timers can represent. */
export async function waitForRetry(
  milliseconds: number,
  signal: AbortSignal,
  wait: (milliseconds: number, signal: AbortSignal) => Promise<void> = (
    ms,
    abortSignal,
  ) => delay(ms, undefined, { signal: abortSignal }),
): Promise<void> {
  let remaining = milliseconds;
  while (remaining > MAX_TIMER_DELAY_MS) {
    // eslint-disable-next-line no-await-in-loop -- each chunk starts after the previous one.
    await wait(MAX_TIMER_DELAY_MS, signal);
    remaining -= MAX_TIMER_DELAY_MS;
  }
  await wait(remaining, signal);
}

/** Whether event `value` changes what the catalog lists: its models, their context window or their thinking levels. */
export function changesCatalog(value: unknown): boolean {
  if (typeof value !== "object" || value === null || !("event" in value)) {
    return false;
  }
  switch (value.event) {
    case "models_reload":
    case "model_remove":
    case "download_finished":
      return true;
    // Older routers call it `status_change`. Loading, its progress and sleeping change nothing listed.
    case "model_status":
    case "status_change": {
      const data = "data" in value ? value.data : undefined;
      return (
        typeof data === "object" &&
        data !== null &&
        "status" in data &&
        (data.status === "loaded" || data.status === "unloaded")
      );
    }
    default:
      return false;
  }
}

/** Reads the `data` of each server-sent event from chunks of text, calling `event` with it once its event is whole. */
export function sseReader(event: (data: string) => void) {
  let rest = "";
  let data: string[] = [];
  return (chunk: string): void => {
    const lines = (rest + chunk).split("\n");
    rest = lines.pop() ?? "";
    for (const raw of lines) {
      const line = raw.replace(/\r$/u, "");
      if (line.startsWith("data:")) {
        data.push(line.slice("data:".length).trimStart());
      } else if (line === "" && data.length > 0) {
        event(data.join("\n"));
        data = [];
      }
    }
  };
}

/** Follows the events of the router at `serverUrl` over one connection, until it ends or `signal` aborts. */
export function followRouterEvents(
  serverUrl: string,
  { changed, opened }: RouterEventsHandler,
  signal: AbortSignal,
  onRetryAfter?: (milliseconds: number | undefined) => void,
): Promise<RouterEventsEnd> {
  return new Promise((resolve) => {
    const url = new URL(`${serverUrl}/models/sse`);
    const request = (url.protocol === "https:" ? https : http).get(url, {
      agent: false,
      headers: { Accept: "text/event-stream" },
      signal,
    });
    const answered = setTimeout(() => request.destroy(), ANSWER_TIMEOUT_MS);
    const end = (how: RouterEventsEnd) => {
      clearTimeout(answered);
      resolve(how);
    };
    request.on("socket", (socket) => socket.setKeepAlive(true, KEEP_ALIVE_MS));
    request.on("error", () => end("ended"));
    request.on("close", () => end("ended"));
    request.on("response", (response) => {
      clearTimeout(answered);
      const { statusCode = 0 } = response;
      const isStream =
        response.headers["content-type"]?.startsWith("text/event-stream") ===
        true;
      if (statusCode !== 200 || !isStream) {
        if (statusCode === 408 || statusCode === 429) {
          // Transient responses end for retry; a valid 429 Retry-After supplies the delay.
          onRetryAfter?.(
            statusCode === 429
              ? retryAfterMs(response.headers["retry-after"])
              : undefined,
          );
          end("ended");
        } else {
          // Server errors end for retry; other responses mark the stream unsupported.
          end(statusCode >= 500 ? "ended" : "unsupported");
        }
        request.destroy();
        return;
      }
      response.setEncoding("utf8");
      response.on("error", () => end("ended"));
      response.on(
        "data",
        sseReader((data) => {
          try {
            if (changesCatalog(JSON.parse(data))) {
              changed();
            }
          } catch {
            // Malformed event data does not identify a catalog change.
          }
        }),
      );
      opened();
    });
  });
}
