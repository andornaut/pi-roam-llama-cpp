# llama.cpp for Pi Roam

[![Test](https://github.com/andornaut/pi-roam-llama-cpp/actions/workflows/test.yml/badge.svg?branch=main&event=push)](https://github.com/andornaut/pi-roam-llama-cpp/actions/workflows/test.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/license/MIT)

Live [llama.cpp router](https://llama.app/) models for Pi Roam. The plugin reads the router's catalog directly, offers its chat models in Pi Roam's model picker, and sends requests through pi-ai's OpenAI chat-completions implementation. It does not read or write `models.json`.

## Features

- Live model discovery with a five-minute refresh interval and a manual **Refresh models** action
- Loaded and sleeping models always selectable; unloaded models selectable when router autoload is enabled
- Context-window, image-input, source-label and ranking metadata from the router
- Thinking levels from loaded and sleeping models' chat templates, retained for unloaded models while the plugin keeps its last catalog
- Decision-only models excluded from chat
- The last good catalog retained when a later refresh fails; failed refreshes retry after 30 seconds
- An editable **llama.cpp URL** in provider Settings; saving immediately fetches the new router without a restart
- Provider Settings with models, refresh status and errors
- No catalog file, symlink, credential file or background system service

## Requirements

- Pi Roam `^1.10.0`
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

Open the **llama.cpp** provider's Settings, edit **llama.cpp URL**, and choose **Save URL**. HTTP and HTTPS addresses are accepted, with or without a trailing `/v1`. Embedded credentials are rejected. Saving stores the address in Pi Roam, clears the old router's catalog, and fetches the new router immediately—no environment edit or restart is needed.

Leave the field blank and save to restore the fallback address. The fallback comes from `PI_ROAM_LLAMA_CPP_URL` in the Pi Roam server's environment, or `http://127.0.0.1:9931` when that variable is unset. The variable is optional and is useful only for preconfiguring the default; it is not needed for normal use. A loopback fallback refers to the Pi Roam server machine, not the browser machine.

## Usage

1. Start the llama.cpp router and make sure its model presets are available.
2. If needed, set **llama.cpp URL** in the provider's Settings and choose **Save URL**.
3. Open Pi Roam's model picker and choose a model under **llama.cpp**.
4. Use **Refresh models** in Settings whenever you want to fetch the catalog immediately.

The router loads an unloaded model on demand when autoload is enabled. This plugin does not itself load or unload models.

## Privacy and safety

People with Edit access can change the endpoint in Settings. Prompts, tool definitions and attachments are sent to that router when a chosen model answers. Use loopback or a trusted private network: plain HTTP is not encrypted. The URL field rejects embedded credentials.

The catalog contains model IDs and metadata only. The plugin does not intentionally write prompts, responses or router credentials to Pi Roam's stores or logs.

## Limitations

- Chat models only. Decision/classifier models and image-generation models are not exposed yet.
- Image **input** is supported when the router advertises it; this is not image generation.
- No load, unload or download controls yet; use the router's own interface for those operations.
- The router must allow the placeholder key `local`; authenticated routers need a later credential integration.
- Thinking metadata for a never-loaded model is unavailable until that model has run and a later catalog refresh retains it.
- The URL is stored in Pi Roam, but the catalog is in memory. A restart begins with an empty catalog until the first successful fetch.

## Developing

Checks require Make, Bash, Git, GNU coreutils/findutils and Docker. CI uses Docker `29.10.2`. The [container check contract](./docs/container-checks.md) defines command direction, isolation, image choice and ownership.

```bash
make check  # Static checks, all tests, markdownlint, ShellCheck and package dry run
make lint   # Static checks, markdownlint and ShellCheck
make test   # Unit, fake-router, provider and browser tests
make build  # Package dry run
```

For a quick host-side run:

```bash
npm install --ignore-scripts
npm run format
npm run check
npm test
npm run test:page
```

Source | Purpose
--- | ---
`catalog.ts` | Router URL handling, `/models` and `/props`, model selection and pi-ai metadata conversion
`models.ts` | Stored router URL, live catalog state, refresh scheduling, provider auth and Settings methods
`contract.ts` | URL-enabled model-provider kind and provider id
`contract-v1.ts` | Original kind retained for versioned upgrades
`server.ts` | Server facet and model-definition registration
`worker.ts` | OpenAI chat-completions request registration
`models-settings.tsx` | Provider status and Settings controls
`web.tsx` | Page facet and translations
`test/fake-router.ts` | Independent loopback router used by tests
`tests/container/stock` | Canonical container isolation and cleanup

The catalog adapter is adapted from Pi's native llama.cpp provider. Pi Roam's provider registration follows its public model-provider contract and test provider. Router protocol tests use fake HTTP servers and never load a real model. URL tests also verify that a saved address survives a provider reload.

## License

[MIT](./LICENSE)
