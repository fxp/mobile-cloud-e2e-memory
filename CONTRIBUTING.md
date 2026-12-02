# Contributing

Thanks for taking the time to contribute.

## Development setup

```bash
git clone <your-fork-url>
cd mobile-cloud-e2e-memory   # or the repo directory name
cp .env.example .env
npm install
npm test
```

`npm test` runs the local end-to-end suite (12 checks) and does not need any
cloud credentials.

## Useful commands

```bash
npm run check                 # syntax check
npm test                      # local E2E, 12 checks
npm run test:mobilecloud      # phone-auth adapter with a mock upstream, 6 checks
npm run test:remote           # 18 checks, requires a running service
npm run test:agent-decrypt    # 13 checks, requires a running service
```

To run the remote suites locally:

```bash
npm start
# in another terminal
npm run test:remote
npm run test:agent-decrypt
```

## Code style

- Node.js CommonJS, no build step.
- Keep the zero-dependency default path; `mysql2` is only needed for the
  MySQL store.
- Do not add a framework unless it removes a real operational burden.
- Prefer small files in `lib/` and explicit HTTP routes in `server.js`.

## Security rules for contributions

- **Never commit** `.env`, `data/`, real AK/SK, passwords, phone numbers,
  public IPs, instance IDs, or customer data.
- Use `.env.example` for configuration documentation.
- Use fake values in tests (`13800138000`, `123456`, `example.com`).
- If you change the key hierarchy, update `docs/ARCHITECTURE.md`,
  `docs/E2E.md`, and the acceptance tests together.
- If you change the API, update `README.md` and add a test.

## Pull requests

1. Keep the change focused.
2. Add or update tests.
3. Run `npm run check` and `npm test`.
4. Describe the security impact if the change touches auth, crypto, key
   release, storage, or access control.
5. Update `CHANGELOG.md` for user-visible changes.

## Reporting security issues

Please do not open a public issue for a vulnerability. See `SECURITY.md`.