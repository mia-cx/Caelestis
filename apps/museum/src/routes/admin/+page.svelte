<!-- The museum's map, with the watches in place of Share or download. -->
<script lang="ts">
  import WatchPanel from '../../lib/admin/WatchPanel.svelte'
  import MapPage from '../+page.svelte'
</script>

<MapPage>
  {#snippet tool(map)}<WatchPanel {...map} />{/snippet}
</MapPage>
