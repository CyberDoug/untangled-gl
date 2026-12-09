# Travel fork — "Internet" landing page design (GL.iNet reference)

> Source: user-supplied clone of the GL.iNet **GL-AXT1800 Admin Panel v4.8.5**
> Internet page, stashed (untracked) at `.local/GL-AXT1800-Admin-Panel.html`.
> The raw clone contains the user's real uplink SSID/BSSID — do **not** commit
> it; this spec is the committable extraction. Verified free of tokens/secrets.
>
> This is the page the user explicitly wants the fork to be anchored on:
> GL.iNet travel routers are *internet repeaters first*, and their panel makes
> "where is my internet coming from?" the home screen. Upstream UnTangled is
> organised for a consumer router with a fixed WAN; this fork reorganises
> around the travel use case.

## 1. What the GL page does (observed)

Default landing screen = **Internet**. Top summary strip: device model,
WLAN client count, LAN client count, feature chips (**AdGuard · IPv6 · Tor**)
that reflect optional services.

Below it, **four internet-source cards shown as peers**, each either *active*
(rich detail) or *empty* (one-line guidance + setup action):

| Card | Active state shows | Empty state copy | Actions |
|---|---|---|---|
| **Repeater** (was active in clone) | SSID (`MarriottBonvoy`) + band chip (`5G`), IP, Gateway, DNS, BSSID, **MAC (randomized/cloned)** | — | **Disable · Switch Network · Modify** |
| **Ethernet** (WAN) | IP/gateway details | "No cable detected." | — |
| **Tethering** | iface details | "No Tethering device found, Plug in your smartphone or USB Modem to start." | — |
| **Cellular** | modem details | "No Modem device found. Plug in your USB modem to start." | **Pre-Set Up** |

Nav (for orientation, not necessarily to copy): Internet · Wireless ·
Clients · Cloud Services · VPN · Applications · Network · System.
Theme switch (Default/Classic/Dark), language picker.

**UX principles to carry over:**
1. Internet *sources* are first-class peers on the home screen; Repeater is
   not buried in a settings page.
2. Active source gets full connection detail inline, including the STA MAC
   (GL randomizes/clones it for captive-portal purposes — surfacing it is
   deliberate, hotels bill by MAC).
3. Empty states teach ("plug in your phone"), never error.
4. "Switch Network" (scan → pick → join) is one tap from home.

## 2. Mapping to stock OpenWrt (fork implementation)

| GL card | OpenWrt mechanism | Fork source |
|---|---|---|
| Repeater | **Travelmate** STA uplinks (saved networks w/ priority — strictly better than GL's single-network Switch) | Port of roamwrt `uplinks.ts` + its 35-check live test; absorbs/replaces upstream `repeater.ts` "Extend Wi-Fi" |
| Ethernet | `network.interface.wan` status + `network.device` carrier detect | upstream `wan.ts` (exists) |
| Tethering | USB `rndis`/`cdc_ether`/`ncm` iface (hotplug detect; kmods may be absent → "install …" degrade card, upstream's existing pattern) | new, thin |
| Cellular | ModemManager/`uqmi` via USB (AXT1800 has no internal modem) | new, detect-only v1 ("Pre-Set Up" = install card) |
| Chips | AdGuard detect (upstream has it) · IPv6 state · Tor **out of scope v1** | mostly exists |
| MAC shown on Repeater | `wireless.<sta>.macaddr` (clone/randomize) — candidate feature, useful for hotel captive portals | later (UF-4 candidate) |

Multi-source priority/failover: upstream already has a `mwan3` Dual-WAN
screen; evaluate whether Repeater/Ethernet/Tethering priority rides on
Travelmate ordering (wireless-only) + mwan3 (cross-media) or stays manual v1.

## 2.1 Tethering/Cellular: the driver bootstrap problem

Kernel modules can only be installed while the router *already has* internet,
and must match the running build. GL firmware sidesteps this by preinstalling
every tethering/modem driver; stock OpenWrt does not. Travel-router-specific
answer (beyond upstream's per-card "install …" degrade pattern):

1. **Travel preflight** — a one-tap "prepare for travel" action (surfaced on
   the Internet page and/or first-run) that installs the driver bundle while
   on good Wi-Fi: `kmod-usb-net-rndis`, `kmod-usb-net-cdc-ncm` (Android),
   `kmod-usb-net-ipheth` + `usbmuxd` + `libimobiledevice-utils` (iPhone),
   and optionally `uqmi`/`umbim`/`modemmanager` + `kmod-usb-net-qmi-wwan`
   etc. (USB modems). Show installed/missing state per bundle.
2. **Image baking** — document (and script, UF-5) an imagebuilder/firmware-
   selector package list for the GL-AXT1800 so the sysupgrade image ships
   with the drivers; preflight then shows all-green out of the box.

Empty-state copy should distinguish "no device plugged in" (GL's wording)
from "drivers not installed" (our extra state GL never has).

Test reality: USB tethering/cellular cannot be exercised on the dev VM —
detect/install flows are built against mock fixtures and verified on the
AXT1800 once it returns to stock OpenWrt (UD-5).

## 3. Palette note

The clone's CSS is Element-Plus + Tailwind-gray based (`#409eff` accent,
`#111827`/`#6b7280` grays). Exact GL token extraction can be done later from
the `.local` copy; roamwrt's GL skin measurements
(`~/roamwrt/docs/design-reference.md`) also still apply. Functional parity
first (UF-3), pixel skin second (UF-4).
