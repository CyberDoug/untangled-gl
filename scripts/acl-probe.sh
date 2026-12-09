#!/bin/sh
# usage: scripts/acl-probe.sh <running-openwrt-container>
# Probes the rpcd ACL in openwrt/files/usr/share/rpcd/acl.d/untangled.json against a real
# OpenWRT rootfs (docker run -d --privileged -e CMD_ENV=/sbin/init ghcr.io/openwrt/rootfs:x86_64-23.05.5).
# Installs the ACL + two test logins (ut=admin, ro=readonly), then calls ubus with the session id,
# which is exactly how rpcd enforces file/uci grants. Expects every UI command to be allowed and
# every escape attempt to be denied.
C=$1; fail=0
HERE=$(cd "$(dirname "$0")/.." && pwd)
docker cp "$HERE/openwrt/files/usr/share/rpcd/acl.d/untangled.json" $C:/usr/share/rpcd/acl.d/untangled.json
docker exec $C sh -c '
uci -q delete rpcd.ut; uci -q delete rpcd.ro; uci -q delete rpcd.fw
uci set rpcd.ut=login; uci set rpcd.ut.username=ut; uci set rpcd.ut.password="\$p\$root"; uci add_list rpcd.ut.read=untangled; uci add_list rpcd.ut.write=untangled
uci set rpcd.ro=login; uci set rpcd.ro.username=ro; uci set rpcd.ro.password="\$p\$root"; uci add_list rpcd.ro.read=untangled-readonly; uci add_list rpcd.ro.write=untangled-readonly
uci set rpcd.fw=login; uci set rpcd.fw.username=fw; uci set rpcd.fw.password="\$p\$root"; uci add_list rpcd.fw.read=untangled; uci add_list rpcd.fw.write=untangled; uci add_list rpcd.fw.read=untangled-firmware; uci add_list rpcd.fw.write=untangled-firmware
uci commit rpcd; /etc/init.d/rpcd restart; sleep 1
mkdir -p /etc/crontabs /etc/openvpn; echo "# untangled acl test" > /etc/crontabs/root' >/dev/null
rpc() { # rpc <sid> <obj> <method> <json-params>  -> runs inside the container; rpcd enforces the file ACL from ubus_rpc_session
  p=$(printf %s "$4" | sed "s/^{/{\"ubus_rpc_session\":\"$1\",/")
  docker exec $C ubus call "$2" "$3" "$p" 2>&1
}
login() { docker exec $C ubus call session login "{\"username\":\"$1\",\"password\":\"${ACL_PW:-}\"}" | python3 -I -c 'import json,sys; print(json.load(sys.stdin)["ubus_rpc_session"])'; }
reason() { # normalise the ubus CLI's failure wording across versions
  r=$(printf %s "$1" | grep -o "Command failed: .*" | head -1); r=${r#Command failed: }
  case "$r" in *"("*")") r=${r##*(}; r=${r%)};; esac; printf %s "$r"
}
expect() { # expect <ALLOW|DENY> <label> <sid> <obj> <method> <params>
  out=$(rpc "$3" "$4" "$5" "$6"); r=$(reason "$out")
  case "$1:$r" in
    "ALLOW:"|"ALLOW:Not found"|"ALLOW:Unknown error") echo "  PASS  $1  $2 ${r:+($r)}";;
    "DENY:Access denied"|"DENY:Permission denied") echo "  PASS  $1  $2";;
    *) echo "  FAIL  $1  $2 -> ${r:-exit 0: $(printf %s "$out" | tr -d '\n' | cut -c1-120)}"; fail=1;;
  esac
}
has() { docker exec $C sh -c "command -v $1 >/dev/null 2>&1"; }
# ubus-level object/method gate (what uhttpd-mod-ubus enforces before forwarding)
expect_ubus() { # expect_ubus <ALLOW|DENY> <sid> <obj> <method>
  r=$(docker exec $C ubus call session access "{\"ubus_rpc_session\":\"$2\",\"scope\":\"ubus\",\"object\":\"$3\",\"function\":\"$4\"}" | python3 -I -c 'import json,sys; print(json.load(sys.stdin)["access"])')
  case "$1:$r" in ALLOW:True|DENY:False) echo "  PASS  $1  ubus-gate $3.$4";; *) echo "  FAIL  $1  ubus-gate $3.$4 = $r"; fail=1;; esac
}
SID=$(login ut); RO=$(login ro); FW=$(login fw); echo "admin sid=$SID  readonly sid=$RO  firmware sid=$FW"
echo "[admin: things the UI does]"
expect ALLOW "exec /etc/init.d/cron restart"            $SID file exec '{"command":"/etc/init.d/cron","params":["restart"]}'
expect ALLOW "exec /etc/init.d/samba4 reload (absent -> NOT_FOUND ok)" $SID file exec '{"command":"/etc/init.d/samba4","params":["reload"]}'
expect ALLOW "uci revert (discard a failed save)"       $SID uci revert '{"config":"system"}'
expect ALLOW "read opkg custom feeds (self-update: is the feed set up?)" $SID file read '{"path":"/etc/opkg/customfeeds.conf"}'
has opkg && expect ALLOW "exec opkg list-upgradable (self-update)" $SID file exec '{"command":"opkg","params":["list-upgradable"]}'
expect ALLOW "exec bare sysupgrade -b (PATH lookup)"     $SID file exec '{"command":"sysupgrade","params":["-b","/tmp/untangled-backup.tar.gz"]}'
expect ALLOW "exec rm -f backup"                         $SID file exec '{"command":"rm","params":["-f","/tmp/untangled-backup.tar.gz"]}'
expect ALLOW "exec ping plugin with host target"         $SID file exec '{"command":"ping","params":["-c","3","-w","5","127.0.0.1"]}'
expect ALLOW "exec etherwake (absent -> NOT_FOUND ok)"   $SID file exec '{"command":"etherwake","params":["-i","br-lan","00:11:22:33:44:55"]}'
expect ALLOW "read /etc/crontabs/root"                   $SID file read '{"path":"/etc/crontabs/root"}'
expect ALLOW "read /proc/mounts"                         $SID file read '{"path":"/proc/mounts"}'
expect ALLOW "read /proc/stat"                           $SID file read '{"path":"/proc/stat"}'
expect ALLOW "write /etc/crontabs/root"                  $SID file write '{"path":"/etc/crontabs/root","data":"# untangled test\n","mode":384}'
expect ALLOW "write /etc/openvpn/x.ovpn"                 $SID file write '{"path":"/etc/openvpn/x.ovpn","data":"client\n","mode":384}'
expect ALLOW "uci get dhcp"                              $SID uci get '{"config":"dhcp"}'
expect ALLOW "uci get network"                           $SID uci get '{"config":"network"}'
echo "[admin: things an attacker would try]"
expect DENY  "exec /bin/sh -c id"                        $SID file exec '{"command":"/bin/sh","params":["-c","id"]}'
expect DENY  "exec sh via PATH"                          $SID file exec '{"command":"sh","params":["-c","id"]}'
expect DENY  "exec /etc/init.d/samba4 stop (not granted)"     $SID file exec '{"command":"/etc/init.d/samba4","params":["stop"]}'
expect DENY  "exec /etc/init.d/dropbear stop"            $SID file exec '{"command":"/etc/init.d/dropbear","params":["stop"]}'
expect DENY  "exec /sbin/sysupgrade -n /tmp/evil.bin"    $SID file exec '{"command":"sysupgrade","params":["-n","/tmp/evil.bin"]}'
expect DENY  "exec ping with flag-injection target"      $SID file exec '{"command":"ping","params":["-c","3","-w","5","-f"]}'
has apk  && expect DENY "exec apk add (not list)"        $SID file exec '{"command":"apk","params":["add","foo"]}'
has opkg && expect DENY "exec opkg upgrade of another package"  $SID file exec '{"command":"opkg","params":["upgrade","dropbear"]}'
has opkg && expect DENY "exec opkg upgrade with an extra package" $SID file exec '{"command":"opkg","params":["upgrade","untangled","dropbear"]}'
has opkg && expect DENY "exec opkg upgrade with an option"       $SID file exec '{"command":"opkg","params":["upgrade","untangled","--force-downgrade"]}'
has apk  && expect DENY "exec apk add --upgrade of another package" $SID file exec '{"command":"apk","params":["add","--upgrade","dropbear"]}'
has apk  && expect DENY "exec apk add --allow-untrusted"          $SID file exec '{"command":"apk","params":["add","--allow-untrusted","--upgrade","untangled"]}'
has opkg && expect DENY "exec opkg install (not list)"    $SID file exec '{"command":"opkg","params":["install","foo"]}'
has apk  && expect ALLOW "exec apk list --installed"      $SID file exec '{"command":"apk","params":["list","--installed"]}'
has opkg && expect ALLOW "exec opkg list-installed"       $SID file exec '{"command":"opkg","params":["list-installed"]}'
expect DENY  "exec /etc/init.d/../../bin/sh traversal"   $SID file exec '{"command":"/etc/init.d/../../bin/sh","params":["-c","id"]}'
expect DENY  "read /etc/shadow"                          $SID file read '{"path":"/etc/shadow"}'
expect DENY  "read /etc/config/wireless via file"        $SID file read '{"path":"/etc/config/wireless"}'
expect DENY  "read traversal /etc/crontabs/../shadow"    $SID file read '{"path":"/etc/crontabs/../shadow"}'
expect DENY  "write /etc/passwd"                         $SID file write '{"path":"/etc/passwd","data":"x"}'
expect DENY  "write /etc/openvpn/../rc.local"            $SID file write '{"path":"/etc/openvpn/../rc.local","data":"x"}'
expect DENY  "write /etc/openvpn/x.sh (not .ovpn)"       $SID file write '{"path":"/etc/openvpn/x.sh","data":"x"}'
expect DENY  "file list /"                               $SID file list '{"path":"/"}'
expect DENY  "file remove /etc/rc.local (outside grants)" $SID file remove '{"path":"/etc/rc.local"}'
echo "[admin: travel layer]"
expect ALLOW "exec /etc/init.d/travelmate restart (absent -> NOT_FOUND ok)" $SID file exec '{"command":"/etc/init.d/travelmate","params":["restart"]}'
# When travelmate isn't installed, rpcd answers Not found before the ACL
# verdict — probe the pure ACL gate instead (needs no binary).
cmdaccess() { docker exec $C ubus call session access "{\"ubus_rpc_session\":\"$1\",\"scope\":\"file\",\"object\":\"$2\",\"function\":\"exec\"}" | python3 -I -c 'import json,sys; print(json.load(sys.stdin)["access"])'; }
[ "$(cmdaccess $SID '/etc/init.d/travelmate restart')" = True ]  && echo "  PASS  ALLOW acl-gate: travelmate restart" || { echo "  FAIL  acl-gate denies travelmate restart"; fail=1; }
[ "$(cmdaccess $SID '/etc/init.d/travelmate stop')" = False ]    && echo "  PASS  DENY  acl-gate: travelmate stop" || { echo "  FAIL  acl-gate allows travelmate stop"; fail=1; }
[ "$(cmdaccess $SID '/usr/bin/apk add kmod-usb-net-rndis kmod-usb-net-cdc-ncm kmod-usb-net-ipheth usbmuxd libimobiledevice-utils')" = True ] && echo "  PASS  ALLOW acl-gate: tether driver bundle (apk)" || { echo "  FAIL  acl-gate denies tether bundle"; fail=1; }
[ "$(cmdaccess $SID '/bin/opkg install kmod-usb-net-rndis kmod-usb-net-cdc-ncm kmod-usb-net-ipheth usbmuxd libimobiledevice-utils')" = True ] && echo "  PASS  ALLOW acl-gate: tether driver bundle (opkg)" || { echo "  FAIL  acl-gate denies tether bundle (opkg)"; fail=1; }
[ "$(cmdaccess $SID '/usr/bin/apk add kmod-usb-net-rndis nmap')" = False ] && echo "  PASS  DENY  acl-gate: apk add with an extra package" || { echo "  FAIL  acl-gate allows arbitrary apk add"; fail=1; }
[ "$(cmdaccess $SID '/usr/bin/apk add uqmi kmod-usb-net-qmi-wwan umbim kmod-usb-net-cdc-mbim')" = True ] && echo "  PASS  ALLOW acl-gate: modem driver bundle (apk)" || { echo "  FAIL  acl-gate denies modem bundle"; fail=1; }
expect ALLOW "read travelmate runtime json (absent -> NOT_FOUND ok)" $SID file read '{"path":"/var/run/travelmate/trm_runtime.json"}'
expect ALLOW "write /etc/config/untangled (travel state bootstrap)" $SID file write '{"path":"/etc/config/untangled","data":"","append":true}'
expect DENY  "write /etc/config/untangled-evil (not the granted path)" $SID file write '{"path":"/etc/config/untangled-evil","data":"x"}'
expect ALLOW "uci get travelmate (absent -> NOT_FOUND ok)" $SID uci get '{"config":"travelmate"}'
expect ALLOW "uci get untangled" $SID uci get '{"config":"untangled"}'
expect_ubus ALLOW $SID luci.wireguard getWgInstances
expect_ubus DENY $RO luci.wireguard getWgInstances
echo "[admin: management-plane uci is excluded]"
expect DENY  "uci get rpcd (logins/ACL bindings)"        $SID uci get '{"config":"rpcd"}'
expect DENY  "uci set rpcd (grant self more access)"     $SID uci set '{"config":"rpcd","section":"@login[0]","values":{"username":"x"}}'
expect DENY  "uci get dropbear"                          $SID uci get '{"config":"dropbear"}'
expect DENY  "uci set dropbear (open SSH to wan)"        $SID uci set '{"config":"dropbear","section":"@dropbear[0]","values":{"Interface":"wan"}}'
expect DENY  "uci get luci"                              $SID uci get '{"config":"luci"}'
expect ALLOW "uci get wireless (granted config still works)" $SID uci get '{"config":"wireless"}'
echo "[cgi-io scopes]"
for q in '"cgi-io","upload","write"' '"cgi-io","download","read"' '"file","/tmp/untangled-backup.tar.gz","read"'; do
  set -- $(echo $q | tr -d '"' | tr ',' ' ')
  r=$(docker exec $C ubus call session access "{\"ubus_rpc_session\":\"$SID\",\"scope\":\"$1\",\"object\":\"$2\",\"function\":\"$3\"}" | python3 -I -c 'import json,sys; print(json.load(sys.stdin)["access"])')
  [ "$r" = True ] && echo "  PASS  access $1 $2 $3 = $r" || { echo "  FAIL  access $1 $2 $3 = $r"; fail=1; }
done
echo "[firmware role split]"
fwaccess() { docker exec $C ubus call session access "{\"ubus_rpc_session\":\"$1\",\"scope\":\"file\",\"object\":\"/tmp/firmware.img\",\"function\":\"write\"}" | python3 -I -c 'import json,sys; print(json.load(sys.stdin)["access"])'; }
[ "$(fwaccess $SID)" = False ] && echo "  PASS  DENY  admin: write /tmp/firmware.img (no firmware role)" || { echo "  FAIL  admin can stage firmware without the role"; fail=1; }
[ "$(fwaccess $FW)" = True ]  && echo "  PASS  ALLOW fw: write /tmp/firmware.img" || { echo "  FAIL  fw role cannot stage firmware"; fail=1; }
expect_ubus DENY $SID rpc-sys upgrade_start; expect_ubus ALLOW $FW rpc-sys upgrade_start; expect_ubus DENY $FW rpc-sys factory
echo "[ubus-level gates]"
expect_ubus ALLOW $SID hostapd.phy0-ap0 get_clients; expect_ubus ALLOW $RO hostapd.wlan1 get_clients; expect_ubus DENY $SID hostapd.phy0-ap0 del_client; expect_ubus ALLOW $SID file exec; expect_ubus DENY $SID rpc-sys factory; expect_ubus DENY $SID file list; expect_ubus DENY $SID file remove
expect_ubus DENY $RO file exec; expect_ubus DENY $RO uci set; expect_ubus ALLOW $RO log read
echo "[readonly]"
expect ALLOW "ro: system board"                          $RO system board '{}'
expect ALLOW "ro: uci get system"                        $RO uci get '{"config":"system"}'
expect DENY  "ro: uci get wireless (Wi-Fi keys)"         $RO uci get '{"config":"wireless"}'
expect DENY  "ro: uci get network (PPPoE/WG keys)"       $RO uci get '{"config":"network"}'
expect DENY  "ro: file exec"                             $RO file exec '{"command":"/etc/init.d/cron","params":["restart"]}'
expect DENY  "ro: file read crontab"                     $RO file read '{"path":"/etc/crontabs/root"}'
expect DENY  "ro: uci set"                               $RO uci set '{"config":"system","section":"@system[0]","values":{"hostname":"x"}}'
docker exec $C rm -f /etc/openvpn/x.ovpn /etc/config/untangled
[ $fail = 0 ] && echo "=== ALL ACL CHECKS PASSED on $C ===" || { echo "=== FAILURES on $C ==="; exit 1; }
