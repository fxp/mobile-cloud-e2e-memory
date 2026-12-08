# Security policy

## Reporting a vulnerability

Use the repository's **Security → Report a vulnerability** option when enabled, or the maintainer's published private contact channel. Include the affected commit, expected and observed behaviour, and the impact on users. Use synthetic records for reproduction. Keep live credentials, memory contents and identifying logs out of reports and public issues.

## Trust boundaries

| Mode | Who handles plaintext | What revocation does |
| --- | --- | --- |
| Local paired service and v1 | The Node service holds the master key or receives it from the environment. It can decrypt records. Authorized Agents may also obtain plaintext or, in v1 shared spaces, a space key. | The typed memory API checks the current grant on each access. v1 logout invalidates the server session. A recipient can retain previous data and keys. |
| Standalone Vault and Cloudflare Vault | The writer encrypts before upload. The reader holds the category private key. The Vault stores encrypted envelopes, pairing verifiers, grants, request purposes, audit events and other metadata. | The next service read or write checks the current grant, including for existing sessions. Previously delivered envelopes can still be decrypted by readers who hold the key. |
| macOS travel Vault | The device key lives in the macOS Keychain. The device and local helpers handle plaintext. The relay stores padded ciphertext and sees transport metadata. | The device checks each operation. Cloud Agent C may submit candidates under a separate grant and receives a receipt. The selection stays on the device. |

Trust the OS and administrators of every host that processes plaintext. A cloud-hosted Agent or a TLS proxy in front of its plaintext API can see the input or result. Hosting the Vault and reader on the same machine also places the reader's private key within reach of that machine's administrator. Keep pairing profiles and keys out of version control, logs and image builds. [Cloud deployment](deploy/mobilecloud/README.md) · [Travel protocol](docs/CLOUD-AGENT.md)

## Running the reference implementations

- Use synthetic data with the v1 fixed-code login. The local development listener and Compose port bind to loopback by default. Production authentication, key management, TLS and audit requirements depend on the deployment.
- The optional self-service mode on the standalone mobile-cloud Vault uses a separate tenant SQLite file for each phone-verified user. Its SMS/device identities are distinct from the v1 development fixed-code login. Production has no fixed-code fallback. See [self-service boundaries](docs/SELF-SERVICE-ONBOARDING.md#安全边界).
- Use a separate instance for each owner with the single-user paired and envelope services. Distribute each Agent's own credentials and content key separately.
- Keep backups of encrypted records and the corresponding key material under separate access controls. Restoring a cloud database may restore earlier grants and sessions. Reconcile revocations before reopening that instance.
- Run acceptance scripts that change grants or delete test records against a dedicated test instance. The local test suite manages its own temporary data.
