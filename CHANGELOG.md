# Changelog

## [0.1.0]

### Added

- Seeded llama.cpp model provider with live router catalog discovery.
- OpenAI-compatible chat requests through pi-ai.
- Context-window, image-input, source and ranking metadata.
- Thinking detection from loaded and sleeping models' chat templates.
- Five-minute refreshes, manual Settings refresh and 30-second failure retries.
- Last-good-catalog retention and initial failure reporting.
- Provider Settings with an editable, validated router URL, models and refresh status.
- Immediate catalog and request-auth updates when the URL changes; blank restores the environment/default.
- Fake-router unit and provider tests, URL editor page tests and containerized CI checks.
- Delayed retries after request timeouts, isolated from newer router requests.
- Effective URL validation before storage writes, with a timeout regression test.
- MIT licensing, publication metadata and documentation.
- Raise the minimum Pi Roam version to 1.11.0.
