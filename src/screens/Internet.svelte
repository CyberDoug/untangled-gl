<script lang="ts">
  import { onMount } from 'svelte';
  import Icon from '../components/Icon.svelte';
  import { call } from '../lib/ubus';
  import { go } from '../lib/stores';
  import { toast } from '../lib/toast';
  import { scan as wifiScan, type ScanResult } from '../lib/repeater';
  import {
    addUplink,
    forgetUplink,
    loadTravelmate,
    modifyUplink,
    reorderUplinks,
    setRepeaterEnabled,
    setUplinkEnabled,
    type TravelmateState,
  } from '../lib/travelmate';
  import { ENCRYPTION_CHOICES, UplinkInputSchema, randomMac } from '../lib/travel/uplinks';
  import {
    getPreflight,
    installModemDrivers,
    installTetherDrivers,
    type Preflight,
  } from '../lib/preflight';
  import type { SavedUplink } from '../lib/travel/types';

  // The GL.iNet-style landing page: where is my internet coming from?
  // Four sources as peer cards — Repeater (Travelmate) first-class.

  interface IfaceInfo {
    up: boolean;
    ip?: string;
    gateway?: string;
    dns: string[];
    device?: string;
  }

  let tm: TravelmateState | null = null;
  let repeaterIface: IfaceInfo | null = null;
  let wanIface: IfaceInfo | null = null;
  let wanCarrier: boolean | null = null;
  let tetherIface: IfaceInfo | null = null;
  let pf: Preflight | null = null;
  let loading = true;
  let busy = false;
  let installing = false;

  async function installDrivers(kind: 'tether' | 'modem') {
    if (!pf) return;
    installing = true;
    try {
      if (kind === 'tether') await installTetherDrivers(pf);
      else await installModemDrivers(pf);
      pf = await getPreflight();
      toast('Drivers installed — plug the device in');
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Driver install failed');
    } finally {
      installing = false;
    }
  }

  // Saved-networks editor state
  let showNetworks = false;
  let scanning = false;
  let scanned = false;
  let scanResults: ScanResult[] = [];
  let scanError = '';
  let form = { ssid: '', bssid: '', device: 'radio0', encryption: 'psk2', key: '', macaddr: '' };
  let macPolicy: 'factory' | 'random' | 'custom' = 'factory';
  let formOpen = false;
  let formError = '';

  function setMacPolicy(p: typeof macPolicy) {
    macPolicy = p;
    if (p === 'factory') form.macaddr = '';
    else if (p === 'random') form.macaddr = randomMac();
  }
  /** wifi-iface section id when the form edits an existing network. */
  let editId: string | null = null;

  /** Closest supported choice for a stored uci encryption string. */
  function uciToChoice(s: unknown): string {
    const v = typeof s === 'string' ? s : '';
    if (!v || v === 'none') return 'none';
    if (v.startsWith('owe')) return 'owe';
    if (v.startsWith('sae-mixed')) return 'sae-mixed';
    if (v.startsWith('sae')) return 'sae';
    if (v.startsWith('psk-mixed')) return 'psk-mixed';
    return 'psk2';
  }
  function startEdit(u: SavedUplink) {
    const wifi = tm?.raw.wifiIfaces[u.id];
    const mac = typeof wifi?.['macaddr'] === 'string' ? (wifi['macaddr'] as string) : '';
    form = {
      ssid: u.ssid,
      bssid: u.bssid ?? '',
      device: u.device,
      encryption: uciToChoice(wifi?.['encryption']),
      key: '',
      macaddr: mac,
    };
    macPolicy = mac ? 'custom' : 'factory';
    editId = u.id;
    formOpen = true;
    formError = '';
  }

  function ifaceInfo(it: any): IfaceInfo {
    return {
      up: !!it?.up,
      ip: it?.['ipv4-address']?.[0]?.address,
      gateway: it?.route?.find((r: any) => r?.target === '0.0.0.0')?.nexthop,
      dns: Array.isArray(it?.['dns-server']) ? it['dns-server'] : [],
      device: it?.l3_device ?? it?.device,
    };
  }

  async function load() {
    tm = await loadTravelmate();
    const dump = await call<any>('network.interface', 'dump', {}).catch(() => null);
    const d = dump?.interface ?? [];
    const byName: Record<string, any> = {};
    for (const it of d) byName[it.interface] = it;

    repeaterIface = byName[tm.trmIface] ? ifaceInfo(byName[tm.trmIface]) : null;
    wanIface = byName['wan'] ? ifaceInfo(byName['wan']) : null;
    // USB tethering shows up as its own interface or an extra usb/rndis device.
    const tether = d.find((it: any) => /^(usb|rndis|ncm)/.test(String(it.l3_device ?? it.device ?? '')));
    tetherIface = tether ? ifaceInfo(tether) : null;

    const wanDev = byName['wan']?.device ?? byName['wan']?.l3_device;
    wanCarrier = wanDev
      ? ((await call<any>('network.device', 'status', { name: wanDev }).catch(() => null))?.carrier ?? null)
      : null;
    loading = false;
    // Driver preflight is slower (runs the package manager) — fill in after.
    pf = await getPreflight().catch(() => null);
  }
  onMount(load);

  // The uplink row travelmate reports as connected (if any).
  $: connectedId = tm?.runtime?.connected
    ? tm.uplinks.find(
        (u) =>
          u.ssid === tm!.runtime!.stationSsid &&
          (!tm!.runtime!.stationBssid || u.bssid === tm!.runtime!.stationBssid?.toUpperCase()),
      )?.id
    : undefined;

  async function run(label: string, fn: () => Promise<unknown>) {
    busy = true;
    try {
      await fn();
      await load();
      if (label) toast(label);
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Something went wrong');
    } finally {
      busy = false;
    }
  }

  function toggleRepeater(on: boolean) {
    void run(on ? 'Repeater enabled' : 'Repeater disabled — this router loses its Wi-Fi uplink', () =>
      setRepeaterEnabled(tm!, on),
    );
  }
  function toggleUplink(u: SavedUplink, on: boolean) {
    void run('', () => setUplinkEnabled(tm!, u, on));
  }
  function forget(u: SavedUplink) {
    if (!confirm(`Forget "${u.ssid}"? Its saved password is removed from the router.`)) return;
    void run(`Forgot ${u.ssid}`, () => forgetUplink(tm!, u));
  }
  function move(u: SavedUplink, dir: -1 | 1) {
    const ids = tm!.uplinks.map((x) => x.id);
    const i = ids.indexOf(u.id);
    const j = i + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    void run('', () => reorderUplinks(tm!, ids));
  }

  async function doScan() {
    scanning = true;
    scanError = '';
    try {
      scanResults = await wifiScan();
      scanned = true;
    } catch {
      scanError = 'Could not scan. Your radio may not support scanning while hosting Wi-Fi.';
    } finally {
      scanning = false;
    }
  }
  function prefill(n: ScanResult) {
    form = {
      ssid: n.ssid,
      bssid: n.bssid ?? '',
      device: n.radio,
      encryption: n.locked ? n.encryption : 'none',
      key: '',
      macaddr: '',
    };
    macPolicy = 'factory';
    editId = null;
    formOpen = true;
    formError = '';
  }
  function saveNetwork() {
    const input = {
      ssid: form.ssid,
      bssid: form.bssid.trim() || undefined,
      device: form.device,
      encryption: form.encryption as (typeof ENCRYPTION_CHOICES)[number]['value'],
      key: form.key || undefined,
      macaddr: macPolicy === 'factory' ? undefined : form.macaddr.trim() || undefined,
    };
    // Editing: a blank password means "keep the stored one".
    const v = UplinkInputSchema.safeParse(input, { requireKey: !editId });
    if (!v.success) {
      formError = v.error.issues[0].message;
      return;
    }
    const editing = editId ? tm!.uplinks.find((u) => u.id === editId) : undefined;
    void run(`Saved ${v.data.ssid}`, async () => {
      if (editing) await modifyUplink(tm!, editing, v.data);
      else await addUplink(tm!, v.data);
      formOpen = false;
      editId = null;
      form = { ssid: '', bssid: '', device: 'radio0', encryption: 'psk2', key: '', macaddr: '' };
      macPolicy = 'factory';
    });
  }
  const bandLabel = (b: string) => (b === '5g' ? '5 GHz' : b === '2g' ? '2.4 GHz' : b === '6g' ? '6 GHz' : '');
</script>

<div class="page-head">
  <div>
    <div class="breadcrumb">Travel</div>
    <h1>Internet</h1>
    <p>Where this router's internet comes from. Sources are tried in this order.</p>
  </div>
</div>

{#if loading}
  <p class="hint">Loading…</p>
{:else}
  <div class="cardgrid">
    <!-- Repeater -->
    <div class="gcard" class:off={tm?.installed && !tm.enabled}>
      <div class="gc-top">
        <b><Icon name="i-ext" size={15} /> Repeater</b>
        {#if !tm?.installed}
          <span class="statechip st-sched">not installed</span>
        {:else if tm.runtime?.connected && repeaterIface?.up}
          <span class="statechip st-ok">connected</span>
        {:else if tm.enabled}
          <span class="statechip st-paused">searching…</span>
        {:else}
          <span class="statechip st-sched">off</span>
        {/if}
      </div>
      {#if !tm?.installed}
        <p class="hint">
          Wi-Fi repeating with saved networks needs the <span class="mono">travelmate</span> package.
          Install it from a working connection, then reload this page.
        </p>
        <div class="gc-meta"><button class="btn" on:click={() => go('software')}>Open Software</button></div>
      {:else}
        {#if tm.runtime?.connected}
          <div>
            <div class="kv"><span>Network</span><b>{tm.runtime.stationSsid}
              {#if connectedId}{@const u = tm.uplinks.find((x) => x.id === connectedId)}
                {#if u && bandLabel(u.band)}<span class="bandchip b5">{bandLabel(u.band)}</span>{/if}
              {/if}</b></div>
            {#if repeaterIface?.ip}<div class="kv"><span>IP address</span><span class="mono">{repeaterIface.ip}</span></div>{/if}
            {#if repeaterIface?.gateway}<div class="kv"><span>Gateway</span><span class="mono">{repeaterIface.gateway}</span></div>{/if}
            {#if repeaterIface?.dns.length}<div class="kv"><span>DNS</span><span class="mono">{repeaterIface.dns.join(', ')}</span></div>{/if}
            {#if tm.runtime.stationBssid}<div class="kv"><span>BSSID</span><span class="mono">{tm.runtime.stationBssid}</span></div>{/if}
            {#if tm.runtime.stationMac}<div class="kv"><span>This router's MAC</span><span class="mono">{tm.runtime.stationMac}</span></div>{/if}
          </div>
        {:else if tm.enabled}
          <p class="hint">Looking for a saved network in range. Add or enable one below.</p>
        {:else}
          <p class="hint">Repeater is switched off. Devices fall back to the wired port, if any.</p>
        {/if}
        <div class="gc-meta" style="margin-top:auto">
          <label class="toggle" title="Repeater master switch">
            <input type="checkbox" checked={tm.enabled} disabled={busy} on:change={(e) => toggleRepeater(e.currentTarget.checked)} />
            <span class="track"></span><span class="knob"></span>
          </label>
          <button class="btn" on:click={() => { showNetworks = !showNetworks; }}>
            {showNetworks ? 'Hide networks' : 'Switch / add network'}
          </button>
        </div>
      {/if}
    </div>

    <!-- Ethernet -->
    <div class="gcard" class:off={!wanIface?.up}>
      <div class="gc-top">
        <b><Icon name="i-wan" size={15} /> Ethernet</b>
        {#if wanIface?.up}<span class="statechip st-ok">connected</span>
        {:else}<span class="statechip st-sched">no cable</span>{/if}
      </div>
      {#if wanIface?.up}
        {#if wanIface.ip}<div class="kv"><span>IP address</span><span class="mono">{wanIface.ip}</span></div>{/if}
        {#if wanIface.gateway}<div class="kv"><span>Gateway</span><span class="mono">{wanIface.gateway}</span></div>{/if}
      {:else}
        <p class="hint">{wanCarrier === false ? 'No cable detected.' : 'The wired port is idle.'} Plug the hotel or home cable into the WAN port and it becomes the uplink automatically.</p>
      {/if}
      <div class="gc-meta" style="margin-top:auto"><button class="btn" on:click={() => go('wan')}>Settings</button></div>
    </div>

    <!-- Tethering -->
    <div class="gcard" class:off={!tetherIface?.up}>
      <div class="gc-top">
        <b><Icon name="i-pkg" size={15} /> Tethering</b>
        {#if tetherIface?.up}<span class="statechip st-ok">active</span>
        {:else}<span class="statechip st-sched">no device</span>{/if}
      </div>
      {#if tetherIface?.up}
        {#if tetherIface.ip}<div class="kv"><span>IP address</span><span class="mono">{tetherIface.ip}</span></div>{/if}
        <div class="kv"><span>Device</span><span class="mono">{tetherIface.device}</span></div>
      {:else if pf?.known && pf.tetherMissing.length === 0}
        <p class="hint">Drivers are ready. Plug in your smartphone over USB and allow tethering on it.</p>
      {:else if pf?.known}
        <p class="hint">No tethering device found — and the drivers aren't installed yet.
          Install them now, <b>while the router still has internet</b>: a phone can't provide
          the connection needed to fetch its own driver.</p>
        <div class="gc-meta">
          <span class="statechip {pf.android.ready ? 'st-ok' : 'st-sched'}">Android {pf.android.ready ? '✓' : '—'}</span>
          <span class="statechip {pf.iphone.ready ? 'st-ok' : 'st-sched'}">iPhone {pf.iphone.ready ? '✓' : '—'}</span>
        </div>
      {:else}
        <p class="hint">No tethering device found. Plug in your smartphone (USB) and allow tethering on it.</p>
      {/if}
      <div class="gc-meta" style="margin-top:auto">
        {#if !tetherIface?.up && pf?.known && pf.tetherMissing.length}
          <button class="btn primary" disabled={installing} on:click={() => installDrivers('tether')}>{installing ? 'Installing…' : 'Install drivers'}</button>
        {:else}
          <button class="btn" on:click={() => go('software')}>Driver packages</button>
        {/if}
      </div>
    </div>

    <!-- Cellular -->
    <div class="gcard off">
      <div class="gc-top">
        <b><Icon name="i-wifi" size={15} /> Cellular</b>
        <span class="statechip st-sched">no modem</span>
      </div>
      {#if pf?.known && pf.modem.ready}
        <p class="hint">Modem drivers are ready. Plug in your USB modem; QMI/MBIM setup (APN) comes next.</p>
      {:else if pf?.known}
        <p class="hint">No modem device found. QMI/MBIM USB modems need their driver packages — install them while the router still has internet.</p>
      {:else}
        <p class="hint">No modem device found. Plug in your USB modem to start.</p>
      {/if}
      <div class="gc-meta" style="margin-top:auto">
        {#if pf?.known && !pf.modem.ready}
          <button class="btn" disabled={installing} on:click={() => installDrivers('modem')}>{installing ? 'Installing…' : 'Pre-set up'}</button>
        {:else}
          <button class="btn" on:click={() => go('software')}>Pre-set up</button>
        {/if}
      </div>
    </div>
  </div>

  {#if tm?.installed && showNetworks}
    <div class="panel" style="margin-top:18px">
      <div class="panel-h"><h2>Saved networks</h2><span class="hint">Tried top to bottom — drag priority with the arrows</span></div>
      <div class="panel-b">
        {#each tm.uplinks as u, i (u.id)}
          <div class="devrow2 devlist-row">
            <span style="display:flex;flex-direction:column;gap:2px">
              <button class="icbtn" title="Higher priority" disabled={busy || i === 0} on:click={() => move(u, -1)}>▲</button>
              <button class="icbtn" title="Lower priority" disabled={busy || i === tm.uplinks.length - 1} on:click={() => move(u, 1)}>▼</button>
            </span>
            <span class="dn" style="margin-left:8px">
              <b>{u.ssid}
                {#if bandLabel(u.band)}<span class="bandchip b5">{bandLabel(u.band)}</span>{/if}
                {#if u.id === connectedId}<span class="statechip st-ok">connected</span>{/if}
              </b>
              <small>{u.encryption.description}{u.bssid ? ` · ${u.bssid}` : ''}</small>
            </span>
            <label class="toggle" title={u.enabled ? 'Enabled' : 'Disabled'} style="margin-left:auto">
              <input type="checkbox" checked={u.enabled} disabled={busy} on:change={(e) => toggleUplink(u, e.currentTarget.checked)} />
              <span class="track"></span><span class="knob"></span>
            </label>
            <button class="btn" disabled={busy} on:click={() => startEdit(u)}>Modify</button>
            <button class="btn" disabled={busy} on:click={() => forget(u)}>Forget</button>
          </div>
        {/each}
        {#if !tm.uplinks.length}<p class="hint">No saved networks yet.</p>{/if}

        <div class="form-actions" style="justify-content:flex-start;margin-top:14px">
          <button class="btn" on:click={doScan} disabled={scanning}>{scanning ? 'Scanning…' : scanned ? 'Rescan' : 'Scan for networks'}</button>
          <button class="btn" on:click={() => { formOpen = !formOpen; editId = null; formError = ''; }}>{formOpen ? 'Cancel' : 'Add manually'}</button>
        </div>
        {#if scanError}<p class="hint" style="color:var(--crit)">{scanError}</p>{/if}
        {#each scanResults as n}
          <button class="devrow2 devlist-row" style="width:100%;text-align:left;cursor:pointer" on:click={() => prefill(n)}>
            <span class="sig" style="color:var(--accent)">{#each [1, 2, 3, 4] as i}<i class:on={i <= n.signal} style="height:{i * 3 + 2}px"></i>{/each}</span>
            <span class="dn" style="margin-left:8px"><b>{n.ssid}</b><small>{n.bandLabel}</small></span>
            {#if n.locked}<Icon name="i-vpn" size={15} />{:else}<span class="hint">open</span>{/if}
          </button>
        {/each}

        {#if formOpen}
          <div style="margin-top:12px">
            <div class="form-row"><div class="lbl">Network name (SSID)</div><div class="ctl"><input type="text" bind:value={form.ssid} /></div></div>
            <div class="form-row"><div class="lbl">Security</div><div class="ctl">
              <select bind:value={form.encryption}>
                {#each ENCRYPTION_CHOICES as c}<option value={c.value}>{c.label}</option>{/each}
              </select>
            </div></div>
            <div class="form-row"><div class="lbl">Password</div><div class="ctl"><input type="text" bind:value={form.key} placeholder={editId ? '(leave empty to keep the current one)' : '(open networks: leave empty)'} /></div></div>
            <div class="form-row"><div class="lbl">Radio</div><div class="ctl">
              <select bind:value={form.device}>
                {#each Object.keys(tm.raw.radios) as r}<option value={r}>{r}{tm.raw.radios[r]['band'] ? ` (${bandLabel(String(tm.raw.radios[r]['band']))})` : ''}</option>{/each}
              </select>
            </div></div>
            <div class="form-row"><div class="lbl">BSSID (optional)</div><div class="ctl"><input type="text" bind:value={form.bssid} placeholder="lock to one access point" /></div></div>
            <div class="form-row"><div class="lbl">Router MAC on this network</div><div class="ctl" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
              <select value={macPolicy} on:change={(e) => setMacPolicy(e.currentTarget.value as typeof macPolicy)}>
                <option value="factory">Factory default</option>
                <option value="random">Random (fresh identity)</option>
                <option value="custom">Custom / clone…</option>
              </select>
              {#if macPolicy === 'random'}
                <span class="mono" style="font-size:12px">{form.macaddr}</span>
                <button class="icbtn" type="button" title="New random MAC" on:click={() => (form.macaddr = randomMac())}>↻</button>
              {:else if macPolicy === 'custom'}
                <input type="text" bind:value={form.macaddr} placeholder="aa:bb:cc:dd:ee:ff" style="min-width:170px" />
              {/if}
            </div></div>
            {#if macPolicy !== 'factory'}
              <p class="hint" style="margin:4px 0 0">Hotel portals grant access (and bill) per MAC. A random MAC gives this network a fresh identity; cloning lets the router take over a sign-in you already paid for on another device.</p>
            {/if}
          </div>
          {#if formError}<p class="hint" style="color:var(--crit)">{formError}</p>{/if}
          <div class="form-actions"><button class="btn primary" disabled={busy} on:click={saveNetwork}>Save network</button></div>
        {/if}
      </div>
    </div>
  {/if}
{/if}

<details class="adv"><summary>Advanced details</summary><div class="advb">
  The Repeater card is backed by <span class="mono">travelmate</span>: each saved network is a disabled
  <span class="mono">mode 'sta'</span> interface on <span class="mono">{tm?.trmIface ?? 'trm_wwan'}</span> plus a
  <span class="mono">travelmate.@uplink</span> entry, joined on (radio, SSID, BSSID). Priority is the
  wifi-iface order in <span class="mono">/etc/config/wireless</span>; travelmate enables the best candidate itself.
  Changes are applied with a rollback window and travelmate is restarted afterwards. The wired
  WAN state comes from <span class="mono">network.device</span> carrier; tethering looks for a
  <span class="mono">usb*/rndis*</span> network device.
</div></details>
