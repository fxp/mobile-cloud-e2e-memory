# Changelog

## Unreleased

- 移动云独立 Vault 增加可选的手机号验证码登录、Android Keystore 设备自助登记、逐 Agent 登记票据、按用户隔离的记忆和即时设备撤销。默认构建使用公开服务配置；真实短信配置与验收状态见自助登记手册和报告。

- 首日行程改为由服务端按明确出发时间生成时间表，当前需求优先于历史偏好；模型夹带时刻、非法时长或跨日溢出会被拒绝。

- 游记手帐和周末路书支持本机离线中文口述。新增 BigModel 随记整理、可编辑标题与正文、本机随记列表、系统分享，以及按自由需求生成个性化行程。
- 模型生成后的记忆读取再次校验授权，随记习惯仅从用户原始片段提取。

- 游记手帐从旅途随记提取明确的出行习惯，首次授权后在整理游记时自动写入。周末路书在生成行程时自动使用获准的记忆，缺少权限时说明用途并在授权后继续操作。

- 新增 Android 应用「行囊手记」和「周末路书」，可从 App 打开 MemoryKit 申请出行偏好的独立读写权限。周末路书在新行程中自动召回，并在返回已有行程时重新检查访问权限。
- 移动云 Agent 加入按安装实例认证的加密手机接口，保留既有 Agent API 和记忆信封格式。

- The web owner app, native Android app and example Agent support account sign-in, per-category consent, revocation and activity history.
- The cloud Vault accepts Agent-encrypted envelopes. Deploy with SQLite on Node.js 24 or on Cloudflare Durable Objects.
- The travel Vault uses the macOS Keychain and can delegate itinerary selection to the device.
- Deployment examples use operator-provided origins. The v1 development server and Compose host port default to loopback.
- Added a complete local test command and GitHub Actions workflow.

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
- Documentation for the architecture, deployment and acceptance tests.
- MIT license, contribution guide, security policy, code of conduct,
  Dockerfile, compose file, and GitHub issue/PR templates.

### Security notes

- This is a reference/POC implementation, not strict E2EE: the server can
  decrypt during an authorized session.
- Default master key is stored on disk; use KMS/HSM or a TEE in production.
- Dev OTP is fixed; real phone auth requires carrier/business onboarding.
