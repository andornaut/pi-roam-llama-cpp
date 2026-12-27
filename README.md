# llama.cpp

[![Test](https://github.com/andornaut/pi-roam-llama-cpp/actions/workflows/test.yml/badge.svg?branch=main&event=push)](https://github.com/andornaut/pi-roam-llama-cpp/actions/workflows/test.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/license/MIT)

Pi Roam plugin that offers the live models of a llama.cpp router. It reads the [router](https://llama.app/)'s catalog directly, offers its chat models in Pi Roam's model picker, and sends requests through pi-ai's OpenAI chat-completions implementation. It does not read or write `models.json`.

## Features

- Live model discovery that follows the router's own events, a manual **Refresh models** action, and a Settings note when automatic updates are unavailable
- Loaded and sleeping models always selectable; unloaded models selectable when router autoload is enabled
- Context-window, image-input, source-label and ranking metadata from the router
- Thinking levels from loaded and sleeping models' chat templates, retained for unloaded models while the plugin keeps its last catalog
- Decision-only models excluded from chat
- Catalog refreshed when Pi Roam starts, and when the router reports a change
- The last good catalog retained with a non-blocking stale-catalog warning when a later refresh fails; failed refreshes retry after 30 seconds
- An editable **URL** in provider Settings; saving immediately fetches the new router without a restart
- Provider Settings with models, refresh status, errors and notices
- No catalog file, symlink, credential file or background system service

## Requirements

- Pi Roam `^1.11.0`
- A llama.cpp server running in **router mode**, with `/models` and `/props`
- A router that does not require authentication; this version uses the placeholder key `local`
- Node.js `26.15.1` or later for development

## Installation

With Pi Roam running, install the plugin. The command asks for confirmation; noninteractive use requires `--yes`:

```bash
pi-roam plugin install npm:@andornaut/pi-roam-llama-cpp
```

Restart Pi Roam if the Plugins page requests it. A foreground server started with `pi-roam server` must be restarted by its operator.

This is a Pi Roam plugin. `pi install` does not load it into the `pi` CLI.

## Configuration

Open **Things → Model providers → llama.cpp → Settings**, edit **URL**, and leave the field or press Enter to save it. HTTP and HTTPS addresses are accepted, with or without a trailing `/v1`. Invalid addresses, including those with embedded credentials, are not saved. Saving stores the address in Pi Roam, clears the old router's catalog, and fetches the new router immediately. No environment edit or restart is needed.

The URL is shared with everyone and all agent workers, not a personal preference.

### Agent API

Sessions can read the shared Settings with `andornaut__llama_cpp__models__config`. Agents with Admin in the calling session can change them with `andornaut__llama_cpp__models__set_url`, `andornaut__llama_cpp__models__refresh_models`, and `andornaut__llama_cpp__models__set_prompt_cache`. Each call rechecks that session role on the server and refuses a config-kept provider. The `provider` argument is the provider id from `pi__things__workspace__things`.

### Refresh events

The catalog is fetched:

- when Pi Roam starts, or the plugin is installed or reloaded, also with no page open;
- when a new **URL** is saved, or someone chooses **Refresh models**;
- when the router's event stream (`GET /models/sse`) reports that its model list was reloaded, a model was removed, a download finished, or a model was loaded or unloaded;
- when that stream opens again after it ended, because the router may have restarted. Ordinary ended streams reconnect after 5 seconds. HTTP 408 and 429 responses reconnect as transient responses, with a valid 429 `Retry-After` honored and the 5-second delay as fallback. Other sub-500 responses remain unsupported;
- 30 seconds after a failed fetch, until one succeeds. A fetch times out after 15 seconds.

A router without the event stream gets no event-driven refreshes. Settings explains that automatic updates are unavailable and **Refresh models** is required after changing its models.

### Fallback address

Clear the URL field and leave it to restore `http://127.0.0.1:9931`. A loopback fallback refers to the Pi Roam server machine, not the browser machine.

If you previously used `PI_ROAM_LLAMA_CPP_URL`, copy its router address into **URL** and save it. The environment variable is no longer read. A blank **URL** always restores loopback, including after a restart.

### Example configuration

A saved **URL** takes precedence over the fallback. A blank value uses the built-in loopback default. For example, a saved URL can use `http://llamacpp.example.com:8080`; the loopback default can be represented by `http://loopback.example.com:9931`. These are documentation placeholders, not live endpoints. Router autoload is enabled. Authenticated routers, decision/classifier models, image generation, and plugin-managed load, unload and download controls are not enabled.

Settings storage allows router changes without editing the service or restarting Pi Roam. Embedded credentials are rejected, and authenticated-router support is not enabled. Use HTTPS or a trusted private network for non-loopback HTTP.

With this configuration:

- **Provider:** one `llama.cpp` provider backed by the example router.
- **Catalog:** chat models advertised by the router are selectable, including unloaded models while autoload is enabled. The last good catalog remains available with a stale-catalog warning after a refresh failure.
- **Refresh:** at the start, on router events and on demand; failed refreshes retry after 30 seconds, and requests time out after 15 seconds. Settings explains when event-driven refreshes are unavailable.
- **Compatibility:** advertised image input is supported; decision/classifier models, image generation, authenticated routers, and load/unload/download controls are not.
- **Changes and restarts:** saving a URL clears the old catalog and fetches the new router immediately. The saved URL survives provider reloads; a Pi Roam restart starts with an empty in-memory catalog until the first successful fetch.

## Usage

1. Start the llama.cpp router and make sure its model presets are available.
2. If needed, set **URL** in **Things → Model providers → llama.cpp → Settings**.
3. Open Pi Roam's model picker and choose a model under **llama.cpp**.
4. Use **Refresh models** in Settings whenever you want to fetch the catalog immediately.

The router loads an unloaded model on demand when autoload is enabled. This plugin does not itself load or unload models.

## Privacy and safety

People with Edit access can change the endpoint in Settings, except on a config-kept provider, which is read-only. Agent API writes require Admin in the calling session and are refused for a config-kept provider. Prompts, tool definitions and attachments are sent to that router when a chosen model answers. Use loopback or a trusted private network: plain HTTP is not encrypted. The URL field rejects embedded credentials.

The catalog contains model IDs and metadata only. The plugin does not intentionally write prompts, responses or router credentials to Pi Roam's stores or logs.

## Limitations

- Chat models only. Decision/classifier models and image-generation models are not exposed yet.
- Image **input** is supported when the router advertises it; this is not image generation.
- No load, unload or download controls yet; use the router's own interface for those operations.
- The router must allow the placeholder key `local`; authenticated routers need a later credential integration.
- Thinking metadata for a never-loaded model is unavailable until that model has run and a later catalog refresh retains it.
- The URL is stored in Pi Roam, but the catalog is in memory. A restart begins with an empty catalog until the first successful fetch.

## Developing

Requires Node.js `26.15.1` or later, GNU Make, Bash, Git, GNU coreutils/findutils, POSIX awk and Docker. CI uses Docker `29.10.2`. Container checks follow the [container check contract](./docs/container-checks.md).

```bash
make check  # Static checks, all tests, markdownlint, ShellCheck and package dry run
make lint   # Static checks, markdownlint and ShellCheck
make test   # Unit and browser tests
make build  # Package dry run
```

To install from a local checkout:

```bash
npm install --ignore-scripts
pi-roam plugin install .
```

### Releasing

Set the new version in `package.json`, `package-lock.json` and `plugin.json`, commit it to `main` and wait for its checks. Then push a tag named after the version, which publishes to npm through [trusted publishing](https://docs.npmjs.com/trusted-publishers):

```bash
git tag -a v1.2.3 -m v1.2.3
git push origin v1.2.3
```

## License

[MIT](./LICENSE)
