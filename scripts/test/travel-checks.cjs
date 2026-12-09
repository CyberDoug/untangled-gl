// usage: node travel-checks.cjs <container> <port> <bundle.cjs>   (run.sh does this)
// Drives the travel layer (travelmate saved uplinks + WG Protect kill-switch)
// against a real OpenWRT container through the SCOPED `ut` login, and checks
// the on-disk result with `docker exec`. The container has no travelmate
// package and no wireguard kernel module — deliberately: config-level
// behaviour, ACL fit, apply/rollback semantics and the honesty rules (no
// handshake -> never green) are exactly what this proves.
const { execFileSync } = require('child_process');
const C = process.argv[2], PORT = process.argv[3], BUNDLE = process.argv[4];
const BASE = 'http://127.0.0.1:' + PORT;

const realFetch = globalThis.fetch;
globalThis.fetch = (u, o) => realFetch(String(u).startsWith('/') ? BASE + u : u, o);
const store = new Map();
const storage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
globalThis.sessionStorage = storage;
globalThis.localStorage = storage;
globalThis.document = { documentElement: { setAttribute() {} } };
globalThis.window = { addEventListener() {} };
globalThis.location = { hash: '', protocol: 'http:', hostname: '127.0.0.1' };

const L = require(require('path').resolve(BUNDLE));
const dx = (cmd) => { try { return execFileSync('docker', ['exec', C, 'sh', '-c', cmd + '; true']).toString().trim(); } catch (e) { return ('ERR ' + (e.stdout || '') + (e.stderr || '')).trim(); } };
const res = [];
const ok = (name, pass, info = '') => { res.push(!!pass); console.log((pass ? 'PASS' : 'FAIL') + '  ' + name + (info ? '  -- ' + String(info).replace(/\n/g, ' | ') : '')); };

const PRIV = 'QUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUE=';
const PUB = 'QkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkI=';
const CONF = `[Interface]\nPrivateKey = ${PRIV}\nAddress = 10.7.0.3/32\nDNS = 10.7.0.1\n\n[Peer]\nPublicKey = ${PUB}\nEndpoint = vpn.example.test:51820\nAllowedIPs = 0.0.0.0/0, ::/0\nPersistentKeepalive = 25\n`;

(async () => {
  await L.ubus.login('ut', 'test1234');

  // ---- travelmate: degrade, seed, CRUD roundtrip ---------------------------
  // Re-run safety: if a previous run seeded the config on a router that does
  // not actually have travelmate installed, drop it to restore the baseline.
  dx('[ -x /etc/init.d/travelmate ] || rm -f /etc/config/travelmate');
  let st = await L.travelmate.loadTravelmate();
  ok('tm: degrades to not-installed when the config is absent', st.installed === false);

  dx('touch /etc/config/travelmate; uci set travelmate.global=travelmate; uci set travelmate.global.trm_enabled=1; uci set travelmate.global.trm_iface=trm_wwan; uci commit travelmate; uci set network.trm_wwan=interface; uci set network.trm_wwan.proto=dhcp; uci commit network');
  const tmSum = () => dx('md5sum /etc/config/travelmate /etc/config/wireless | cut -d" " -f1 | tr "\\n" " "');
  const baseline = tmSum();

  st = await L.travelmate.loadTravelmate();
  ok('tm: installed + enabled + trm_iface read', st.installed && st.enabled && st.trmIface === 'trm_wwan' && st.uplinks.length === 0);

  await L.travelmate.addUplink(st, { ssid: 'Hotel Lobby', device: 'radio0', encryption: 'psk2', key: 'lobby-pass-123' });
  st = await L.travelmate.loadTravelmate();
  const disk1 = dx('uci get wireless.trm_uplink1.mode; uci get wireless.trm_uplink1.disabled; uci get wireless.trm_uplink1.network; uci get travelmate.@uplink[0].enabled');
  ok('tm: add creates paired sections (sta, disabled, trm_wwan, enabled)', st.uplinks.length === 1 && disk1.replace(/\n/g, ' ') === 'sta 1 trm_wwan 1', disk1);

  await L.travelmate.addUplink(st, { ssid: 'HomeNet', device: 'radio1', encryption: 'sae', key: 'home-pass-456', macaddr: '02:AA:BB:CC:DD:EE' });
  st = await L.travelmate.loadTravelmate();
  ok('tm: second uplink listed after the first (priority = file order)', st.uplinks.map((u) => u.ssid).join(',') === 'Hotel Lobby,HomeNet');
  ok('tm: per-network MAC written lowercased', dx('uci get wireless.trm_uplink2.macaddr') === '02:aa:bb:cc:dd:ee', dx('uci get wireless.trm_uplink2.macaddr'));

  await L.travelmate.reorderUplinks(st, [st.uplinks[1].id, st.uplinks[0].id]);
  st = await L.travelmate.loadTravelmate();
  ok('tm: reorder swaps priority on disk', st.uplinks.map((u) => u.ssid).join(',') === 'HomeNet,Hotel Lobby', st.uplinks.map((u) => u.ssid).join(','));

  await L.travelmate.setUplinkEnabled(st, st.uplinks[0], false);
  st = await L.travelmate.loadTravelmate();
  ok('tm: toggle writes travelmate.enabled only', st.uplinks[0].enabled === false && dx('uci get wireless.' + st.uplinks[0].id + '.disabled') === '1');

  // Modify in place: rename + keep the stored key (blank), then rename back so
  // the byte-identical baseline below still holds.
  await L.travelmate.modifyUplink(st, st.uplinks[1], { ssid: 'Hotel Lobby 5G', device: 'radio0', encryption: 'psk2', key: undefined });
  const mod = dx('uci get wireless.trm_uplink1.ssid; uci get wireless.trm_uplink1.key; uci get travelmate.@uplink[0].ssid');
  ok('tm: modify renames both paired sections and keeps the stored key', mod.replace(/\n/g, ' ') === 'Hotel Lobby 5G lobby-pass-123 Hotel Lobby 5G', mod);
  st = await L.travelmate.loadTravelmate();
  await L.travelmate.modifyUplink(st, st.uplinks.find((u) => u.ssid === 'Hotel Lobby 5G'), { ssid: 'Hotel Lobby', device: 'radio0', encryption: 'psk2', key: undefined });
  st = await L.travelmate.loadTravelmate();

  await L.travelmate.setRepeaterEnabled(st, false);
  ok('tm: master switch writes trm_enabled', dx('uci get travelmate.global.trm_enabled') === '0');
  await L.travelmate.setRepeaterEnabled(st, true);

  for (const u of [...st.uplinks]) { st = await L.travelmate.loadTravelmate(); await L.travelmate.forgetUplink(st, st.uplinks.find((x) => x.id === u.id) ?? u); }
  st = await L.travelmate.loadTravelmate();
  ok('tm: forget removes both pairs; configs byte-identical to baseline', st.uplinks.length === 0 && tmSum() === baseline, tmSum() + ' vs ' + baseline);

  // ---- travel VPN: import -> protect -> hotel -> disconnect -> delete ------
  // dhcp must come back byte-identical; firewall is compared semantically
  // (sorted uci show) because the restored anonymous lan->wan forwarding is
  // re-appended at the end of the file rather than its original position.
  const fwdhcp = () => dx('uci show firewall | sort | md5sum | cut -d" " -f1; md5sum /etc/config/dhcp | cut -d" " -f1').replace(/\n/g, ' ');
  const fwdhcpBase = fwdhcp();

  let view = await L.travelvpn.loadTravelVpn();
  ok('vpn: starts with no profiles, status off', view.profiles.length === 0 && view.status.level === 'off');

  const bad = L.travelvpn.previewImport(CONF.replace('[Peer]', 'PostUp = iptables -F\n[Peer]'));
  ok('vpn: PostUp rejected by the parser', !bad.ok && /not permitted/.test(bad.errors.join(' ')));

  await L.travelvpn.importProfile('Container Test', CONF);
  view = await L.travelvpn.loadTravelVpn();
  const inert = dx('uci get network.twg0.disabled; uci get network.@wireguard_twg0[0].route_allowed_ips; uci get untangled.twg0.name');
  ok('vpn: import creates INERT iface + metadata (disabled=1, no auto-route)', view.profiles.length === 1 && inert.replace(/\n/g, ' ') === '1 0 Container Test', inert);
  ok('vpn: /etc/config/untangled bootstrapped via scoped file ACL', dx('ls /etc/config/untangled') === '/etc/config/untangled');

  await L.travelvpn.protect(view, view.profiles[0]);
  const prot = dx('uci -q show firewall | grep -c "forwarding.*dest=.wan."; uci get firewall.ut_wg.name; uci get firewall.ut_wg_fwd.dest; uci get dhcp.@dnsmasq[0].noresolv; uci get untangled.vpn.mode; uci get network.twg0.disabled');
  ok('vpn: protect engages kill-switch (lan->wan gone, ut_wg zone, dns pinned)', prot.replace(/\n/g, ' ') === '0 ut_wg ut_wg 1 protected 0', prot);
  const fw4rc = dx('fw4 check >/dev/null 2>&1; echo rc=$?');
  ok('vpn: fw4 accepts the protected ruleset', fw4rc === 'rc=0', fw4rc);

  view = await L.travelvpn.loadTravelVpn();
  ok('vpn: HONESTY — no handshake on this router, so status is NOT green', view.status.level === 'connecting' && view.status.verified === false, view.status.level);

  await L.travelvpn.hotelLoginEnter(view, 300);
  const hotel = dx('uci get firewall.ut_hotel_fwd.dest; uci get untangled.vpn.mode');
  ok('vpn: hotel window re-opens a NAMED lan->wan + records mode', hotel.replace(/\n/g, ' ') === 'wan hotel_login', hotel);
  view = await L.travelvpn.loadTravelVpn();
  ok('vpn: hotel status surfaced with countdown', view.status.level === 'hotel' && view.status.hotelRemainingSec > 0 && view.status.hotelRemainingSec <= 300);
  await L.travelvpn.hotelLoginExit(view);
  ok('vpn: hotel exit removes the named forward', /Entry not found|^$/.test(dx('uci -q get firewall.ut_hotel_fwd')) && dx('uci get untangled.vpn.mode') === 'protected');

  view = await L.travelvpn.loadTravelVpn();
  await L.travelvpn.disconnect(view);
  const off = dx('uci -q show firewall | grep -c "forwarding.*dest=.wan."; uci -q get firewall.ut_wg; uci get untangled.vpn.mode; uci -q get dhcp.@dnsmasq[0].noresolv; uci get network.twg0.disabled');
  ok('vpn: disconnect restores lan->wan, drops ut_wg, unpins dns, disables iface',
    off.split('\n').filter(Boolean).join(' ') === '1 off 1', off);

  view = await L.travelvpn.loadTravelVpn();
  await L.travelvpn.deleteProfile(view, view.profiles[0]);
  view = await L.travelvpn.loadTravelVpn();
  const clean = dx('uci -q show network | grep -c twg');
  ok('vpn: delete removes iface + peers + metadata', view.profiles.length === 0 && clean === '0', 'twg refs: ' + clean);
  ok('vpn: firewall + dhcp byte-identical after full cycle', fwdhcp() === fwdhcpBase, fwdhcp() + ' vs ' + fwdhcpBase);

  // ---- driver preflight (read-only on the container) ------------------------
  const pf = await L.preflight.getPreflight();
  ok('preflight: package manager detected, tether drivers reported missing',
    pf.known && pf.mgr !== null && pf.tetherMissing.length === 5 && !pf.android.ready,
    `${pf.mgr} missing=${pf.tetherMissing.length}`);

  console.log(res.every(Boolean) ? '=== ALL TRAVEL CHECKS PASSED ===' : '=== SOME TRAVEL CHECKS FAILED ===');
  process.exit(res.every(Boolean) ? 0 : 1);
})().catch((e) => { console.log('SCRIPT FAIL', e.message?.split('\n')[0] ?? e); process.exit(1); });
