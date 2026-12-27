#!/bin/sh
# Install once as root on the MAIN OpenWrt router, never on the AP.
set -eu
backend=/usr/libexec/rpcd/luci.xxwrt-ap
acl=/usr/share/rpcd/acl.d/xxwrt-ap.json
[ "$(id -u)" = 0 ] && [ -x /etc/init.d/rpcd ] || { echo '请在主路由上以 root 运行，需要 rpcd'; exit 1; }
if [ "${1:-}" = uninstall ]; then
  rm -f "$backend" "$acl"
  /etc/init.d/rpcd restart
  exit
fi
for tool in dbclient jsonfilter ubus hexdump sha256sum dd grep; do
  command -v "$tool" >/dev/null || { echo "主路由缺少 $tool"; exit 1; }
done
[ -r /proc/sys/kernel/random/uuid ] || exit 1
mkdir -p /usr/libexec/rpcd /usr/share/rpcd/acl.d
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cat > "$tmp/ap" <<'BACKEND'
#!/bin/sh
umask 077
case "$1" in
  list) echo '{"info":{},"start":{"ip":"","password":"","pin":""},"read":{"ticket":"","page":0}}'; exit;;
  call) ;;
  *) exit 1;;
esac
fail() { printf '{"error":"%s"}\n' "$1"; exit 0; }
payload=$(cat)
[ "$2" != info ] || { echo '{"version":1}'; exit 0; }
field() { printf '%s' "$payload" | jsonfilter -e "@.$1" 2>/dev/null; }
owner=$(field ubus_rpc_session | sha256sum) || fail STORAGE
valid_ip() {
  case "$1" in ''|*[!0-9.]*|.*|*.|*..*) return 1;; esac
  local IFS=.
  set -- $1
  [ "$#" = 4 ] || return 1
  for octet do
    case "$octet" in 0?*|????*) return 1;; esac
    [ "$octet" -le 255 ] || return 1
  done
  [ "$1" = 10 ] || { [ "$1" = 192 ] && [ "$2" = 168 ]; } ||
    { [ "$1" = 172 ] && [ "$2" -ge 16 ] && [ "$2" -le 31 ]; }
}
collect() {
  export HOME="$dir"
  cd "$dir" || exit 1
  if [ -n "$pin" ]; then
    printf '%s\n' "$pin" > .ssh/known_hosts || exit 1
    set -- -o StrictHostKeyChecking=yes
  else
    set -- -y
  fi
  sample=$(cat <<'AP_READ'
seen=" "
for path in wl0 wl1 wl13 wl16 wl17 /sys/class/net/wl* /sys/class/net/ath* /sys/class/net/ra* /sys/class/net/phy*; do
  i=${path##*/}
  case "$i" in wl5|*[!a-zA-Z0-9_.-]*) continue;; esac
  case "$seen" in *" $i "*) continue;; esac
  seen="$seen$i "
  info=$(iwinfo "$i" info 2>/dev/null) || info=""
  printf '\n===IF:%s===\n%s\n===ASSOC===\n' "$i" "$info"
  iwinfo "$i" assoclist 2>/dev/null && printf '\n===OK===\n'
done
printf '\n===TRAFFIC===\n'
ubus -S call trafficd hw 2>/dev/null || ubus call trafficd hw 2>/dev/null || :
AP_READ
)
  # Keep credentials out of both temporary files and process arguments.
  ulimit -f 2048
  DROPBEAR_PASSWORD="$password" dbclient -T -I 8 "$@" "root@$ip" "$sample" > sample 2>err &
  pid=$!
  unset password
  ( sleep 16; kill -KILL "$pid" ) &
  timer=$!
  wait "$pid"
  rc=$?
  kill "$timer" 2>/dev/null
  if [ "$rc" != 0 ]; then
    if grep -Eiq 'host key mismatch|key unknown|not accepted|identification has changed|bad entry|key has changed' err; then
      echo KEY
    elif grep -Eiq 'no matching|no match for|no common|algorithm negotiation' err; then
      echo ALGO
    elif grep -Eiq 'refused|unreachable|no route|timed out|timeout|connect failed' err; then
      echo CONNECT
    elif grep -Eiq 'password|auth fail|exited before auth|exited during auth|permission denied|no auth' err; then
      echo AUTH
    elif grep -Eiq "remote closed the connection" err; then
      echo CLOSED
    else
      echo "SSH $rc"
    fi
  elif [ ! -s .ssh/known_hosts ]; then
    echo NOPIN
  else
    head -n 1 .ssh/known_hosts
    cat sample
  fi > tmp && mv tmp result
  rm -f sample err
}
case "$2" in
  start)
    ip=$(field ip)
    valid_ip "$ip" || fail IP
    pin=$(field pin)
    if [ -n "$pin" ]; then
      [ "${pin%% *}" = "$ip" ] && [ "${#pin}" -le 8300 ] || fail PIN
      case "$pin" in *[!a-zA-Z0-9_.@/+=\ -]*) fail PIN;; esac
      printf '%s\n' "$pin" | grep -Eq '^[0-9.]+ [a-zA-Z0-9_.@+-]+ [A-Za-z0-9+/=]{30,}$' || fail PIN
    fi
    password=$(field password)
    unset payload
    [ -n "$password" ] && [ "${#password}" -le 1024 ] || fail PASSWORD
    ticket=$(cat /proc/sys/kernel/random/uuid) || fail STORAGE
    dir=/tmp/xxwrt-ap-$ticket
    mkdir "$dir" || fail STORAGE
    ( sleep 60; rm -rf "$dir" ) </dev/null >/dev/null 2>&1 &
    mkdir "$dir/.ssh" && echo "$owner" > "$dir/owner" || fail STORAGE
    ( collect ) </dev/null >/dev/null 2>&1 &
    printf '{"ticket":"%s"}\n' "$ticket"
    ;;
  read)
    ticket=$(field ticket)
    page=$(field page)
    case "$ticket" in ''|*[!a-f0-9-]*) fail INVALID;; esac
    case "$page" in 0|[1-9]|[1-9][0-9]|1[0-2][0-9]) ;; *) fail INVALID;; esac
    dir=/tmp/xxwrt-ap-$ticket
    [ "${#ticket}" = 36 ] && [ -d "$dir" ] && [ "$(cat "$dir/owner")" = "$owner" ] || fail EXPIRED
    [ -f "$dir/result" ] || { echo '{"wait":true}'; exit; }
    size=$(wc -c < "$dir/result") || fail EXPIRED
    printf '{"size":%d,"hex":"' "$size"
    dd if="$dir/result" bs=8192 skip="$page" count=1 2>/dev/null | hexdump -v -e '1/1 "%02x"'
    echo '"}'
    ;;
  *) fail INVALID;;
esac
BACKEND
cat > "$tmp/acl" <<'ACL'
{
  "xxwrt-ap": {
    "description": "Collect wireless stations from a private AP via SSH",
    "write": {"ubus": {"luci.xxwrt-ap": ["info", "start", "read"]}}
  }
}
ACL
sh -n "$tmp/ap"
chmod 0755 "$tmp/ap"
chmod 0644 "$tmp/acl"
mv "$tmp/ap" "$backend"
mv "$tmp/acl" "$acl"
/etc/init.d/rpcd restart
ubus -t 10 wait_for luci.xxwrt-ap
ubus call luci.xxwrt-ap info '{}'
echo '安装完成，请在 XX-WRT 中重新登录主路由。'
