# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - Unreleased

### Added

- `Compressor` client with `upload`, `fetch`, `jobs.get`, `jobs.wait` and `account.get`.
- `Job` with `download`, `toBuffer`, `savedBytes` and `savedPercent`.
- Webhook signature verification: `Compressor.webhooks.verify` and the `webhooks` export.
- Typed processing options and responses.
- Typed errors derived from `CompressorError`.
- Automatic retries with backoff (honouring `Retry-After` on 409 and 429), idempotency keys and request timeouts.
- ESM and CommonJS builds with type declarations.
