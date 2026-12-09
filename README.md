> **This is UnTangled GL** — a fork of [UnTangled](https://github.com/bidhata/untangled)
> tuned for **GL.iNet travel routers** (Slate AX and friends) running stock OpenWrt:
> a GL-style *Internet* landing page (Repeater / Ethernet / Tethering / Cellular),
> Travelmate-backed saved networks with priorities, WireGuard **Protect** with a
> verified kill-switch and hotel captive-portal handling, and a least-privilege
> rpcd ACL profile. Packages are named `untangled-gl*` and conflict with the
> originals. Upstream docs below still apply unless noted in `FORK-PLAN.md`.

<div align="center">

<a href="https://cyberdoug.github.io/untangled-gl/"><picture><source media="(prefers-color-scheme: dark)" srcset="site/logo-dark.svg"><img src="site/logo.svg" alt="UnTangled" width="420"></picture></a>

### Your router, untangled.

**A modern, friendly web interface for OpenWRT.** All the power of LuCI, without the maze.<br>
Built for the whole household, with every advanced knob still one click away.

[![Feed](https://img.shields.io/badge/package%20feed-cyberdoug.github.io%2Funtangled--gl-0fb5c4)](https://cyberdoug.github.io/untangled-gl/)
[![Upstream demo](https://img.shields.io/badge/upstream%20demo-try%20it%20in%20your%20browser-0a8c99)](https://bidhata.github.io/untangled/demo/)
![OpenWRT](https://img.shields.io/badge/OpenWRT-23.05%2B%20stable%20%2B%20snapshot-00B5E2)
![UI bundle](https://img.shields.io/badge/UI%20bundle-~103%20KB%20gz-2ea44f)
![Built with Svelte 5](https://img.shields.io/badge/built%20with-Svelte%205-FF3E00)
![License](https://img.shields.io/badge/license-GPL--2.0--or--later-blue)
![status](https://img.shields.io/badge/status-beta-orange)

<a href="https://bidhata.github.io/untangled/demo/"><img src="docs/screenshots/network-map.png" alt="UnTangled — Network Map" width="860"></a>

</div>

---

OpenWRT is the best router firmware there is, but its stock interface was built for engineers. UnTangled keeps all of that power and makes it feel like a product: a visual Network Map, plain-language controls, and a `?` beside every setting for the family, plus a ⌘K command palette and "Advanced details" for you. It runs alongside LuCI and never replaces it.

## Install (step by step)

> **Heads-up:** UnTangled GL runs on **stock OpenWrt**, not on GL.iNet's factory
> firmware. If your GL router is still on GL firmware, flash it first — the
> GL-AXT1800 (Slate AX) procedure, including a ready-made package list, is in
> [`docs/HW-RUNBOOK-AXT1800.md`](docs/HW-RUNBOOK-AXT1800.md).

You'll run a few commands **on the router**, over SSH or in **LuCI → System →
Custom Commands**. It takes about a minute, and LuCI keeps working untouched.

**Step 1. Which OpenWRT do you have?** Check **Status → Overview** in LuCI (or
`cat /etc/openwrt_release`). **23.05 / 24.10** → use the **opkg** commands;
**25.12 or newer** → use the **apk** commands (OpenWRT switched package
managers in 25.12). Not sure? `which apk opkg` and use the one it finds.

**Step 2. Add the UnTangled GL feed and install.**

<details open>
<summary><b>OpenWRT 25.12 and newer — apk</b></summary>

```sh
# 1. Trust the signing key
wget -O /etc/apk/keys/untangled-gl-apk.pem https://cyberdoug.github.io/untangled-gl/keys/untangled-gl-apk.pem

# 2. Add the feed
echo 'https://cyberdoug.github.io/untangled-gl/apk/packages.adb' > /etc/apk/repositories.d/untangled-gl.list

# 3. Refresh and install (untangled-gl-full = everything)
apk update
apk add untangled-gl-full
```
</details>

<details>
<summary><b>OpenWRT 23.05 / 24.10 — opkg</b></summary>

```sh
# 1. Trust the signing key
wget -O /tmp/untangled-gl.pub https://cyberdoug.github.io/untangled-gl/keys/untangled-gl.pub
opkg-key add /tmp/untangled-gl.pub

# 2. Add the feed
echo 'src/gz untangled_gl https://cyberdoug.github.io/untangled-gl/stable' >> /etc/opkg/customfeeds.conf

# 3. Refresh the package list and install (untangled-gl-full = everything)
opkg update
opkg install untangled-gl-full
```
</details>

**Step 3 — Open it.** Go to **`http://<router-ip>/untangled/`** (with `-full`
installed you'll be redirected to HTTPS; accept the self-signed certificate)
and sign in with your **router's admin account**. For day-to-day use we
recommend a dedicated least-privilege login instead of root — two commands,
shown in the [runbook](docs/HW-RUNBOOK-AXT1800.md#3-first-boot-setup-10-minutes-wired).
LuCI still works untouched.

| Package | What you get |
|---|---|
| `untangled-gl` | Core UI + `/ubus` + session auth + the travel screens. HTTP-only, minimal. |
| `untangled-gl-full` | Core **+** HTTPS by default, Wi-Fi scan, firmware upgrade, Wake-on-LAN. |
| `untangled-gl-mesh` | Mesh Wi-Fi backend (dawn roaming + umdns discovery). |

> **Which one? Just install `untangled-gl-full`.** Its own download is tiny
> (~2 KB) because it is a meta-package — a shopping list that pulls the core
> (~130 KB, the actual interface) plus the extras.

> UnTangled GL packages **conflict with upstream's `untangled*` by design** —
> install one or the other, never both.

**Prefer a file?** Every [release](https://github.com/CyberDoug/untangled-gl/releases)
attaches the raw packages. `PKGARCH:=all` — one file covers every router model.

| File | For |
|---|---|
| `untangled-gl[-full]_<ver>_all.ipk` | OpenWRT 23.05 / 24.10 (`opkg install ./file.ipk`) |
| `untangled-gl[-full]-<ver>.apk` | OpenWRT 25.12+ (`apk add --allow-untrusted ./file.apk` — loose files aren't feed-signed; prefer the feed) |
| `*-snapshot.apk` | OpenWRT snapshot (main), built best-effort |

### Updating

From the feed, updates are normal package upgrades:

```sh
apk update && apk add --upgrade untangled-gl-full                      # 25.12+
opkg update && opkg upgrade untangled-gl untangled-gl-full             # 23.05 / 24.10
```

### What the travel fork adds

The GL.iNet-style **Internet** landing page is the home screen: Repeater /
Ethernet / Tethering / Cellular as peer cards, Travelmate-backed saved
networks with priorities and per-network **MAC policy** (factory / random /
clone — hotel portals bill per MAC), a tethering **driver preflight** (install
the kmods while you still have internet), honest connectivity state (a captive
portal shows as *Portal sign-in needed*, linking the detected portal page),
and **VPN Protection**: strict WireGuard `.conf` import and a verified
kill-switch — green only when the handshake, firewall state and routes all
check out, with a time-boxed *Hotel sign-in* window for captive portals.
Everything else below is inherited from upstream UnTangled and works the same.

## Requirements & hardware support

UnTangled is an **OpenWRT** interface. It does not run on stock vendor firmware, DD-WRT, pfSense or similar.

**Runs on** any device with **OpenWRT 23.05 or newer** (24.10 and the 25.x
stable line are both fine, as is snapshot), on **any CPU architecture** (the UI
package is `PKGARCH:=all`), with room for its dependencies: `uhttpd`,
`uhttpd-mod-ubus`, `rpcd`, `rpcd-mod-file`, `rpcd-mod-luci`. The UI itself is
~103 KB gzipped and runs in your browser, so it adds little to router RAM.

**You'll want ≈ 8 MB+ of free flash.** On very small devices (the old 4/32 MB class) the base dependencies may not fit. That's a device limitation, not an UnTangled one.

**Features light up when their OpenWRT package is present, and stay out of the way when it isn't.** Each advanced screen degrades to a one-click "install …" card instead of breaking:

| Feature | Needs |
|---|---|
| Wi-Fi scan / signal, HTTPS, firmware upgrade, Wake-on-LAN | `untangled-gl-full` (pulls `rpcd-mod-iwinfo`, `cgi-io`, a TLS stack + `px5g`, `etherwake`) |
| QoS · Dynamic DNS · UPnP · Dual-WAN · USB sharing · Usage history | `sqm-scripts` · `ddns-scripts` · `miniupnpd-nftables` · `mwan3` · `ksmbd`/`minidlna` · `vnstat` + `nlbwmon` |
| Mesh Wi-Fi · Tailscale | `untangled-gl-mesh` · `tailscale` |

> **Beta.** Verified on OpenWRT 23.05, 25.12 and snapshot container images (install, serving, signed feed, the full check suite on 23.05 and 25.12), with a field report on the 25.12 line (JioRouter AX6000 / JIDU6101 on OpenWrt 25.12 — UI + device detection; see [`docs/HARDWARE_MATRIX.md`](docs/HARDWARE_MATRIX.md)). **Not yet validated across physical routers** for roaming/mesh — behaviour that depends on live radios, clients and vendor Wi-Fi drivers may vary by device. Mesh is OpenWRT-to-OpenWRT only and is **not** certified Multi-AP/prplMesh. Please [open an issue](https://github.com/bidhata/untangled/issues) with your model if something looks off.

---

## Why UnTangled?

- **Made for everyone.** Task-based flows and a visual Network Map for non-technical users; full depth, a command palette and "Advanced details" disclosures for the technical ones. One UI, no compromise.
- **Hard to lock yourself out.** Connectivity-risky changes (Wireless, WAN, LAN, Firewall, DMZ) apply with an auto-rollback timer. If a change would cut you off, the router quietly reverts it.
- **Tiny, fast, private.** The whole UI is around 103 KB gzipped, versus LuCI's megabytes. System fonts, no CDNs, no telemetry, no cloud account. The router never needs the internet to serve it.
- **Help where you need it.** A `?` beside each setting explains it in a sentence, so there's no wall of jargon.
- **Mesh Wi-Fi the easy way.** One Wi-Fi name across routers with 802.11r/k/v roaming, set up like a consumer mesh system.
- **Light and dark themes.** A clean light theme by default, a Merlin-style dark theme one click away.
- **Extensible.** A LuCI-style runtime plugin system lets packages add whole screens without rebuilding the core.

## A look around

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/devices.png" alt="Devices"><br><b>Devices.</b> Reserve a fixed IP, block a device's internet, or wake it on LAN.</td>
    <td width="50%"><img src="docs/screenshots/mesh.png" alt="Mesh Wi-Fi"><br><b>Mesh Wi-Fi.</b> One Wi-Fi name across routers with smooth roaming (a plugin).</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/wireless.png" alt="Wireless"><br><b>Wireless.</b> SSID, security and channels up front; power, fast-roaming and WMM under Advanced.</td>
    <td width="50%"><img src="docs/screenshots/usage-history.png" alt="Usage History"><br><b>Usage History.</b> Daily and monthly internet use, plus per-device totals.</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/parental.png" alt="Parental Controls"><br><b>Parental Controls.</b> Per-device internet schedules by the week.</td>
    <td width="50%"><img src="docs/screenshots/qos.png" alt="QoS"><br><b>QoS (Smart Queue).</b> Kill bufferbloat and keep calls and gaming smooth.</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/vpn.png" alt="VPN"><br><b>VPN.</b> WireGuard and OpenVPN, server <em>and</em> client (dark theme).</td>
    <td width="50%"><img src="docs/screenshots/firewall.png" alt="Firewall"><br><b>Firewall.</b> Zone policies in plain terms, fw4/nftables under the hood (dark theme).</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/command-palette.png" alt="Command palette"><br><b>⌘K command palette.</b> Jump to any page, device or action in a keystroke.</td>
    <td width="50%"><img src="docs/screenshots/firmware.png" alt="Firmware"><br><b>Firmware.</b> Upload, verify, and flash a sysupgrade image, keeping your settings.</td>
  </tr>
</table>

**Everything in the box:** Network Map · Devices (fixed IP / block / Wake-on-LAN) · Mesh Wi-Fi · Guest Network · Traffic Monitor · Usage History · Parental Controls · Extend Wi-Fi (repeater) · Network Protection (ad/threat blocking) · Wireless (+ advanced radio tab) · Internet/WAN · Dynamic DNS · QoS / Smart Queue · Dual WAN · UPnP · Port Forwarding · VPN (WireGuard + OpenVPN, server + client) · Tailscale · LAN · IPv6 (server / relay + announced DNS) · Firewall (zones) · DMZ · Administration (hostname, time, password, scheduled reboot, make UnTangled the default page) · System Log · Network Doctor (read-only health check) · USB Storage (SMB + DLNA) · Firmware (upgrade, backup/restore) · Software (installed packages).

Many advanced features light up only when their OpenWRT package is present and **degrade gracefully**: each shows an "install *package*" hint instead of an error when it isn't.

## UnTangled vs. LuCI

An honest comparison. LuCI is excellent and complete; UnTangled is the friendlier front door. Keep both.

| | UnTangled | LuCI |
|---|---|---|
| Built for non-technical users | ✅ task-based, plain language, per-field help | engineer-oriented |
| Visual Network Map & device cards | ✅ | — |
| Mesh Wi-Fi setup | ✅ guided, consumer-mesh style | manual, per package |
| Lock-out protection on risky changes | ✅ auto-rollback timer | apply-with-rollback (manual) |
| UI size | ✅ ~103 KB gzipped | several MB |
| Feature completeness & maturity | beta, growing fast | ✅ mature, exhaustive |
| Coexist on the same router | ✅ runs at `/untangled/`, never modifies LuCI | |

## How it works

UnTangled is *just the UI*. It reuses the OpenWRT backend you already have (**UCI + ubus + rpcd + uhttpd**), talking JSON-RPC to `/ubus` with the standard `session.login` and rpcd ACLs. Nothing runs as a separate daemon. The router never contacts anything outside your network; the one exception is in your browser: when your WAN address is behind carrier-grade NAT, the Network Map asks a public echo service for your internet-visible address.

```
src/
  lib/        ubus client, per-feature data layers (wireless, firewall, vpn, …)
  components/ Shell, Topbar, Sidebar, CommandPalette, Help, plugin host, …
  screens/    one Svelte component per nav item
public/plugins/  runtime plugins (e.g. Mesh Wi-Fi, Ping) + manifest
openwrt/    packaging: Makefile (3 packages), rpcd ACLs, uci-defaults
site/       the landing site + signed package feed (GitHub Pages)
ui-prototype/    the clickable UX prototype, also the live demo
scripts/test/    checks against a real OpenWRT image in docker (see its README)
```

## Develop

```sh
npm install
npm run dev                      # http://localhost:5173
ROUTER=192.168.1.1 npm run dev   # proxy /ubus to a real router for live data
npm run check                    # svelte-check / TypeScript
npm run build                    # -> dist/
```

**Stack:** Svelte 5 + Vite + TypeScript. Architecture, the per-screen data-source map and the plugin contract live in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) and [`docs/PLUGINS.md`](docs/PLUGINS.md).

**Write a plugin:** a self-contained ES module dropped into `/www/untangled/plugins/` adds a nav entry and screen at runtime (no core rebuild) using a small stable API (`ubus`, `toast`, `navigate`, `getTheme`). See [`docs/PLUGINS.md`](docs/PLUGINS.md) and the examples in [`public/plugins/`](public/plugins/).

**Releases:** every `v*` tag builds `.ipk` (23.05 SDK) and `.apk` (snapshot SDK), signs them, attaches them to a GitHub Release and publishes the feed + this site to GitHub Pages. Maintainer notes on signing keys and one-time repo setup: [`keys/README.md`](keys/README.md).

## Status & roadmap

UnTangled is in **beta**. The code is written to documented OpenWRT UCI/ubus/fw4 interfaces, and every release is installed and exercised in real OpenWRT containers (23.05 and snapshot: install, dependencies, HTTP serving, `/ubus` auth, ACLs, mesh backend) before it ships. On physical hardware it has one field report so far — a JioRouter AX6000 (JIDU6101) on OpenWrt 25.12, UI and device detection confirmed — but it has **not yet been validated across many physical routers**, and that's where you come in. See [`docs/HARDWARE_MATRIX.md`](docs/HARDWARE_MATRIX.md) to add a result.

Next up: hardware validation reports, VPN policy routing (per-device VPN, à la Merlin's VPN Director), and Mesh phase 3 (automatic node discovery, one-click dumb-AP bridging, 802.11s wireless backhaul).

## Help it grow

- **Star the repo.** It's the single best way to help more OpenWRT users find a friendlier UI.
- **Run it on your router** and [open an issue](https://github.com/bidhata/untangled/issues) with what you see: model, OpenWRT version, what worked, what didn't.
- **Build a plugin** for the thing your network needs.
- Tell a friend who's been putting off OpenWRT because of the UI.

## Credits

Upstream UnTangled developed by **Krish Paul** · <me@krishnendu.com> · the **UnTangled GL** travel fork is maintained by [CyberDoug](https://github.com/CyberDoug) · Licensed **GPL-2.0-or-later**<br>
Feed: <https://cyberdoug.github.io/untangled-gl/> · Source: <https://github.com/CyberDoug/untangled-gl> · Upstream: <https://github.com/bidhata/untangled>

Thanks to **[@spdixit](https://github.com/spdixit)** for field testing and bug reports
(device band/connection detection, applied-item ordering, installed-app visibility, and
the first physical-hardware report — JioRouter AX6000 / JIDU6101 on OpenWrt 25.12, which
surfaced the stale topbar model/version).

Thanks to **[u/venkatx5](https://www.reddit.com/user/venkatx5/)** for install feedback and bug
reports (device internet blocking and parental controls, Samba4 storage detection, device
renaming, AdGuard Home detection, firewall rule creation, config backup, and package-list
detection for `untangled-full`).

Thanks to **[@jc21](https://github.com/jc21)** for the FriendlyWrt install report
([#2](https://github.com/bidhata/untangled/issues/2)) — `untangled-full` failing on images
that ship OpenSSL/wolfSSL instead of mbedTLS, which led to `untangled-full` no longer
hard-depending on one TLS variant (it uses whichever `libustream-*` the image already has).

Thanks to the reporter of the **Firefox-on-iPhone sign-in bug** — being bounced to the login
screen when switching screens — which surfaced that the session token was never persisted;
it is now kept across reloads and tab restores, with a longer, auto-renewed rpcd session.

---

<div align="center">

<sub>Please keep it in mind — I'm just a Spaghetti developer who is having AI agents now to help. I'm just a curious tinker and reverse-engineering addict, who can't resist poking at anything to see what happens. 😄</sub>

</div>
