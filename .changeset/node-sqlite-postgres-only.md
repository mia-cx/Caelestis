---
"@caelestis/backend": major
---

Self-hosted servers run on Node with SQLite or PostgreSQL; the Bun image and MariaDB support are gone.
  - Bun wasn't faster for most of the server's CPU time, and fewer database paradigms keep the code maintainable.
  - Every backend image runs Node. The `-node` and `-bun` image tags are no longer published.
  - The Helm chart runs on PostgreSQL, such as CNPG, with S3 storage. Docker Compose still offers SQLite.
  - To move a MariaDB server, export it before upgrading with `node apps/backend/dist/archive/cli.js export <source-api> server.ndjson`, then import that file into a new PostgreSQL or SQLite server with `node apps/backend/dist/archive/cli.js import <destination-api> server.ndjson`. See [server archives](https://github.com/mia-cx/Caelestis/blob/main/docs/server-archives.md).
