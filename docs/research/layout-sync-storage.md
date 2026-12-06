# Browser sync storage limits for layouts

Answers [#1197](https://github.com/mia-cx/Caelestis/issues/1197), part of the [edit layout map](https://github.com/mia-cx/Caelestis/issues/1195): what `storage.sync` allows per browser, and how big one layout is likely to be. Read on 2026-12-06. The vendor sources were read at their current `main`: Chromium `7a1d0bda`, WebKit `97e0e988`.

## Answer

- **Chrome and Edge** give 102,400 bytes in total, 8,192 per item, 512 items, 120 writes a minute and 1,800 an hour.
- **Firefox** has the same three size limits. It writes to the browser's Sync service about every 10 minutes and doesn't sync on Android.
- **Safari has the API but no sync.** `storage.sync` is a second local database with the same quotas.
- A **layout costs about 0.6 KB to 5 KB**, depending on how it is encoded. One key per layout fits 20 to 165 layouts in the total quota, so "unlimited layouts" has to include a local-only overflow or a cap.
- Layouts must **sync as separate items**, because one item holds at most 8,192 bytes and the quota is shared by every layout.

## Limits per browser

| | Chrome, Edge | Firefox | Safari |
| --- | --- | --- | --- |
| Total | 102,400 B | 102,400 B | 102,400 B (local) |
| Per item | 8,192 B | 8,192 B | 8,192 B (local) |
| Items | 512 | 512 | 512 (local) |
| Writes | 120 a minute, 1,800 an hour | Constants declared, enforcement not checked | Constants declared, no enforcement found |
| Counted as | JSON of the value plus the key's length | Same | Same, for the per-item check |
| Over the limit | The write fails: a rejected promise, or `runtime.lastError` | `set()` rejects | `set()` throws for an oversized item |
| Crosses devices | Yes, with Chrome Sync | Yes, with Firefox Sync, every 10 min | No |
| Setup | `storage` permission | `storage` permission and `gecko.id` | `storage` permission |

Sources:

- Chrome limits, counting and failures: [`chrome.storage` reference](https://developer.chrome.com/docs/extensions/reference/api/storage) and its schema, [`storage.json`](https://github.com/chromium/chromium/blob/main/extensions/common/api/storage.json). The quota code is [`quota_enforcer.cc`](https://github.com/chromium/chromium/blob/main/components/value_store/quota_enforcer.cc): per item `key` + `WriteJson(value)`, then total bytes, then item count.
- Edge: [Supported APIs for Microsoft Edge extensions](https://learn.microsoft.com/en-us/microsoft-edge/extensions/developer-guide/api-support) lists `storage` as supported and links to Chrome's reference, noting no differences.
- Firefox: [MDN `storage.sync`](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/storage/sync) (the quota table, the add-on ID requirement, the 10-minute interval, no Android sync) and the engine's [`storage.json`](https://github.com/mozilla-firefox/firefox/blob/main/toolkit/components/extensions/schemas/storage.json) and [`api.rs`](https://github.com/mozilla/application-services/blob/main/components/webext-storage/src/api.rs) (`SYNC_QUOTA_BYTES`, `SYNC_QUOTA_BYTES_PER_ITEM`, `SYNC_MAX_ITEMS`, and `get_quota_size_of` = key length + JSON length).
- Safari: the [MDN browser-compat data for `storage.sync`](https://github.com/mdn/browser-compat-data/blob/main/webextensions/api/storage.json) says "Safari does not sync items saved in the `sync` storage area, i.e. it behaves the same as the `local` storage area." WebKit's source agrees: [`WebExtensionConstants.h`](https://github.com/WebKit/WebKit/blob/main/Source/WebKit/Shared/Extensions/WebExtensionConstants.h) declares the same numbers, [`WebExtensionAPIStorageArea.cpp`](https://github.com/WebKit/WebKit/blob/main/Source/WebKit/WebProcess/Extensions/API/WebExtensionAPIStorageArea.cpp) rejects a per-item overflow with "it exceeded maximum size for a single item", and the sync area is a local SQLite file, `SyncStorage.db` ([`WebExtensionStorageSQLiteStore.cpp`](https://github.com/WebKit/WebKit/blob/main/Source/WebKit/UIProcess/Extensions/WebExtensionStorageSQLiteStore.cpp)). I found no iCloud or CloudKit code in the storage files I read; that is not a search of all of WebKit. Apple's own docs don't state this either way (the page I fetched had no storage text), so Safari's behaviour rests on MDN and WebKit's source.

Details later work depends on:

- **Chrome and Edge's 100 KB is per extension, shared by every key**, so layouts compete with anything else Caelestis ever syncs.
- **Safari enforces the per-item limit with the same counting** (`anyItemsExceedQuota` in [`WebExtensionUtilities.cpp`](https://github.com/WebKit/WebKit/blob/main/Source/WebKit/Shared/Extensions/WebExtensionUtilities.cpp): key length plus the value's JSON). In the files I read, nothing enforces the 100 KB total or the 512 items on a `set`: the only other check is a 995 MiB per-call cap, and `quotaForStorageType` has no caller there. Treat Safari's total and item count as declared, not enforced, and design to Chrome's limits.
- **Write rates.** Chrome's docs say writes over 120 a minute or 1,800 an hour "fail immediately". Firefox and WebKit declare the same constants; I found no enforcement code in the files above, so I record Firefox and Safari write limits as not checked. Layout writes are far below any of them: one `set` per finished edit, and an edit session is a handful of writes.
- **Writes that fail are not retried by the browser.** The page gets a rejected promise, so Caelestis must handle it and keep working from local state.
- **`storage.sync` falls back to local behaviour** when the painter turns Chrome Sync off ("If disabled, it behaves like `storage.local`", the Chrome reference). Firefox syncs only with "Add-ons" ticked in Sync settings (MDN).

## Conflicts

| | What happens |
| --- | --- |
| Chrome, Edge | The docs say nothing. The source ([`syncable_settings_storage.cc`](https://github.com/chromium/chromium/blob/main/chrome/browser/extensions/api/storage/syncable_settings_storage.cc)) works per key, and a key holds a whole value, so a conflict replaces the whole layout. A remote update that arrives while the key already holds a local value is applied as an update: the code's comment hopes "a local change has beaten sync in a race", and applies the remote value anyway. |
| Chrome, first sync on a new device | If the account already has synced data for the extension, the server's state overwrites the device's: local keys missing from sync are deleted (`OverwriteLocalSettingsWithSync`). Layouts made on a fresh device before signing in are lost, unless they are re-written. |
| Firefox | A 3-way merge per key against the last synced copy, and "the incoming value wins on conflict" ([`sync/incoming.rs`](https://github.com/mozilla/application-services/blob/main/components/webext-storage/src/sync/incoming.rs)). MDN: "for each key, a change on the server takes precedence over a change in the browser's sync storage". |
| Safari | No other device, so no conflict. |

Both engines tell the page through `storage.onChanged` (area `sync`) when a remote value lands. Neither merges inside a value, so two devices that both edit one layout lose one device's edit. Per-layout keys keep that to the layout both edited.

Not checked: how long a change takes to reach another Chrome (the docs give none) and whether Edge's own sync service syncs extension data when the painter hasn't enabled the Extensions switch.

## What Caelestis stores today

- The extension keeps strings in `chrome.storage.local` ([`extension/storage.ts`](../../apps/userscript/src/extension/storage.ts)), and declares only the `storage` permission ([`build.mjs`](../../apps/userscript/build.mjs)). That permission covers the sync area as well. It already sets `gecko.id` (`caelestis@mia.cx`), which Firefox needs for `storage.sync`.
- **Page-world code can't reach `chrome.storage`.** The bridge ([`storage-bridge/protocol.ts`](../../apps/userscript/src/storage-bridge/protocol.ts)) carries `string` values only, and `onStoredStringsChange` ignores every area but `local`. Syncing needs the bridge to know a second area and its own key set.
- **The userscript build has no browser sync.** Its values live in `GM_*` storage, where Tampermonkey and similar managers store them. The map's decision, that the extension syncs through browser storage while both builds export and import, matches that.
- All state is one record, `caelestis.state.v2`, with `studioLayout` as a field. That is a single key, so it can't be synced as it stands: one key per layout is the unit that fits the quota.
- A sideloaded or dev build of the extension has a different extension ID from the store build, and Chrome syncs by ID. Whether Chrome syncs a sideloaded extension's settings at all: not checked.

## How big is one layout

The layout model doesn't exist yet, so these are measurements of plausible shapes, not of a real one. The script that made them, `size.mjs`, is in `~/.cache/ls-research` on the machine that ran it and is not in the repo.

Items are every control and widget Caelestis draws today (the rail's 5 world buttons and 3 alliance buttons, the charge forecast, and the two candidate widgets, 11 in all), plus 26 controls of Wplace's own across the map, profile and alliance editor stages, which is a rough count from [DOM landmarks](../../apps/docs/wplace/modding/DOM-landmarks.md) and [Reading the paint UI](../../apps/docs/wplace/modding/Reading-the-paint-UI.md) and not a verified inventory. That makes 37 items. Each size is the JSON bytes plus the key `layout.a1b2c3d4` (15 B).

| Encoding | Items | One layout | Layouts in 100 KB (index key reserved) |
| --- | --- | --- | --- |
| Verbose objects: id, stage, dock, row, order, size, locked, hidden for every item | 37 | 4,809 B | 21 |
| The same with 7 floating items (corner, dx, dy) | 37 | 5,054 B | 20 |
| Verbose objects, twice the items | 74 | 9,662 B | over the 8,192 B per-item limit |
| Sparse: only items that differ from the default layout, 12 moved | 12 | 1,458 B | 70 |
| Compact tuples: numeric id, dock, row, order, size and a flags bit-set per item | 37 | 616 B | 165 |

- **A verbose layout fits an item with room for one layout in two.** At 74 items it would not fit, so a verbose single item has a ceiling near 55 controls.
- **The bridge adds escaping.** It sends JSON as a string, so the value is JSON-in-a-string and every inner quote costs a backslash. Measured: the verbose layout grows from 4,794 B to 5,690 B (+19%), the sparse one from 1,443 B to 1,691 B, the compact one by 8 B.
- **Names cost bytes.** The layout name is stored in the value; a Japanese name costs 3 B a character and the emoji 🎨 costs 4 B plus quotes. At a 40-character cap, a name is at most about 120 B.
- For scale, today's default `studioLayout` is about 400 B.
- The item cap, 512, is never the limit: even at 1 key per layout and an index key, bytes run out first.

## What this means for the layout model

- **A layout is its own item**, `layout.<id>`, plus one small index (ordering, names, the active layout id). A single "all layouts" item would hit 8,192 B at two verbose layouts.
- **Encode sparsely or compactly.** Sparse diffs against the default layout keep a typical edit near 1.5 KB and also survive Wplace adding a control, because unmentioned items follow the default. Compact tuples depend on a stable id table, which Wplace's controls (found by translated labels, see [DOM landmarks](../../apps/docs/wplace/modding/DOM-landmarks.md)) can't promise.
- **"Unlimited layouts" can't be unlimited in browser sync.** Between 20 and 165 layouts fit, by encoding. The choice is: a cap that sync enforces, or layouts that overflow to local storage and stay off the other devices, with the painter told which ones sync.
- **Write on exit from edit layout**, not on every drag. That stays under the 120 a minute limit by a wide margin, and every failed write must leave the layout working from local storage.
- **Safari keeps layouts on the device.** Export and import is the only way across devices there, so it is the reason both builds keep it.
- **Active layout.** If the active layout id is synced, switching layout on one device switches it on the others, which a painter may not want. A per-device key for the active id, and a synced one for the layouts, avoids that. That is a product decision for #1202, not a limit.

## Not checked

- Chrome Sync's behaviour for a sideloaded extension ID, the propagation delay, and Edge's sync switches.
- Enforcement of the write-rate limits in Firefox and Safari.
- Whether Safari enforces its total quota and item count somewhere outside the files I read, and iOS behaviour of `storage.sync` (the same engine, not tested).
- That the `storage` permission alone grants the sync area in each browser (it is what the Chrome and MDN pages name for the API; I did not re-read that line for this note).
- Real devices: nothing was run in a browser; every number comes from documentation, schemas and source.
