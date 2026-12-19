---
'@caelestis/backend': patch
---

Pixels painted before a template is updated to match them, including ones on its transparent holes, now count as correct for the painter who placed them, and a paint that places nothing on a template no longer counts as a day of activity on it.

- A self-hosted Worker adds the hourly `30 */1 * * *` cron trigger from `wrangler.self-hosted.example.toml`, which finishes credit a large update could not reach at once.
