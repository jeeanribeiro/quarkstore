# Security policy

## Supported versions

Report issues in any package. Security fixes target the latest release of each package. Reproduce on it when safe. Earlier alpha and RC builds remain available as historical evidence.

## Report a vulnerability privately

Use [Report a vulnerability](https://github.com/jeeanribeiro/quarkstore/security/advisories/new). Please write the report in English. Keep details private while a fix is being prepared.

Include the package version and entry point, browser and OS versions, the storage mode, the expected outcome and the observed impact. A minimal reproduction with invented data is ideal. Remove credentials, database dumps, user records and identifiable screenshots. If a report involves data loss, preserve a separate backup before reproducing it.

Maintainers can use the private advisory to reproduce the issue, assess affected versions, coordinate a fix and document any migration or recovery steps. Please report ordinary usability issues in the [public tracker](https://github.com/jeeanribeiro/quarkstore/issues).

## Storage boundaries

QuarkStore follows the browser's IndexedDB origin and storage rules. Scripts that run on the same origin can generally access the same databases. Store names, TTL and cache eviction provide organization and retention controls. They do not encrypt records or enforce authorization.

- Keep sensitive production data out of demos, benchmarks and bug reports.
- Use a backup and a copy of the database for migration tests. The compatibility module can write to existing localForage stores.
- Handle rejected writes, quota errors and interrupted sessions. A successful transaction cannot prevent later eviction or user-initiated deletion.
- Run device tests only on trusted networks with synthetic data. Keep session URLs, authentication headers, server credentials and raw user data out of public reports.
- Both Sync servers need the authentication of your application before they handle user data. Without [rules](packages/sync/README.md#who-can-read-and-write), everyone in a workspace can read and write every row. The SQLite server runs as a single instance. Demo credentials are for local tests.
