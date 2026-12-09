# FORK-PLAN — UnTangled × RoamWrt travel layer

> Fork of [bidhata/untangled](https://github.com/bidhata/untangled)
> (upstream `main` @ `6acc3c2`, v0.1.19, GPL-2.0-or-later), customized for
> travel routers — primary target **GL.iNet Slate AX (GL-AXT1800)** on stock
> OpenWrt 25.12.x. Decision record: `~/roamwrt/docs/architecture.md` ADR-008
> and `~/roamwrt/PROJECT-STATUS.md` D-10 (approved 2026-12-09).
>
> The RoamWrt rules of engagement (`~/roamwrt/AGENTS.md` §2 hard constraints)
> **remain binding** in this repo: no firmware flashing from code/tests, no
> unapproved writes to the physical AXT1800, no secrets in commits/logs, no
> CDN/external fetches, honest protection indicators only.

---

## Why fork (one paragraph)

UnTangled already is what RoamWrt was becoming — a static SPA beside LuCI
over native `/ubus` with rpcd session auth — but with far broader features
(network map, QoS, DDNS, mesh, dual-WAN, parental controls, firmware
upgrade, WoL) and **solved packaging** (signed opkg+apk feeds, in-UI update,
`PKGARCH:=all`). What it lacks is exactly what RoamWrt built and unit-tested:
Travelmate-based saved-uplink management, a validated WireGuard `.conf`
importer (with PreUp/PostUp rejection), the Connect/Protect kill-switch
state machine, verified-not-assumed protection status, and hotel-login mode.
Those live in framework-agnostic TypeScript and port cleanly.

## First-contact audit (2026-12-09)

| Area | Finding | Verdict |
|---|---|---|
| Build | Vite + Svelte 5, zero runtime deps, builds in ~1.6 s → 304 KB raw / 96 KB gz | ✅ healthy |
| Transport/auth | `/ubus` JSON-RPC, rpcd `session.login`, same as RoamWrt | ✅ identical architecture |
| `file.exec` ACL | Exact command strings only (init.d actions, `/sbin/reboot`, sysupgrade backup/restore) | ✅ matches our required pattern |
| `uci` ACL | **Wildcard `uci:["*"]` on read AND write** in the `untangled` group | ❌ violates AGENTS §2.3 — fix in UF-1 |
| Firmware | `rpc-sys.{upgrade_test,upgrade_start,upgrade_clean}` + `/tmp/firmware.img` write in the **default** group | ❌ must be split into an opt-in group; agents never invoke |
| Apply safety | `applyStaged` wrapper; `uci.apply{rollback:true}` available but also a rollback-less path and direct `commit` grant | ⚠️ align with RoamWrt's apply→confirm discipline for network-affecting configs |
| Wi-Fi client | "Extend Wi-Fi" (`src/lib/repeater.ts`): scan + join one upstream as routed client (`wwan`) | ⚠️ single-uplink only; no Travelmate, no saved-network priority list |
| VPN | `src/lib/vpn.ts`: form-based WG client/server, `route_allowed_ips:'1'`, zone wiring | ⚠️ no `.conf` import/parser, no kill-switch, no handshake-verified status |
| Readonly group | `untangled-readonly` exists (uci read limited to `system`) | ✅ useful precedent for scoped groups |

## What ports from `~/roamwrt` (frozen reference repo)

| RoamWrt module | Content | Port target |
|---|---|---|
| `frontend/src/api/wgparse.ts` + tests | WG `.conf` parser; **rejects Pre/Post hooks**; reports unsupported directives | `src/lib/` (framework-free) |
| `frontend/src/api/vpnctl.ts` + 37 tests | protect/disconnect/hotel-enter/exit op generators; firewall scope guard; `readVpnIntent` | `src/lib/` |
| `frontend/src/api/uplinks.ts` + `uci.ts` | Travelmate⇄wireless UCI join, saved-uplink CRUD/reorder, `UciTxn`/`applyWithRollback` | `src/lib/` (reconcile with their `applyStaged`) |
| `frontend/src/api/redact.ts` | Secret redaction for logs/diagnostics | `src/lib/` |
| `openwrt/rpcd/roamwrt.json` | Least-privilege ACL groups as the template for narrowing upstream's | `openwrt/files/.../acl.d/` |
| `tests/integration/*.mjs` | Live `/ubus` test harness (login, ACL confinement, byte-identical-on-exit) | `scripts/` or `tests/` here |
| `docs/rpc-capabilities.md`, `threat-model.md` | Verified ubus semantics on 25.12 (apply/rollback status codes, Travelmate schema, WG netifd options) | cite, don't duplicate |

Not ported: Vue components/stores/views, GL skin CSS (Svelte rewrite; revisit
styling in UF-4), Playwright screenshot rigs (recreate as needed).

## Phases

| # | Phase | Goal / exit criteria | Status |
|---|---|---|---|
| UF-0 | **Fork setup & audit** | Clone w/ `upstream` remote ✅ · build ✅ · ACL audit ✅ (table above) · run their mock/demo dev mode + `svelte-check` · read `openwrt/Makefile`, `docs/SECURITY.md`, mesh/check suites · map screen↔lib architecture | 🟡 in progress |
| UF-1 | **ACL hardening** | Replace `uci:["*"]` with explicit config lists per feature group; move `rpc-sys.upgrade_*` + firmware file writes to opt-in `untangled-firmware` group; re-verify every screen still works against the narrowed ACL (their check suite + our live harness); document delta vs upstream | ⬜ |
| UF-2 | **Port travel core (logic only)** | `wgparse`/`vpnctl`/`uplinks`/`redact` in `src/lib/` with their tests green under this repo's tooling; no UI yet; UCI txn discipline (apply{rollback}→verify→confirm) adopted for network/wireless/firewall writes | ⬜ |
| UF-3 | **Travel screens** | (a) Saved uplinks: extend "Extend Wi-Fi" into Travelmate-backed priority list (scan→join→save/toggle/reorder/forget, AP survival); (b) VPN: `.conf` import w/ validation + profile list; (c) **Protect**: kill-switch state machine behind the same staged-apply/observe/confirm protocol D-09 specified — **per-step user approval required on HW**; (d) hotel-login mode; (e) honest status (handshake + fw4 ruleset + route verified) | ⬜ |
| UF-4 | **AXT1800 fit & polish** | Verify radio naming/concurrent AP+STA flows on HW; no hardcoded `192.168.8.1`; optional GL-style theming pass; mobile nav audit | ⬜ |
| UF-5 | **Packaging & release** | Build our package via upstream's `openwrt/Makefile` flow (keep name `untangled` vs rename — **open sub-decision**); signed feed or raw `.apk`; install/uninstall clean on VM then HW; decide upstream relationship (PR travel features back vs diverge) | ⬜ |

## Environments

Same as `~/roamwrt/docs/dev-environment.md`:
- **Dev VM** `roamwrt-dev` via `-R 2222` (currently down) — safe for writes
  with revert discipline. Note VM has no Wi-Fi PHY; "Extend Wi-Fi"/Travelmate
  flows need the seeded synthetic config or real HW.
- **Slate AX** via `-R 2223` (currently down) — **`untangled-full` is already
  installed on it** (it set `redirect_https=1`), so UF-0 field-testing can
  start the moment the tunnel returns. Never modify without per-change
  approval + stated recovery path. Backups: `~/roamwrt/.local/slate-backup-*`.

## Open sub-decisions (user)

| ID | Question | Recommendation |
|---|---|---|
| UD-1 | Fork name: keep `untangled` (easy upstream sync, feed collision risk) vs rename (e.g. `untangled-travel`, `roamwrt`)? | Keep `untangled` package name until UF-5; decide at packaging time. |
| UD-2 | Git remote for the fork (GitHub fork under user's account?) | GitHub fork — enables upstreaming pieces (UF-5) and CI. |
| UD-3 | Track upstream (periodic merge) or hard-diverge? | Track: upstream is active (v0.1.19, Nov 2026) and beta-churning; our travel layer is additive, merge pain should be low. |
| UD-4 | Upstream the ACL hardening (UF-1) as a PR regardless of fork fate? | Yes — benefits everyone, shrinks our diff. |

## Session log

| Date | Session | Summary |
|---|---|---|
| 2026-12-09 | F#1 | Fork created (D-10). Clone @ `6acc3c2` v0.1.19, remote `upstream`, build verified, first-contact audit done (wildcard-uci + firmware-in-default-group flagged; file.exec scoping OK; no Travelmate/WG-import/kill-switch upstream). ADR-008 + FORK-PLAN written. No code changes yet; no router/VM touched. |
