<script lang="ts">
  import Seo from '#lib/Seo.svelte'
  import { DOCS_PATH, GITHUB_URL, INSTALL_GUIDE, SAFETY_PATH } from '#lib/site.js'
  import StoreBadges from '#lib/StoreBadges.svelte'

  /*
   * Every claim here comes from the source: the Dangerous settings from
   * packages/shared/src/simulated-input.ts and packages/ui/src/settings/GlobalSettings.svelte, the
   * data from src/legal/privacy/, the permissions from apps/userscript/build.mjs. Change this page
   * when they change.
   */

  const WPLACE_GUIDE = 'https://build.wikiplace.live/'
  const SETTINGS_GUIDE = `${DOCS_PATH}use-caelestis/settings-and-shortcuts/#dangerous-settings`
  const LICENSE_URL = `${GITHUB_URL}/blob/main/LICENSE`
  const RELEASES_URL = `${GITHUB_URL}/releases`
</script>

<Seo
  title="Is Caelestis safe to use?"
  description="What the Caelestis Wplace extension does on your account, which switches trip Wplace's anti-cheat flags, where your data goes, and what its browser permissions are for."
  path={SAFETY_PATH}
/>

<article class="mx-auto flex max-w-[48rem] flex-col gap-6 px-4 py-12 sm:px-8">
  <h1 class="text-xl">Is Caelestis safe to use?</h1>
  <p>
    Caelestis draws your templates over Wplace and reads the map. It never paints on its own. With
    its default settings it trips none of the flags Wplace's anti-cheat records. The features that
    would are off until you switch them on. Your data goes to a Caelestis server only if you connect
    one. The extension asks only for storage and for access to wplace.live, and its code is public.
  </p>

  <div class="document-prose">
    <h2>Your Wplace account</h2>
    <p>
      Wplace decides who it bans, and nobody outside Wplace can promise it won't ban you. Its rules
      ban painting with automation tools, multiple accounts, and other "technical means to interact
      with pixels in an unauthorised manner", as the <a href={WPLACE_GUIDE}>Wplace modding guide</a>
      quotes them.
    </p>
    <p>
      Caelestis sends a paint only when you press Paint, or a key you bound to it. In territory event
      capture lobbies it counts down to your slot, and you press Paint yourself.
    </p>
    <p>
      Pawtect, Wplace's anti-cheat, sets a flag when a script holds a paint key, moves the pointer
      while you paint, clicks a palette colour, or clicks Paint. It sends the flag with every paint
      until you reload Wplace. What Wplace does with the flags happens on its servers, out of view.
      <a href="{WPLACE_GUIDE}anti-cheat/">Read what Pawtect collects.</a>
    </p>
    <p>These run by default and set no flag:</p>
    <ul>
      <li>
        Holding Shift while you paint filters your own key presses and mouse moves, so the brush
        paints only pixels your template still needs in that colour. It adds no input of its own.
      </li>
      <li>
        In the territory event's Paint panel, Caelestis adds an Erase button. When you tap it, it
        presses Wplace's eraser key, which Pawtect doesn't check.
      </li>
      <li>
        Under <strong>Wplace performance</strong>, six fixes cut waste in Wplace's own client, such
        as redrawing the map when nothing moves and downloading tiles that haven't changed. They
        leave Pawtect, Wplace's bot
        check, and its Turnstile captcha running as they would without Caelestis. You can turn each
        one off.
      </li>
    </ul>

    <h2>What you can switch on</h2>
    <p>
      <a href={SETTINGS_GUIDE}>Dangerous settings</a> holds every feature that sends Wplace simulated
      input on the world map. All five start off, and each names the flags it sets.
    </p>
    <ul>
      <li>
        <strong class="block">Keep picking while dragging</strong> Holding the middle button picks each template
        colour it passes, so Space paints the template as you drag. Sets
        <code>UntrustedPalette</code> and <code>UntrustedPointer</code>.
      </li>
      <li>
        <strong class="block">Update cursor after flying</strong> After a flight, jump or pan ends under a still mouse,
        Wplace's hover square moves to where the mouse points. Sets <code>UntrustedPointer</code>.
      </li>
      <li>
        <strong class="block">Paint past skipped pixels</strong> Shift+Space keeps painting past pixels it skips
        by pressing Space and moving the pointer for you. Sets <code>UntrustedPaintHold</code> and
        <code>UntrustedPointer</code>.
      </li>
      <li>
        <strong class="block">Cycle unfinished colours</strong> The next- and previous-colour keys click Wplace's
        palette. Sets <code>UntrustedPalette</code>.
      </li>
      <li>
        <strong class="block">Paint key commits drafts</strong> The paint key clicks Wplace's Paint button to send
        your draft. Sets <code>UntrustedPaintSubmit</code>.
      </li>
    </ul>
    <p>
      Wplace's alliance canvases, the HQ, avatar and banner, check no input, so these features work
      there without their switches. Paint past skipped pixels still needs its switch while Wplace's
      world paint drawer is open underneath.
    </p>

    <h2>Your data</h2>
    <p>
      Your templates and settings stay in your browser. Caelestis reads your Wplace user ID, display
      name, owned colours, charges and templates from Wplace. It never reads your Wplace session cookie.
    </p>
    <p>Without a server, Caelestis sends data only to:</p>
    <ul>
      <li>Wplace, as you paint.</li>
      <li>Image addresses you paste into the template studio, without your cookies.</li>
      <li>
        GitHub, from the userscript only, to check for a new release while
        <strong>Userscript updates</strong> is on.
      </li>
    </ul>
    <p>
      A server you connect to receives your access token if you entered one, random IDs for your
      browser and tabs, and your IP address. Once Caelestis opens a live connection for painters, it
      also receives your Wplace user ID and display name. Three switches, all on by default, send it more:
      <strong>Report my activity</strong> sends the pixels you paint,
      <strong>Share tiles</strong> sends the map tiles you load, and
      <strong>Share where I am</strong> shows other painters where you are looking and what you
      drafted. Reports and tiles go only to servers with a template on that map tile.
    </p>
    <p>
      The privacy policy names every service that receives data, and the Caelestis project runs none
      of them. Caelestis has no ads. <a href="/legal/privacy/">Read the privacy policy.</a>
    </p>

    <h2>The software</h2>
    <ul>
      <li>
        The source code is public on <a href={GITHUB_URL}>GitHub</a> under the
        <a href={LICENSE_URL}>MCX License</a>, based on the Mozilla Public License 2.0.
      </li>
      <li>
        Get the extension from the Chrome Web Store or Firefox Add-ons, or the userscript from
        <a href={RELEASES_URL}>GitHub releases</a>.
      </li>
      <li>
        The extension asks for two permissions: storage, for your settings and server tokens, which
        the Wplace page can't read; and access to wplace.live, to draw templates over the map and
        compare them with Wplace's tiles. It runs on no other site.
      </li>
      <li>
        On Firefox, the extension also declares the data it can send: your Wplace ID and name, server
        tokens, your painting activity, and map tiles. All of it goes only to servers you connect.
      </li>
      <li>
        You need no Caelestis account. Servers are optional: templates, the overlay and the studio
        all work without one.
      </li>
    </ul>

    <h2>What can still go wrong</h2>
    <ul>
      <li>Wplace can change its rules and its anti-cheat at any time.</li>
      <li>
        A server's owner sees what your connection sends it and decides how long to keep it. Ask them
        for their privacy policy. A standard Caelestis server records which Wplace accounts connect
        from your browser, with a keyed hash of your IP address rather than the address, so its
        administrators can spot one person using several accounts. It deletes each record 30 days
        after you last connect.
      </li>
      <li>
        The userscript runs inside a userscript manager, which can run code on any site you allow
        it. The manager downloads the userscript and its updates from GitHub releases, and its
        dithering library from jsDelivr. The extension updates through its store.
      </li>
      <li>
        Your local templates live in Wplace's own site storage, which Wplace and any other userscript
        on wplace.live can read.
      </li>
    </ul>

    <h2>Install Caelestis</h2>
  </div>

  <StoreBadges />
  <p class="text-muted">
    Not on Chrome or Firefox? <a href={INSTALL_GUIDE}>Follow the install guide.</a>
  </p>
</article>
