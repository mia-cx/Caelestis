<script lang="ts">
  import LegalDocument from '#lib/legal/LegalDocument.svelte'

  let { data } = $props()
</script>

<LegalDocument policy={data.policy} shown={data.shown} />
