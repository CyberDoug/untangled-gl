# GL.iNet 4.8.5 firmware — behavioral study (AXT1800)

> Source: the official `axt1800-4.8.5_release1` image from GL's firmware API
> (sha256-verified), unsquashed to `.local/gl-fw/rootfs/` (untracked — the
> extracted tree contains GL-proprietary code and MUST NOT be committed or
> copied into this repo; this document records *behavior*, clean-room style,
> as design input for the travel fork).

## 1. Anatomy

- Base: **OpenWrt 23.05-SNAPSHOT**, target `ipq60xx/generic` (TIP/ucentral
  lineage — not plain upstream), busybox overridden.
- Web stack: **nginx + oui-httpd** with their own JSON-RPC under
  `/usr/lib/oui-httpd/rpc/*` — handlers are **compiled Lua 5.1 bytecode**
  (strings survive, logic doesn't). The Vue SPA lives in `/www`; the
  **i18n JSON files are a complete feature catalog** (one file per screen:
  internet, repeater, multiwan, vpndashboard, …, ~505 strings on the
  internet screen alone).
- The interesting travel logic is split: orchestration in **plain shell**
  (`/etc/init.d/*`, `/lib/functions/gl_util.sh` — readable) and the roaming
  brain in `/usr/sbin/gl-repeater` — **Lua 5.4 bytecode** run under the `eco`
  event loop (closed in practice).

## 2. Repeater (their travelmate-equivalent) — `gl-repeater`

- Config `repeater.main`: `auto=1`, `switch_interval=30`, `level=6` (log).
- Service start forces **every `mode=sta` wifi-iface to `disabled=1`** and
  lets the daemon enable the winner — *exactly* travelmate's model (and
  ours). Independent confirmation the design is right.
- String-visible behaviors worth matching or testing against on HW:
  - `switch_to_new` + `switch_interval` — periodic re-evaluation/roam
    between saved networks (travelmate equivalent: `trm_timeout` cycles).
  - `should_use_cache_for_scan` / `cached` — scan results are cached;
    the UI's "Switch Network" list doesn't re-scan every open.
  - **`enter_bare_mode` / `exit_bare_mode`** — a special state presumably
    stripping the AP while associating (the AP-follows-STA-channel problem
    on AP+STA radios). Travelmate handles this differently (keeps AP, eats
    the channel switch). **HW validation item:** watch what our join does to
    the AP on the AXT1800 and whether we need a bare-mode-like dance.
  - `auto_portal` — portal handling is integrated into the roam daemon, not
    bolted on.

## 3. MAC policy (feature we lack — design input)

- Per WAN-ish device: UCI `mac_mode` on `network` sections with values seen
  `'r'` (random) and `'c'` (clone), plus **`mac_expire`** — a TTL after
  which the MAC reverts; factory MAC restored from
  `/proc/gl-hw-info/device_mac` (`gl_util.sh` reset path deletes
  `mac_mode`/`mac_expire` and re-sets `macaddr`).
- The repeater daemon itself has `generate_random_macaddr` — fresh random
  MAC per joined network is a first-class operation.
- **Fork design sketch (UF-4 candidate):** per saved uplink, a MAC policy
  `factory | random | clone(<mac>)` writing `wireless.<sta>.macaddr`,
  with optional expiry handled at re-join (travelmate restarts give us a
  natural hook). Hotel rationale: per-MAC portal grants and per-MAC billing.

## 4. Captive portal UX

- i18n confirms the flow: an inline "Portal Authentication Required /
  can't access the internet via this hotspot, click {portal} to continue"
  affordance on the **Internet page**, with the detected portal URL as the
  link target.
- Matches what we built (honest pill + canary link). Enhancement path:
  travelmate's runtime JSON can expose the *detected* portal URI — link that
  instead of the generic neverssl canary when available.

## 5. Tethering

- `/etc/init.d/gl_tethering` is 42 lines of readable shell; "Detect
  Tethering Device" is a user-triggered probe in their UI. Our
  detect-on-load + preflight-drivers plan covers the same ground; their
  split (explicit *detect* button) is worth copying for slow USB phones.

## 6. First-setup portal (out of scope, but cute)

- `gl-portal` + a `wifidog-ng` kernel module redirect every client to the
  setup wizard until `oui-httpd.main.inited=1`. We don't need it; noted for
  completeness.

## 7. What this study does NOT change

- Their RPC/session model (nginx + oui) is irrelevant to us — we stay on
  uhttpd `/ubus` + rpcd ACLs, which is the whole point of the fork.
- No code, assets, or strings from the image are to be imported. UI strings
  quoted above are minimal references for interoperability/UX study.
