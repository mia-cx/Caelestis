<!-- The museum's map, with the watches as one more tool. -->
<script lang="ts">
  import WatchPanel from '../../lib/admin/WatchPanel.svelte'
  import MapPage from '../+page.svelte'
</script>

<MapPage>
  {#snippet tool(map)}<WatchPanel {...map} />{/snippet}
</MapPage>
