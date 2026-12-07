# XX-WRT 路由器侧辅助脚本

## 微信推送主机名辅助接口

此功能可选，仅用于让 XX-WRT v3.0.44 或更新版本显示微信推送中已有的设备名。不安装辅助接口或微信推送时，App 继续使用 QWRT 的设备名。辅助接口不会安装、启动或改动微信推送。

1. 下载当前发布版本中的 [安装脚本](./XX-WRT-QWRT-wechat-hostnames-install.sh)，复制到路由器的 `/tmp`。
2. 在路由器上以 root 执行 `sh /tmp/XX-WRT-QWRT-wechat-hostnames-install.sh`。要求已安装 `rpcd`、`ucode` 和 `ucode-mod-fs`。安装会重启 rpcd，原有 LuCI / XX-WRT 会话可能需要重新登录。
3. 重新连接 XX-WRT 并刷新设备页。可在路由器本机用 `ubus call luci.xxwrt-wechat-hostnames GetHostnames` 确认接口；不要公开分享包含设备名和 MAC 的输出。

接口只在确认微信推送已安装后读取本机文件，输出仅包含 MAC → 名称映射，不上传原始快照、IP 或其他设备状态。仅当 MAC 匹配时，App 才会用映射补充 QWRT 已发现设备的名称；不会增加设备或改变状态。自定义受限 rpcd 账号需授予 `xxwrt-wechat-hostnames` 只读角色，无需文件读取权限。

卸载时删除 `/usr/libexec/rpcd/luci.xxwrt-wechat-hostnames` 和 `/usr/share/rpcd/acl.d/xxwrt-wechat-hostnames.json`，从 `/etc/sysupgrade.conf` 移除这两条路径（如存在），然后重启 rpcd。
