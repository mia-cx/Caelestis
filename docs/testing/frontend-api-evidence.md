# Frontend API boundary evidence

`apps/frontend/src/tests/api-boundary.test.ts` routes the browser client's `fetch` calls into the
built backend app on the production stores over in-memory SQLite (`openMemoryStores`) and `MemoryBlobStore`. It creates a real folder and PNG
template, publishes it, then reads the result through the frontend client.

| Client export | Evidence |
| --- | --- |
| `readServerUrl`, `readToken`, `usesServerReadProxy`, `writeConnection` | `session-contracts.test.ts` covers configured and selected connections. The boundary test sets a selected server and token before its real requests. |
| `openLiveSocket` | Out of this contract suite. It is a browser WebSocket constructor, and `createApp` only upgrades through a runtime adapter. `session-contracts.test.ts` covers the client state that owns it. |
| `ApiError` | A real backend validation refusal from `getCanvas(-1)` returns its 400 error body. |
| `getServer` | An authenticated `PATCH /admin/server` changes the real settings. `getServer` reads the new name. |
| `getManifest` | A real node and multipart PNG template are created and published. `getManifest(3)` reads both. |
| `getStatus`, `getAlarms` | A real canvas upload establishes full progress. A later blank observation creates a real regression alarm, and both reads return populated projections. |
| `probeAdminScope` | `session-contracts.test.ts` tests both real denial and admin admission. |
| `getScopeProgressHistory` | 181 seeded templates with mixed progress windows, an artwork replacement, and an imported archive that hands over to native history. One request returns exactly what the per-template `getArchiveHistory` and `getTemplateProgressHistory` reads sum to through the same shared code. The dashboard's read proxy forwards this POST with its body and refuses every other POST. |
| `getProgressHistory`, `getHistory`, `getPainterTotals`, `getPainterHistory`, `getContributions`, `getLeaderboard`, `getCanvas` | A real canvas upload and accepted paint populate every response family. The test runs the counter coordinator's flush alarm because production performs that step in the background. It also checks an invalid season. |
| `loadImageUrl`, `chunkImageUrl`, `getChunk` | The template's stored chunk is fetched through the real authenticated blob route. The test replaces only `URL.createObjectURL`. |
| `getCanvasTile` | A published template's tile passes through the real route from a stubbed Wplace. Its `ETag` tells the picture the client heard of from another. A tile no template shows is the route's own 404. Against a server without the route, the client reads the real stored tile and doesn't ask for the route again. |
| `getArchiveHistory` | `TemplateBackfill` imports a controlled upstream archive tile into the real memory SQL and blob stores. The production `BackfillClients` binding then serves populated samples through the real route. The upstream archive source is the only fake here. A real missing-template 404 follows the compatibility fallback. |

The frontend client has no mutation exports for nodes, templates, work, tags, or tokens. The test
uses the node, template publication, and server settings routes only to establish readback visible
to this client. Work claims, tag assignment, token administration, and their conflict rules belong
to the backend HTTP contracts.
