<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import Icon from '../components/Icon.svelte';
  import { toast } from '../lib/toast';
  import {
    deleteProfile,
    disconnect,
    hotelLoginEnter,
    hotelLoginExit,
    importProfile,
    loadTravelVpn,
    previewImport,
    protect,
    summarizeWgConfig,
    type TravelVpnView,
    type WgParseResult,
  } from '../lib/travelvpn';
  import type { WgProfile } from '../lib/travel/types';

  let view: TravelVpnView | null = null;
  let loading = true;
  let busy = false;

  // Import form
  let importOpen = false;
  let importName = '';
  let importText = '';
  let parsed: WgParseResult | null = null;

  let timer: ReturnType<typeof setInterval> | undefined;
  async function load() {
    view = await loadTravelVpn();
    loading = false;
  }
  onMount(() => {
    void load();
    // The status banner is verification-based (handshake age etc.) — keep it live.
    timer = setInterval(() => void load(), 10_000);
  });
  onDestroy(() => clearInterval(timer));

  $: parsed = importText.trim() ? previewImport(importText) : null;
  $: summary = parsed?.ok && parsed.config ? summarizeWgConfig(parsed.config) : null;

  async function run(label: string, fn: () => Promise<unknown>) {
    busy = true;
    try {
      await fn();
      await load();
      if (label) toast(label);
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Something went wrong');
      await load();
    } finally {
      busy = false;
    }
  }

  function doImport() {
    void run('Profile imported — it stays off until you protect', async () => {
      await importProfile(importName, importText);
      importOpen = false;
      importName = '';
      importText = '';
    });
  }
  function doProtect(p: WgProfile) {
    if (
      !confirm(
        `Protect through "${p.name}"?\n\nThe router blocks all normal internet for every connected device until the VPN tunnel is up and verified. If the tunnel cannot connect, traffic STAYS blocked (that is the point). You can always turn it off here.`,
      )
    )
      return;
    void run('Protect engaged — verifying tunnel…', () => protect(view!, p));
  }
  function doDisconnect() {
    if (
      !confirm(
        'Turn VPN off?\n\nTraffic from your devices goes out through the hotel/home network UNENCRYPTED again.',
      )
    )
      return;
    void run('VPN off — traffic flows without the tunnel', () => disconnect(view!));
  }
  function doHotel() {
    void run('Hotel sign-in window open (10 min)', () => hotelLoginEnter(view!, 600));
  }
  function doHotelExit() {
    void run('Back under protection', () => hotelLoginExit(view!));
  }
  function doDelete(p: WgProfile) {
    if (!confirm(`Delete profile "${p.name}"? Its private key is removed from the router.`)) return;
    void run(`Deleted ${p.name}`, () => deleteProfile(view!, p));
  }

  const fmtRemain = (s?: number) =>
    s === undefined ? '' : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
</script>

<div class="page-head">
  <div>
    <div class="breadcrumb">Travel</div>
    <h1>VPN Protection</h1>
    <p>Route every device through WireGuard with a kill-switch: if the tunnel drops, traffic is blocked instead of leaking onto the hotel network.</p>
  </div>
</div>

{#if loading}
  <p class="hint">Loading…</p>
{:else if view}
  <!-- Status banner: verification-based, never config intent alone -->
  <div class="panel" style="max-width:760px">
    <div class="panel-b" style="display:flex;align-items:center;gap:14px;flex-wrap:wrap">
      {#if view.status.level === 'protected'}
        <span class="statechip st-ok">PROTECTED</span>
        <span>Tunnel verified: fresh handshake, kill-switch active{view.activeProfile ? ` — via ${view.activeProfile.name}` : ''}.</span>
        <span style="margin-left:auto;display:flex;gap:8px">
          <button class="btn" disabled={busy} on:click={doHotel}>Hotel sign-in…</button>
          <button class="btn" disabled={busy} on:click={doDisconnect}>Turn off</button>
        </span>
      {:else if view.status.level === 'hotel'}
        <span class="statechip st-paused">HOTEL SIGN-IN</span>
        <span>{view.status.reason}. {fmtRemain(view.status.hotelRemainingSec)} left — finish the portal login, then resume.</span>
        <span style="margin-left:auto"><button class="btn primary" disabled={busy} on:click={doHotelExit}>Resume protection</button></span>
      {:else if view.status.level === 'connecting'}
        <span class="statechip st-paused">CONNECTING…</span>
        <span>{view.status.reason}. Traffic is blocked until it verifies.</span>
        <span style="margin-left:auto"><button class="btn" disabled={busy} on:click={doDisconnect}>Cancel &amp; turn off</button></span>
      {:else if view.status.level === 'degraded'}
        <span class="statechip st-sched">NOT VERIFIED</span>
        <span>{view.status.reason}.</span>
        <span style="margin-left:auto"><button class="btn" disabled={busy} on:click={doDisconnect}>Turn off</button></span>
      {:else if view.status.level === 'failed'}
        <span class="statechip st-sched">FAILED</span>
        <span>{view.status.reason}.</span>
        <span style="margin-left:auto"><button class="btn" disabled={busy} on:click={doDisconnect}>Turn off</button></span>
      {:else}
        <span class="statechip st-sched">OFF</span>
        <span>Traffic is not tunnelled. Pick a profile below and press Protect.</span>
      {/if}
    </div>
  </div>

  <div class="panel" style="max-width:760px;margin-top:18px">
    <div class="panel-h"><h2>WireGuard profiles</h2>
      <button class="btn" on:click={() => (importOpen = !importOpen)}>{importOpen ? 'Cancel' : 'Import .conf'}</button>
    </div>
    <div class="panel-b">
      {#each view.profiles as p (p.id)}
        <div class="devrow2 devlist-row">
          <div class="devicon"><Icon name="i-vpn" size={18} /></div>
          <span class="dn" style="margin-left:8px">
            <b>{p.name}
              {#if view.activeProfile?.id === p.id && view.intentMode !== 'off'}<span class="statechip st-ok">active</span>{/if}
            </b>
            <small>{p.endpoint ?? 'no endpoint'} · {p.address.join(', ')}{p.allowedIps.includes('0.0.0.0/0') ? ' · full tunnel' : ' · split tunnel'}</small>
          </span>
          <span style="margin-left:auto;display:flex;gap:8px">
            {#if view.activeProfile?.id === p.id && view.intentMode !== 'off'}
              <button class="btn" disabled={busy} on:click={doDisconnect}>Turn off</button>
            {:else}
              <button class="btn primary" disabled={busy} on:click={() => doProtect(p)}>Protect</button>
            {/if}
            <button class="btn" disabled={busy} on:click={() => doDelete(p)}>Delete</button>
          </span>
        </div>
      {/each}
      {#if !view.profiles.length}
        <p class="hint">No profiles yet. Import the <span class="mono">.conf</span> file your VPN provider gives you (Mullvad, Proton, IVPN, your own server…).</p>
      {/if}

      {#if importOpen}
        <div style="margin-top:14px">
          <div class="form-row"><div class="lbl">Profile name</div><div class="ctl"><input type="text" bind:value={importName} placeholder="e.g. Mullvad Amsterdam" style="min-width:260px" /></div></div>
          <div class="form-row"><div class="lbl">WireGuard configuration</div><div class="ctl" style="flex:1">
            <textarea bind:value={importText} rows="9" spellcheck="false" placeholder="[Interface]&#10;PrivateKey = …&#10;Address = …&#10;&#10;[Peer]&#10;PublicKey = …&#10;Endpoint = …&#10;AllowedIPs = 0.0.0.0/0, ::/0" style="width:100%;font-family:var(--mono,monospace);font-size:12px"></textarea>
          </div></div>
          {#if parsed && !parsed.ok}
            {#each parsed.errors.slice(0, 4) as e}<p class="hint" style="color:var(--crit);margin:4px 0 0">{e}</p>{/each}
          {:else if summary}
            <p class="hint" style="margin:6px 0 0">
              ✓ {summary.peerCount} peer{summary.peerCount > 1 ? 's' : ''} · {summary.endpoint ?? 'no endpoint'} ·
              {summary.fullTunnelV4 ? 'routes all IPv4' : 'split tunnel (IPv4)'} ·
              {summary.fullTunnelV6 ? 'routes all IPv6' : 'IPv6 will be blocked while protected'}
            </p>
            {#each parsed?.warnings ?? [] as w}<p class="hint" style="margin:2px 0 0">⚠ {w}</p>{/each}
          {/if}
          <div class="form-actions">
            <button class="btn primary" disabled={busy || !parsed?.ok || !importName.trim()} on:click={doImport}>Import profile</button>
          </div>
        </div>
      {/if}
    </div>
  </div>
{/if}

<details class="adv" style="max-width:760px"><summary>Advanced details</summary><div class="advb">
  Imports are parsed strictly: script hooks (<span class="mono">PreUp/PostUp/PreDown/PostDown</span>) and routing
  overrides are rejected, unknown options are errors, and the interface is created
  <span class="mono">disabled</span> with <span class="mono">route_allowed_ips '0'</span> so nothing routes until you
  press Protect. Protect atomically: creates a masqueraded <span class="mono">ut_wg</span> zone with a
  <span class="mono">lan→ut_wg</span> forwarding, <b>deletes the</b> <span class="mono">lan→wan</span> <b>forwarding</b>
  (the kill-switch), blocks IPv6 egress unless the profile routes <span class="mono">::/0</span>, pins dnsmasq to the
  profile's DNS, enables the interface and flips <span class="mono">route_allowed_ips</span> — one transaction with a
  rollback timer, then reloads the firewall. The green badge requires a fresh handshake
  <b>and</b> the kill-switch verified in UCI — never configuration intent alone. Hotel sign-in temporarily re-adds a
  named <span class="mono">lan→wan</span> forwarding (IPv6 stays blocked) so you can satisfy a captive portal, with a
  hard cap of 30 minutes.
</div></details>
