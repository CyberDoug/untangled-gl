# Hardware runbook — GL-AXT1800 (Slate AX) back to stock OpenWrt

> User-executed. Prepared 2026-12-09 (fork session F#7). Current device state:
> GL.iNet stock firmware **4.8.5** (reflashed ~2026-12-09). This runbook gets
> it onto stock OpenWrt with every package the travel UI needs baked in, plus
> a management path from the dev host. **Nothing here is destructive beyond
> the reflash itself, and the reflash is reversible** (GL publishes uboot
> images; the same recovery flashes either direction).

## 0. Before you start

- You have done this exact flash before (sessions #8b–#9 ran stock 25.12.6),
  so the dance is familiar. **Re-verify the current steps against the OpenWrt
  device page for GL.iNet GL-AXT1800 before flashing** — recovery image
  formats occasionally change between releases; don't trust this file over
  the wiki.
- Note down anything you still want from the GL firmware (saved Wi-Fi
  passwords, cloud settings). Config backups from the *previous* stock-OpenWrt
  era are on the dev host at `~/roamwrt/.local/slate-backup-*.tar.gz`.
- Wire your laptop to a **LAN port** for the whole procedure.

## 1. Build the image (firmware selector — 5 minutes)

Use https://firmware-selector.openwrt.org → search “GL.iNet GL-AXT1800”,
pick the current stable release, open **Customize installed packages** and
*add* to the defaults:

```
uhttpd uhttpd-mod-ubus rpcd rpcd-mod-file rpcd-mod-luci rpcd-mod-iwinfo
rpcd-mod-rpcsys cgi-io px5g etherwake
travelmate kmod-wireguard wireguard-tools luci-proto-wireguard
kmod-usb-net-rndis kmod-usb-net-cdc-ncm kmod-usb-net-ipheth usbmuxd libimobiledevice-utils
tailscale
```

Notes:
- Line 1: everything `untangled-gl-full` depends on (so the package installs
  offline later).
- Line 3: USB tethering preflight — Android (rndis/ncm) + iPhone (ipheth).
  Optional extra for USB modems: `uqmi kmod-usb-net-qmi-wwan umbim kmod-usb-net-cdc-mbim`.
- Line 4: `tailscale` is the management path from the dev host (EC2) — no
  more reverse-tunnel-through-the-sleeping-Mac. ~15 MB; the AXT1800's flash
  is fine with it. Skip if you prefer the SSH tunnel.
- Download **both** images: `...-squashfs-factory.ubi` (for U-Boot recovery)
  and `...-squashfs-sysupgrade.bin` (for later upgrades).

## 2. Flash via GL's U-Boot recovery (reversible both ways)

1. Power off. Hold **Reset**, apply power, keep holding until the LED pattern
   signals recovery mode (check the wiki/device page for the current pattern),
   release.
2. Set your wired laptop to a static IP in `192.168.1.0/24` (e.g.
   `192.168.1.2`), browse to **http://192.168.1.1**.
3. Upload the **factory `.ubi`** image. Wait for it to flash + reboot fully
   (several minutes; don't power-cycle).
4. Router comes up at `192.168.1.1` as stock OpenWrt, LAN only, no password —
   set the root password immediately (LuCI or `ssh root@192.168.1.1`).

**Going back to GL firmware later:** same recovery, upload GL's own
`openwrt-axt1800-...img` from their download site.

## 3. First-boot setup (10 minutes, wired)

```sh
# a) give it internet once (pick one):
#    - plug the home cable into the WAN port, or
#    - join your Wi-Fi as a client quickly via LuCI (Network → Wireless → Scan)

# b) management path (if tailscale was baked in):
tailscale up --ssh                 # authenticate with your tailnet
# note the router's 100.x address — the dev host reaches it directly from now on

# c) install the travel UI (copy the built package from the dev host):
#    opkg image lines (23.05/24.10):
opkg install /tmp/untangled-gl_*.ipk /tmp/untangled-gl-full_*.ipk
#    apk image lines (25.12+): use the .apk artifacts instead
apk add --allow-untrusted /tmp/untangled-gl-*.apk   # until our feed is signed

# d) dedicated scoped login for the UI (least-privilege; root stays for LuCI):
uci batch <<'EOF'
set rpcd.gl=login
set rpcd.gl.username='gl'
set rpcd.gl.password='$p$gl'
add_list rpcd.gl.read='untangled'
add_list rpcd.gl.write='untangled'
EOF
uci commit rpcd && passwd gl && /etc/init.d/rpcd restart
```

Open `http://192.168.1.1/untangled/` → sign in as `gl`.

## 4. Validation session (do this with me, wired)

In order, stop at any failure:
1. Repeater: scan → save your phone hotspot + home Wi-Fi → priorities →
   watch travelmate roam; topbar pill honest throughout.
2. Captive-portal drill: hotspot with a portal (or simulate) → pill goes
   *Portal sign-in needed* → canary link → sign in → *online*.
3. Tethering card: plug the phone in, allow tethering, card goes active.
4. WG import of a real profile (keys never leave the router; rotate the
   profile afterwards if we capture logs).
5. **Protect — staged protocol (old D-09):** first engagement runs with the
   rollback timer and NO confirm: observe `wg show`, routes and the nft
   ruleset during the 90 s window, let it auto-revert. Only after that looks
   right do we confirm one. Then: kill-switch pull-test (drop the uplink,
   verify LAN traffic is blocked, not leaking), DNS/IPv6 leak checks, hotel
   window enter/exit under protection.

## 5. Recovery paths (memorize before, not during)

- UI misbehaves → LuCI untouched at `/cgi-bin/luci`, SSH untouched.
- Network change goes wrong → every UI write runs with a rollback timer; if
  the UI can't confirm, the router reverts itself (~2 min worst case).
- Totally wedged → U-Boot recovery (step 2) reflashes either firmware.
