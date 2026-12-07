#!/bin/sh
# Install locally over SSH: sh /tmp/XX-WRT-QWRT-wechat-hostnames-install.sh
set -eu

if [ "$(id -u)" != 0 ]; then
    echo 'Run this installer as root.' >&2
    exit 1
fi
if [ ! -x /etc/init.d/rpcd ] || ! /usr/bin/ucode -e 'import { readfile } from "fs";' >/dev/null 2>&1; then
    echo 'This helper requires rpcd, ucode and the ucode fs module.' >&2
    exit 1
fi

dir=/usr/libexec/rpcd
acldir=/usr/share/rpcd/acl.d
mkdir -p "$dir" "$acldir"
backend=$(mktemp "$dir/.xxwrt-wechat-hostnames.XXXXXX")
acl=''
trap 'rm -f "$backend"; [ -z "$acl" ] || rm -f "$acl"' EXIT
trap 'exit 1' HUP INT TERM
acl=$(mktemp "$acldir/.xxwrt-wechat-hostnames.XXXXXX")
cat > "$backend" <<'BACKEND'
#!/usr/bin/ucode
'use strict';
import { stat, lstat, readfile } from 'fs';

const installPath = '/etc/init.d/wechatpush';
const snapshotPath = '/tmp/wechatpush/devices.json';
const aliasPath = '/usr/share/wechatpush/api/device_aliases.list';
const macPattern = /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/;

function macKey(value) {
    if (type(value) != 'string')
        return null;
    const key = uc(trim(value));
    return match(key, macPattern) ? key : null;
}

function cleanName(value) {
    if (type(value) != 'string' || match(value, /[[:cntrl:]]/))
        return null;
    const name = trim(value);
    if (!length(name) || length(name) > 255 || macKey(name) ||
        index(['unknown', 'null', 'undefined', '--', '*', '未知'], lc(name)) >= 0)
        return null;
    return name;
}

function readBounded(path, limit) {
    const info = lstat(path);
    if (info?.type != 'file' || info.size > limit)
        return null;
    const data = readfile(path, limit + 1);
    return type(data) == 'string' && length(data) <= limit ? data : null;
}

if (ARGV[0] == 'list') {
    print('{"GetHostnames":{}}\n');
    exit(0);
}
if (ARGV[0] != 'call' || ARGV[1] != 'GetHostnames' || stat(installPath)?.type != 'file') {
    print('{"names":{}}\n');
    exit(0);
}

// Fixed file paths only; request data is not read or interpreted.
const snapshot = {};
const aliases = {};
const data = readBounded(snapshotPath, 524288);
if (data) {
    try {
        const rows = json(data)?.devices;
        if (type(rows) == 'array') {
            for (let row in slice(rows, 0, 1024)) {
                const key = macKey(row?.mac);
                const name = cleanName(row?.name) || cleanName(row?.hostname);
                if (key && name && !snapshot[key])
                    snapshot[key] = name;
            }
        }
    } catch (err) {
        // A malformed cache must not prevent manual MAC aliases from working.
    }
}

const manual = readBounded(aliasPath, 65536);
if (manual) {
    for (let line in split(manual, '\n')) {
        const fields = match(trim(line), /^([^[:space:]]+)[[:blank:]]+(.+)$/);
        const key = macKey(fields?.[1]);
        const name = cleanName(fields?.[2]);
        if (key && name && !aliases[key])
            aliases[key] = name;
    }
}

// Keep the RPC response small, and give explicit aliases priority.
const names = {};
let budget = 48 * 1024;
for (let source in [aliases, snapshot]) {
    for (let key in keys(source)) {
        if (names[key])
            continue;
        const name = source[key];
        const cost = length(sprintf('%J', name)) + length(key) + 5;
        if (cost <= budget) {
            names[key] = name;
            budget -= cost;
        }
    }
}
print(sprintf('%J', { names }), '\n');
BACKEND

cat > "$acl" <<'ACL'
{
  "xxwrt-wechat-hostnames": {
    "description": "Read only the WeChatPush MAC/name mapping for XX-WRT",
    "read": {
      "ubus": {
        "luci.xxwrt-wechat-hostnames": ["GetHostnames"]
      }
    }
  }
}
ACL

# Check the executable without reading any WeChatPush data.
chmod 0755 "$backend"
chmod 0644 "$acl"
[ "$("$backend" list)" = '{"GetHostnames":{}}' ]
mv -f "$backend" "$dir/luci.xxwrt-wechat-hostnames"
mv -f "$acl" "$acldir/xxwrt-wechat-hostnames.json"

if [ -f /etc/sysupgrade.conf ]; then
    for path in "$dir/luci.xxwrt-wechat-hostnames" "$acldir/xxwrt-wechat-hostnames.json"; do
        grep -qxF "$path" /etc/sysupgrade.conf || printf '%s\n' "$path" >> /etc/sysupgrade.conf
    done
fi
/etc/init.d/rpcd restart
printf '%s\n' 'Installed. Reconnect XX-WRT to refresh its RPC session.'
