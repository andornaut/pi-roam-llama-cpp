# llama.cpp

[![Test](https://github.com/andornaut/pi-roam-llama-cpp/actions/workflows/test.yml/badge.svg?branch=main&event=push)](https://github.com/andornaut/pi-roam-llama-cpp/actions/workflows/test.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/license/MIT)

Live [llama.cpp router](https://llama.app/) models for Pi Roam. The plugin reads the router's catalog directly, offers its chat models in Pi Roam's model picker, and sends requests through pi-ai's OpenAI chat-completions implementation. It does not read or write `models.json`.

## Features

- Live model discovery with a shared, editable refresh interval (one hour by default) and a manual **Refresh models** action
- Loaded and sleeping models always selectable; unloaded models selectable when router autoload is enabled
- Context-window, image-input, source-label and ranking metadata from the router
- Thinking levels from loaded and sleeping models' chat templates, retained for unloaded models while the plugin keeps its last catalog
- Decision-only models excluded from chat
- Catalog refreshed when Pi Roam starts, when the router reports a change, and at an interval as a fallback
- The last good catalog retained when a later refresh fails; failed refreshes retry after 30 seconds
- An editable **URL** in provider Settings; saving immediately fetches the new router without a restart
- Provider Settings with models, refresh status and errors
- No catalog file, symlink, credential file or background system service

## Requirements

- Pi Roam `^1.11.0`
- A llama.cpp server running in **router mode**, with `/models` and `/props`
- A router that does not require authentication; this version uses the placeholder key `local`
- Node.js `26.15.1` or later for development

## Installation

From a local checkout, with Pi Roam running:

```bash
npm install --ignore-scripts
pi-roam plugin install .
```

Once published, install from the repository instead:

```bash
pi-roam plugin install git:github.com/andornaut/pi-roam-llama-cpp
```

Installation asks for confirmation; noninteractive use requires `--yes`. Apply edits with **Plugins → Apply** or `pi-roam apply`. After changing `package.json` or its lockfile, run `npm install --ignore-scripts` and restart Pi Roam. A foreground server started with `pi-roam server` must be restarted by its operator.

## Configuration

Open the **llama.cpp** provider's Settings, edit **URL**, and choose **Save URL**. HTTP and HTTPS addresses are accepted, with or without a trailing `/v1`. Embedded credentials are rejected. Saving stores the address in Pi Roam, clears the old router's catalog, and fetches the new router immediately—no environment edit or restart is needed.

Provider Settings also has **Refresh interval (seconds)**. It is shared with everyone and all agent workers, not a personal preference. Enter a whole number from 1 to 86400, or leave it blank and save to restore 3600 seconds (1 hour). The interval is the fallback beside the [refresh events](#refresh-events). The new interval applies to normal refreshes after a successful fetch; the initial fetch remains immediate, failures still retry after 30 seconds, and requests still time out after 15 seconds. Global **Preferences → llama.cpp** links to these same shared provider Settings.

### Refresh events

Besides the interval, the catalog is fetched:

- when Pi Roam starts, or the plugin is installed or reloaded, also with no page open;
- when a new **URL** is saved, or someone chooses **Refresh models**;
- when the router's event stream (`GET /models/sse`) reports that its model list was reloaded, a model was removed, a download finished, or a model was loaded or unloaded;
- when that stream opens again after it ended, because the router may have restarted. The plugin reconnects after 5 seconds.

A router without the event stream is refreshed by the other events and the interval alone.

### Fallback address

Leave the URL field blank and save to restore the fallback address. The fallback comes from `PI_ROAM_LLAMA_CPP_URL` in the Pi Roam server's environment, or `http://127.0.0.1:9931` when that variable is unset. The variable is optional and is useful only for preconfiguring the default; it is not needed for normal use. A loopback fallback refers to the Pi Roam server machine, not the browser machine.

### Example: our current configuration

The saved **URL** takes precedence. A blank saved value uses `PI_ROAM_LLAMA_CPP_URL`, then the built-in loopback default when the variable is unset. The current saved URL and environment fallback use the same router, represented here by `http://llamacpp.example.com:8080`; the loopback default is represented by `http://loopback.example.com:9931`. These are documentation placeholders, not live endpoints. Router autoload is enabled. Authenticated routers, decision/classifier models, image generation, and plugin-managed load, unload and download controls are not enabled.

The complete native fallback configuration is this systemd drop-in; the provider's saved **URL** contains the same placeholder router address:

```ini
; /path/to/pi/.config/systemd/user/pi-roam.service.d/llama-cpp-endpoint.conf
[Service]
Environment=PI_ROAM_LLAMA_CPP_URL=http://llamacpp.example.com:8080
```

Settings storage allows router changes without editing the service or restarting Pi Roam. The environment variable only preconfigures the fallback. Embedded credentials are rejected, and authenticated-router support is not enabled. Use HTTPS or a trusted private network for non-loopback HTTP.

With this configuration:

- **Provider:** one `llama.cpp` provider backed by the example router.
- **Catalog:** chat models advertised by the router are selectable, including unloaded models while autoload is enabled. The last good catalog remains available after a refresh failure.
- **Refresh:** at the start, on router events, at the shared interval (one hour by default) and on demand; failed refreshes retry after 30 seconds, and requests time out after 15 seconds.
- **Compatibility:** advertised image input is supported; decision/classifier models, image generation, authenticated routers, and load/unload/download controls are not.
- **Changes and restarts:** saving a URL clears the old catalog and fetches the new router immediately. The saved URL and refresh interval survive provider reloads; a Pi Roam restart starts with an empty in-memory catalog until the first successful fetch.

## Usage

1. Start the llama.cpp router and make sure its model presets are available.
2. If needed, set **URL** and **Refresh interval (seconds)** in the provider's Settings and save your changes. Global **Preferences → llama.cpp** opens the same Settings.
3. Open Pi Roam's model picker and choose a model under **llama.cpp**.
4. Use **Refresh models** in Settings whenever you want to fetch the catalog immediately.

The router loads an unloaded model on demand when autoload is enabled. This plugin does not itself load or unload models.

## Privacy and safety

People with Edit access can change the endpoint and shared refresh interval in Settings. Prompts, tool definitions and attachments are sent to that router when a chosen model answers. Use loopback or a trusted private network: plain HTTP is not encrypted. The URL field rejects embedded credentials.

The catalog contains model IDs and metadata only. The plugin does not intentionally write prompts, responses or router credentials to Pi Roam's stores or logs.

## Limitations

- Chat models only. Decision/classifier models and image-generation models are not exposed yet.
- Image **input** is supported when the router advertises it; this is not image generation.
- No load, unload or download controls yet; use the router's own interface for those operations.
- The router must allow the placeholder key `local`; authenticated routers need a later credential integration.
- Thinking metadata for a never-loaded model is unavailable until that model has run and a later catalog refresh retains it.
- The URL and refresh interval are stored in Pi Roam, but the catalog is in memory. A restart begins with an empty catalog until the first successful fetch.

## Developing

Requires Node.js 26.15.1 or later, Make, Bash, Git, GNU coreutils/findutils and Docker.

```bash
make check
make lint
make test
make build
```

For host-side checks:

```bash
npm install --ignore-scripts
npx husky
npm run format
npm run check
npm test
npm run test:page
```

## License

[MIT](./LICENSE)
