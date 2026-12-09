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
| Readonly group | `untangled-readonly` exists (uci read limited to `system`, deliberately excludes credential-bearing configs) | ✅ useful precedent for scoped groups |
| Types | `svelte-check` 0 errors / 0 warnings on `6acc3c2` | ✅ |
| Mock mode | `npm run dev` = mock by default (`mockUbus.ts`, tree-shaken from prod); `VITE_MOCK=false npm run dev` proxies a real router | ✅ matches our dev workflow; no prod-fallback risk (AGENTS §2.4) |
| Security docs | `docs/SECURITY.md` is thorough; wildcard `uci:["*"]` is a **deliberate** upstream stance ("same breadth as full LuCI"); rpcd exec matching (resolved binary + full cmdline) correctly understood | ⚠️ UF-1 = *narrow for the travel fork* + propose optional strict group upstream, not "fix a bug" |
| ACL testing | `scripts/acl-probe.sh` allow/deny probe vs real rootfs containers exists (not in CI) | ✅ extend for our scoped groups |
| Check suite | `scripts/test/run.sh`: builds, boots throwaway OpenWrt rootfs in docker (23.05 or 25.12), runs lib-over-/ubus + UI validation + UI regression (playwright-core) | ✅ runs on this host (docker + chromium set up 2026-12-09) |
| Packaging | One Makefile → 3 pkgs (`untangled`/`-full`/`-mesh`), `PKGARCH:=all`, no hard TLS-lib dep (runtime-detects `libustream-ssl.so`), `scripts/test/build-ipk.sh` local SDK build | ✅ Phase-5-grade already |

**UCI configs actually touched by upstream code** (basis for the UF-1 scoped
ACL; derived from `uciGet/Set/Add/Delete` call sites): `system network
wireless dhcp firewall uhttpd mwan3 upnpd ddns sqm openvpn minidlna ksmbd
samba4 adblock banip adguardhome` — travel fork adds `travelmate` + a fork
config for VPN intent. Write set is smaller than read set; UF-1 derives both
mechanically and proves them with an extended `acl-probe.sh`.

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
| UF-0 | **Fork setup & audit** | Clone w/ `upstream` remote ✅ · build ✅ · ACL audit ✅ (table above) · `svelte-check` 0/0 ✅ · mock mode understood ✅ · `SECURITY.md`/`Makefile`/check-suite reviewed ✅ · **full upstream suite green on OpenWrt 25.12.6 rootfs** (one flaky final UI check — logout-after-rpcd-restart — passed on immediate re-run) ✅ | ✅ **DONE** 2026-12-09 |
| UF-1 | **ACL narrowing (travel posture)** | `uci:["*"]` → explicit 19-config list (read+write; `rpcd`/`dropbear`/`luci` excluded); `rpc-sys.upgrade_*` + `/tmp/firmware.img` moved to opt-in `untangled-firmware` group; `SECURITY.md` updated; `acl-probe.sh` extended (mgmt-plane denials + firmware-role split + 2 portability fixes) → **65/65 PASS** on 25.12.6; full check suite re-run through the scoped `ut` login → **all lib/validation/UI checks PASS** (UI logout check is flaky upstream — fails ~50% at a 30 s click timeout after in-container rpcd restart on baseline ACL too, passes on re-run; candidate upstream fix) | ✅ **DONE** 2026-12-09 |
| UF-2 | **Port travel core (logic only)** | Done as `src/lib/travel/` (fully dependency-free: no zod — hand-rolled validators per upstream convention; no app-module imports): `types` `redact` `wgparse` `ucitxn` (UciTxn/applyWithRollback, injectable transport) `uplinks` (Travelmate join + encryption helpers) `wgprofiles` (WG import/delete staging, `twg` prefix) `vpnctl` (Protect/Disconnect/Hotel op generators, `ut_*` fw sections, `untangled` UCI config, scope guard). vitest added (`npm test`): **99/99**; `svelte-check` 0/0 (tests now in tsconfig); build byte-identical (layer tree-shakes until UI lands). Renames vs RoamWrt: `roamwrt`→`untangled` config, `rwg`→`twg`, `roam_*`→`ut_*` | ✅ **DONE** 2026-12-09 |
| UF-3 | **Travel screens** | **Core DONE on mock + container** (2026-12-09): GL-style `Internet` landing (4 source cards, repeater detail w/ SSID/band/IP/GW/DNS/BSSID/station-MAC, master toggle) + saved-networks editor (scan→prefill→save, priority arrows, toggle, forget) + `VPN Protection` screen (strict `.conf` import w/ live preview, Protect/Disconnect/Hotel sign-in, verification-based banner). New Travel nav group; `#internet` is the landing route. Stateful mock uci backend for dev. **Verified**: 18/18 playwright smoke on mock (`.local/travel-smoke.mjs`, shots in `.local/travel-shots/`) · **21/21 live travel checks on 25.12.6 rootfs through the scoped login** (now part of `run.sh`), incl. byte-identical config restore and the no-handshake→never-green honesty rule. **Remaining**: tethering/cellular cards are detect-only v1 (no driver-preflight action yet); no per-uplink "Modify" edit form; **HW validation blocked on UD-5 reflash — Protect on real HW still needs per-step user approval (D-09 protocol)** | 🟡 core done |
| UF-4 | **AXT1800 fit & polish** | Verify radio naming/concurrent AP+STA flows on HW; no hardcoded `192.168.8.1`; optional GL-style theming pass; mobile nav audit | ⬜ |
| UF-5 | **Packaging & release** | ✅ **DONE 2026-12-09** (HW install pending UD-5 only): release **v0.2.0** (9 assets, both package lines + snapshot); signing keys (privates = repo secrets, publics committed); **hosted signed feeds on GitHub Pages** with subscribe-and-install proven over the public internet on stock 25.12.6 (incl. -full's HTTPS redirect); uninstall clean (files+ACL removed, rpcd alive). Found along the way: rerunning a failed Pages job duplicates the `github-pages` artifact and bricks the deploy — always re-dispatch instead | ✅ **DONE** (HW install = UD-5) |

## Environments

Same as `~/roamwrt/docs/dev-environment.md`:
- **Dev VM** `roamwrt-dev` via `-R 2222` (currently down) — safe for writes
  with revert discipline. Note VM has no Wi-Fi PHY; "Extend Wi-Fi"/Travelmate
  flows need the seeded synthetic config or real HW.
- **Slate AX**: user **reflashed to GL.iNet stock firmware v4.8.5** (~2026-12-09)
  — roamwrt R-03 realized. Everything deployed in sessions #8b/#9 (travelmate,
  `/www/roam`, `untangled-full`, `roamwrt` login) is **gone**; config backups
  survive at `~/roamwrt/.local/slate-backup-*`. GL 4.x is OpenWrt-21.02-based
  (nginx + GL's own API; no `uhttpd-mod-ubus`/`rpcd-mod-luci` stack) → the fork
  **cannot run on it**. That's fine for now: the GL panel is our living UX
  reference (see `docs/TRAVEL-DESIGN.md` + `.local/GL-AXT1800-Admin-Panel.html`)
  and UF-0…UF-3 development runs on the VM + mock. **Before HW validation
  (late UF-3/UF-4) the router must go back to stock OpenWrt** (UD-5). Never
  modify without per-change approval + stated recovery path (U-Boot web
  recovery is the known-good path both directions).

## Open sub-decisions (user)

| ID | Question | Recommendation |
|---|---|---|
| UD-1 | Fork name | **DECIDED 2026-12-09: "UnTangled GL"**, packages `untangled-gl{,-full,-mesh}` with `PROVIDES`/`CONFLICTS` on the upstream names (feed-collision proof). Internal paths (`/www/untangled`, ACL filename, `untangled.mesh` object, uci config `untangled`) deliberately unchanged to keep upstream merges cheap. Builds clean (`0.2.0` ipks verified). |
| UD-2 | Git remote | **DECIDED: standalone GitHub repo** under user's account. **WAITING on user: repo URL + push auth** (fine-grained PAT or deploy key). |
| UD-3 | Track upstream (periodic merge) or hard-diverge? | Track: upstream is active and beta-churning; our travel layer is additive, merge pain should be low. |
| UD-4 | Upstream PRs | **APPROVED; prepared 2026-12-09**: branches `fix/getwan-uplink`, `fix/acl-probe-portability`, `fix/suite-deflake` (clean against upstream `main`) + `.local/upstream-patches/*.patch` and `RFC-strict-acl-profile.md` (issue text for the ACL profile — design conversation, not a drive-by patch). Submission needs the user's GitHub identity. |
| UD-5 | When to reflash the AXT1800 back to stock OpenWrt? | **Not yet.** Keep GL firmware as the UX reference while UF-0…UF-2 run on VM+mock; reflash (U-Boot web recovery, reversible) when UF-3 needs live radios. User's call on timing. |
| UD-6 | Repo visibility / feed hosting | **RESOLVED 2026-12-09: public.** Signed feeds live at `https://cyberdoug.github.io/untangled-gl/` (`stable`=ipk 23.05/24.10 · `apk`=25.12+ · `snapshot` best-effort · `keys/`), landing page carries subscribe instructions. **Proven end-to-end on a stock 25.12.6 router over the public internet**: published key → `apk update` (signature verified) → `apk add untangled-gl-full` → UI serves (307 = -full's HTTPS redirect working). Reminder: signing privates exist ONLY as repo secrets. |

## Session log

| Date | Session | Summary |
|---|---|---|
| 2026-12-09 | F#11 | **Public launch + upstreaming.** UD-6: repo public, Pages enabled (workflow source; tag+travel deploy policies via API), pages job restored with fork landing page (`site-index.html`); deploy flaked twice (Pages provisioning race, then the rerun-duplicates-artifact quirk) → clean re-dispatch succeeded. **Public-feed install proven end-to-end** on stock 25.12.6 (key+feed from cyberdoug.github.io, signature-verified, -full installs, HTTPS redirect live). Uninstall test clean. Upstream merge dry-run: upstream unmoved since fork point (nothing to test). **UD-4 executed from user's account**: PRs bidhata/untangled **#10** (getWan) **#11** (probe portability) **#12** (deflakes) + RFC issue **#13** (strict ACL profile). Remaining on the whole board: **UD-5 hardware session** + maintainer-response follow-ups. |
| 2026-12-09 | F#10 | **MAC policy + release v0.2.0.** (a) Per-network MAC policy (factory/random/custom) shipped: `randomMac()` locally-administered unicast, schema `macaddr`, glue writes lowercased + deletes on return-to-factory, form row w/ ↻ regenerate + honest hotel explanation; **travel-checks 25/25 live**, vitest 115/115. (b) Release CI adapted (25.12 leg, slot namespacing, fork notes, no Pages while private); caught + fixed the two-apk-legs filename collision (all-green run ≠ sound artifacts — snapshot now `-snapshot.apk`); keys generated, secrets set, publics committed; **v0.2.0 published (9 assets)** and the **signed feed verified installing on stock 25.12.6 with only our committed pubkey**. UD-6 opened (visibility/feed hosting; secrets-only privates noted). |
| 2026-12-09 | F#9 | **GL firmware study applied.** Dissected official 4.8.5 image (sha256-verified; tree untracked in `.local/gl-fw/`; findings in `docs/GL-BEHAVIOR.md`): confirmed OpenWrt 23.05-SNAPSHOT/TIP base, repeater model identical to travelmate/ours, found `mac_mode`+`mac_expire` MAC policy (sketched as UF-4 feature), `bare_mode` flagged as AP+STA HW-validation item. Two features shipped from the study: (a) walled pill links travelmate's **detected portal URL** (`net cp '<host>'`), canary fallback; (b) **driver preflight** on Tethering/Cellular cards — per-class readiness chips + one-tap bundle install via four exact-cmdline exec grants (probe proves allow + tamper-deny), `software.ts installedIndex()`, pure `travel/preflight` (+5 tests), stateful pkg mock. Gates: vitest **113/113** · check 0/0 · smoke **20/20** · travel-checks **24/24** live (preflight detects apk + 5 missing) · acl-gates green. |
| 2026-12-09 | F#8 | **Repo live + apk line + Modify.** UD-2 done: private repo `CyberDoug/untangled-gl` (default branch `travel`, three upstream-fix branches pushed); Makefile maintainer/URL stamped. Disk crunch resolved (user approved artex + reporting-engine teardown: 10 containers, 7 images, 8 volumes → 16 GB free). `.apk` line: `build-apk.sh` (25.12 SDK) → 3 apks, install-smoked on 25.12.6 rootfs (serve 200, `/ubus` login). `Modify` saved-network action end-to-end (sync of paired travelmate signature, blank-key-keeps-stored via `requireKey:false`). travel-checks grew the modify case and uncovered a seed artifact: heredoc wireless differs from libuci canonical form (leading newline) → first rpcd write shifted pre-write baselines (masked in full-suite runs by lib-checks writing first); seed now canonicalizes. **travel-checks 23/23 standalone on fresh 25.12.6**; vitest 108/108; svelte-check 0/0; smoke 18/18. |
| 2026-12-09 | F#7 | **Identity + upstreaming + HW prep (user back; decisions landed).** UD-1: renamed to **UnTangled GL** — Makefile packages `untangled-gl{,-full,-mesh}` w/ PROVIDES/CONFLICTS, fork maintainer field, UI wordmark/title, README fork banner; internal paths kept upstream-identical; **0.2.0 ipks build clean, control metadata verified**. UD-4: three upstream patch branches + format-patch files + strict-ACL RFC in `.local/upstream-patches/`. UD-5 prep: `docs/HW-RUNBOOK-AXT1800.md` (firmware-selector package list incl. tethering drivers + tailscale mgmt path, U-Boot recovery steps w/ wiki-verify caveat, first-boot script w/ scoped `gl` login, staged-Protect validation checklist, recovery paths). **Waiting on user**: GitHub repo URL + auth (UD-2), real maintainer contact for the Makefile. Next: `.apk` build for the 25.12 line, Modify-network form, driver preflight. |
| 2026-12-09 | F#6 | **Honest connectivity + packaging de-risk (late-night continuation).** (a) Topbar pill now travel-honest: folds travelmate's active netcheck into it — `Portal sign-in needed` (clickable → opens `http://neverssl.com` so the hotel portal can intercept on the user's device) vs `Internet online`; mock `?captive=1` simulates the walled state; root-caused the suite's logout flake for real (app's own poll auto-signs-out after rpcd restart via `denied()` — the test raced correct behavior; check now accepts both orders, **passed 2× consecutively**). (b) UF-5: `build-ipk.sh` builds our fork clean (3 ipks; narrowed ACL + travel grants verified inside the artifact); fresh 23.05 rootfs + real `opkg install` → `/untangled/` serves 200 + `/ubus` session login OK. (c) **Full suite green on the 23.05 line too** (lib SKIPs wifi per upstream design; travel checks 21/21 there as well). Dev server on tailnet `100.85.101.39:5199`. Commits `60e100e` `cd75b33` + deflake. |
| 2026-12-09 | F#5 | **UF-3 core: travel screens live end-to-end (overnight autonomous run).** Built: stateful mock-uci backend (GL-AXT1800 fixture); `travelmate.ts`/`travelvpn.ts` glue (all writes via applyWithRollback + fw scope guard, fw reads fail closed); `vpnstatus.ts` pure honest-status derivation (+8 tests); `Internet.svelte` (GL 4-card landing) + `TravelVpn.svelte`; Travel nav group, `#internet` default route. Fixed upstream `getWan()` preferring a down wired wan over the live default-route uplink (topbar said offline on repeater). ACL: +`uci changes` (UciTxn diff needs it — found live), travelmate exec/runtime-json/`/etc/config/untangled` write, `luci.wireguard` read; probe → **75/75** (travelmate denial via ACL gate — exec path answers Not found when the package is absent). New `travel-checks.cjs` in the suite: **21/21 on fresh 25.12.6 rootfs via scoped login** — tm CRUD byte-identical, WG import inert on disk, Protect kill-switch (`fw4 check` rc=0), honesty (no handshake→`connecting`, never green), hotel enter/exit, disconnect restore, delete cleanup. Suite deflaked (boot poll in router-boot; forced logout click — root-caused: status pill flap shifts the button). Full gate: vitest **107/107** · svelte-check 0/0 · build 113.76 KB gz · lib+validation+travel+UI checks all green · smoke 18/18. Mock dev server left at `127.0.0.1:5199` for review. Commits `31667e2`…`c6173ad`. |
| 2026-12-09 | F#4 | **UF-2 complete.** Travel core ported from `~/roamwrt` into `src/lib/travel/` with full test coverage re-ported (6 suites, 99 tests). Key adaptations: zod dropped (hand-rolled `safeParse`-shaped validators), ubus transport injected into `UciTxn` (`UbusCall`), `UbusError` matched structurally so the layer has zero app/browser imports, identity renames (`untangled` config / `twg` ifaces / `ut_*` firewall sections), default apply timeout 120 s to stay above upstream's 90 s confirm countdown. vitest@2 added as devDep + `npm test`; tests added to tsconfig so `npm run check` covers them. Gate: vitest 99/99 · svelte-check 0/0 · build byte-identical 96 KB gz. |
| 2026-12-09 | F#3 | **UF-0 complete + UF-1 complete.** Preflight-driver concept added to `TRAVEL-DESIGN.md`. Baseline: upstream suite green on 25.12.6 rootfs (docker enabled on this host; playwright chromium installed). UF-1: ACL narrowed (19-config explicit list, mgmt plane excluded), `untangled-firmware` opt-in group split out, `SECURITY.md` rewritten to match, probe extended + fixed (hardcoded `/root/bhuci` path → script-relative; login password via `ACL_PW`). Verification on 25.12.6: acl-probe **65/65**, lib/validation/UI checks **all PASS** through the scoped `ut` login (one pre-existing flaky logout check documented, fails on baseline too). Discovered: `run.sh` boot has a fixed 12 s grace → `http 000` abort on a loaded host; resumed manually, candidate fix = retry loop. Containers cleaned. |
| 2026-12-09 | F#2 | **Design anchor + HW state change.** User reports (a) AXT1800 reflashed to GL stock v4.8.5 (R-03 realized; prior deploys wiped; fork can't run on GL firmware — reflash deferred to UD-5); (b) fork must be optimized for GL travel-repeater UX, anchored on the GL Internet landing page (clone supplied → stashed untracked in `.local/`, verified token-free). Wrote `docs/TRAVEL-DESIGN.md` (card model, OpenWrt mapping, carry-over UX principles), reframed UF-3 around it, added UD-5. `.gitignore` +`.local/`. No code yet. |
| 2026-12-09 | F#1 | Fork created (D-10). Clone @ `6acc3c2` v0.1.19, remote `upstream`, build verified, first-contact audit done (wildcard-uci + firmware-in-default-group flagged; file.exec scoping OK; no Travelmate/WG-import/kill-switch upstream). ADR-008 + FORK-PLAN written. No code changes yet; no router/VM touched. |
