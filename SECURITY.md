# Security Policy

## Supported versions

| Version | Supported |
|---|---|
| 0.1.x | Yes (reference / POC) |

## Reporting a vulnerability

Please **do not** open a public issue for a security problem.

Use GitHub's private "Report a vulnerability" security advisory on the
repository, or contact the maintainers through the security contact listed in
the repository profile. Include:

- affected version / commit
- reproduction steps
- impact (confidentiality, integrity, availability)
- whether credentials or user data are involved

We will acknowledge receipt and coordinate a fix and disclosure.

## v2 travel Vault

The single-user travel workflow uses a fresh device-only key in the macOS Keychain and a separate ciphertext service. The device enforces grants on each operation. The relay receives padded authenticated ciphertext, opaque IDs, and transport metadata. The local control page, device OS, browser, and built-in workers are trusted. Running the relay on the same Mac shares the OS trust boundary. Revocation governs subsequent disclosure. Previously delivered plaintext and historical ciphertext have separate lifecycles. See the [operating guide and verification evidence](docs/TRAVEL-VAULT.md).

### Paired cloud travel agent

A distinct bearer credential authenticates one remote workload to a dedicated loopback listener over SSH. Consent binds the credential fingerprint to on-device selection for the travel category. The remote role receives an opaque receipt. Candidates originate on that host; the preference, note, and selected option stay on the Mac. The local control API is separate. Operators can observe timing and traffic. Device availability is required and concurrent tasks keep the latest pending proposal. See the [cloud-agent protocol](docs/CLOUD-AGENT.md).

## v1 threat model and known limitations

This project is a **reference implementation**, not a production-hardened
service. Read this before deploying it with real user data.

### What it does protect

- Memory content is encrypted at rest with AES-256-GCM.
- Each user has a distinct UMK; each space has a distinct SpaceKey; each
  memory has a distinct ItemKey.
- AAD binds `user + space + memory + version`, so ciphertext cannot be moved
  between users/spaces/items.
- A token is bound to one Agent and one session; logout revokes the session.
- Key Service releases SpaceKey only after token, session, and space checks.

### What it does not protect

- **It is not strict end-to-end encryption.** The server holds the master key
  (or can use KMS) and the server-side read endpoint can decrypt. If the server
  or its master key is compromised, memory can be decrypted.
- `data/master.key` is stored on the host in the default setup. Use KMS/HSM or
  a TEE for production.
- Dev auth uses a fixed OTP. Real phone auth requires the 号码认证 adapter and
  carrier/business onboarding.
- Sessions are in process memory; a restart logs everyone out and a multi-
  instance deployment needs Redis/DB-backed sessions.
- No built-in TLS, WAF, rate limiting, audit log, key rotation, backup, or
  multi-AZ replication.
- Tokens are bearer tokens; there is no DPoP/mTLS sender constraint.
- Once a SpaceKey or plaintext is returned to an Agent, it cannot be remotely
  erased. Use short TTLs, no caching, and per-request key grants for sensitive
  spaces.

### Deployment checklist

- [ ] Rotate and remove any leaked AK/SK.
- [ ] Narrow the SSH security group to known IPs.
- [ ] Put TLS in front of the API; do not expose 8787 publicly.
- [ ] Move `master.key` to KMS/HSM.
- [ ] Add audit logging and rate limiting.
- [ ] Back up keys and ciphertext together; test restore.
- [ ] Define retention and deletion (crypto-shredding) policies.
- [ ] Complete privacy/consent and compliance review for phone numbers.