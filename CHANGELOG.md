# Changelog

All notable changes to this project are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project follows [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Fixed

- Android 1.2.1 and the example Agent now use a Cloudflare custom domain. The nubia P0110 can sign in and grant access over Wi-Fi with no USB relay. The Android guide includes a physical-disconnect acceptance test.

### Added

- Username and password sign-in for the Android and web owner apps, with a preconfigured Android service and Keystore-protected session restoration.

- Agent-initiated Android authorization with a client AAR, per-operation consent, expiring requests, cloud-agent links and Pixel-to-Cloudflare acceptance.

- Cloudflare Workers deployment with Durable Object authorization and encrypted records, client-side travel envelopes and live cross-Agent acceptance.

- Native Android owner app for paired MemoryKit services, with per-type read/write controls, access history, and an on-device USB acceptance test.

- Installable MemoryKit permissions app at `/memorykit/`, a local paired service and Docker target, and separate credentials for the owner and each Agent. The app can change a single read or write permission while preserving its expiry. Activity history is scoped to the current owner.

- Paired cloud travel agent with an independently revocable on-device selection grant, a receipt-only task API, and an acceptance runbook for two Mobile Cloud ECS hosts.

- Single-user travel Vault with macOS Keychain encryption, separate write/read grants for two local agents, automatic recall in new sessions, and immediate revocation.
- Mobile Cloud ECS ciphertext relay deployment guide, systemd unit, illustrated user guide, and redacted acceptance evidence.
- OpenCode skill `.opencode/skills/mobile-cloud-e2e-memory/` covering the v1 minimal path, with architecture, pitfalls, deployment, acceptance, case study, and gap-analysis references.
- `docs/MINIMAL-PATH-PROOF.md` with screenshots and captured runtime evidence.
- MemoryKit owner authorization console (`GET /v1/mk/console`), Agent catalog (`GET /v1/mk/agents`), unknown-Agent validation (`MK_UNKNOWN_AGENT`), one-click Agent revocation (`DELETE /v1/mk/agents/:agentId/grants`), and filtered audit (`/v1/mk/audit`).
- MemoryKit acceptance expanded to 21 local checks + 17 remote checks; full report in `docs/MEMORYKIT-REPORT.md` and experiment log in `docs/MEMORYKIT-EXPERIMENT.md`.

## [0.1.0] - 2026-12-03

### Added

- Phone-number login (dev OTP) and a 移动云 号码认证 adapter boundary.
- Agent registry with private and shared memory spaces.
- Per-user, per-space, per-item key hierarchy:
  `MK -> UMK -> SpaceKey -> ItemKey` with HKDF.
- AES-256-GCM envelope encryption with AAD binding user/space/memory/version.
- Key Service that releases SpaceKey only after token, session, and space
  permission checks.
- Agent-side decryption path via `SpaceKey` + local `ItemKey` derivation.
- Storage adapters: local disk, S3-compatible EOS (SigV4), MySQL.
- 49 acceptance checks across four suites:
  - local E2E (12)
  - remote HTTP (18)
  - Agent-side decrypt (13)
  - 号码认证 adapter with mock upstream (6)
- systemd deployment, SSH tunnel access, and at-rest/persistence checks.
- Documentation: architecture, experiment log, acceptance, deployment,
  pitfalls, gap analysis.
- MIT license, contribution guide, security policy, code of conduct,
  Dockerfile, compose file, and GitHub issue/PR templates.

### Security notes

- This is a reference/POC implementation, not strict E2EE: the server can
  decrypt during an authorized session.
- Default master key is stored on disk; use KMS/HSM or a TEE in production.
- Dev OTP is fixed; real phone auth requires carrier/business onboarding.