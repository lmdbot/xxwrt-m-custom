# XX-WRT Android：阿里云 Lucky 静态更新服务

GitHub Actions 构建、签名并发布正式版 APK 后，直接通过公网 IPv4 的 SSH 22 端口上传至阿里云轻量服务器。Lucky 的「Web 服务 → 文件服务」通过 HTTPS 提供下载。

- APP 首选版本接口：<https://update.12130812.xyz/version.json>
- APK 地址示例：<https://update.12130812.xyz/XX-WRT-Material-v2.0.21.apk>
- 备用：原 GitHub Releases API / 下载页面
- 只同步 `main` 分支正式版；预发布不上传到镜像
- 版本文件在 APK 上传完成后才会替换；确保每次更新都有完整安装包
- 配置 SSH 凭据之前，Actions 会跳过阿里云同步，不影响现有 GitHub 发布

## 1. 阿里云 Linux 一次性初始化

通过你目前的 SSH 密钥登录服务器，执行：

```bash
# 推荐为 GitHub Actions 建立独立账号，勿复用日常管理员密钥。
sudo useradd --create-home --shell /bin/bash xxwrt-updater
sudo install -d -o xxwrt-updater -g xxwrt-updater -m 755 /srv/app-updates
sudo install -d -o xxwrt-updater -g xxwrt-updater -m 700 /home/xxwrt-updater/.ssh
```

如果账号已存在，忽略 useradd 的「already exists」，继续创建目录。将**专用部署公钥**（不是私钥）作为单独一行写进：

`/home/xxwrt-updater/.ssh/authorized_keys`

然后运行：

```bash
sudo chown xxwrt-updater:xxwrt-updater /home/xxwrt-updater/.ssh/authorized_keys
sudo chmod 600 /home/xxwrt-updater/.ssh/authorized_keys
```

在你自己的 Windows 电脑生成一对独立密钥（PowerShell）：

```powershell
ssh-keygen -t ed25519 -f "$HOME\.ssh\xxwrt_update" -C "xxwrt-github-actions"
```

将 `xxwrt_update.pub` 的内容放入服务器的 `authorized_keys`；`xxwrt_update` 的私钥**只填写到 GitHub Actions Secret**，不要发到聊天、提交到仓库或放进 Release。

确认阿里云安全组和系统防火墙允许部署账号通过公网 TCP 22 连接 SSH。使用专用账号和密钥，保留服务器主机密钥校验。

## 2. Lucky 配置

1. DNS 管理中，将 `update.12130812.xyz` 的 A/AAAA 记录指向对应阿里云服务器公网地址。
2. 在 Lucky 已有的 HTTPS 443「Web 服务规则」中新增**子规则**，避免重复监听 443。
3. 前端域名：`update.12130812.xyz`；Web 服务类型：**文件服务**。
4. 文件服务目录：`/srv/app-updates`；启用 HTTPS，使用对应该子域名有效的证书（现有通配符证书可复用）。
5. 不开启 BasicAuth 或其他需登录才能访问的保护：APK 和 JSON 必须允许 APP 直接获取。
6. 若 Lucky 已配置国家/地区访问限制，确保预期使用 APP 的地区可以访问此更新域名。
7. 仅为此服务开放必要的 GET/HEAD 访问；不要让公网用户上传或修改文件。Web 预览模式若要跨域检查，需要响应 `Access-Control-Allow-Origin: *`。

参阅 [Lucky 官方 Web 服务与文件服务说明](https://lucky666.cn/docs/modules/web/)。

## 3. GitHub Actions 凭据

打开仓库 **Settings → Secrets and variables → Actions**，新增以下 **Repository secrets**：

| Secret | 内容 |
| --- | --- |
| `XXWRT_UPDATE_SSH_HOST` | 阿里云服务器公网 IPv4，兼容可解析到公网 IPv4 的原主机名 |
| `XXWRT_UPDATE_SSH_USER` | `xxwrt-updater`（如使用其他账号，需拥有目录写权限） |
| `XXWRT_UPDATE_SSH_PRIVATE_KEY` | 专用部署私钥的完整多行内容 |
| `XXWRT_UPDATE_SSH_KNOWN_HOSTS` | 经核对的服务器 SSH 主机公钥行（OpenSSH known_hosts 格式） |

发布、手动补同步和连通性测试统一使用 TCP **22**，不再读取旧端口变量。

### 获取和核对主机指纹

服务器上执行：

```bash
sudo ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub
```

在可信设备上将下面的主机名替换为部署目标的公网 IPv4，读取服务器的 SSH 公钥。

```bash
ssh-keyscan -p 22 -t ed25519 PUBLIC_IPV4
```

**核对主机公钥指纹与服务器控制台显示的指纹一致**，再将对应的 `known_hosts` 整行存入 `XXWRT_UPDATE_SSH_KNOWN_HOSTS`。上传时匹配公网 IP 或配置的主机名，找不到受信任的记录时停止连接。

## 4. 发布流程和回归

1. 保持 `ui/material-prototype/package.json` 版本号为三段数字（如 `2.0.21`）。
2. 新版本创建 `docs/releases/v2.0.21.md`，包含原有工作流要求的结构化变更类别。
3. 合并改动后，推送 `main`，正式 APK 经现有构建、测试和签名并发布到 GitHub。
4. 独立的 `mirror` 任务读取最新正式版，核对版本号及 GitHub 记录的 APK SHA-256，通过公网 SSH 22 上传至 `/srv/app-updates`。
5. 服务器校验 APK 和清单的 SHA-256 后，依次用 `mv` 发布 APK 和 `version.json`。Actions 随后从公网回读两个文件。公网检查受地域限制时可在允许的网络复核。
6. **自动保留最新 5 个正式 APK**：正式版同步完成后，运行 `.github/scripts/prune_mirror_apks.py`，按数字版本号排序并删除超出数量的旧 APK；`version.json`、其他类型文件和非规范命名 APK 不删除。
7. 手机在「关于 → 检查更新」查看更新来源是否显示「阿里云」，并测试 APK 下载。

验证：

```bash
curl -fsS https://update.12130812.xyz/version.json
curl -I "https://update.12130812.xyz/XX-WRT-Material-v2.0.21.apk"
```

返回的 JSON 含 `schemaVersion`、`version`、`tag`、`apkName`、`apkUrl`、`apkSize`、`sha256`、`releaseUrl` 和 `githubApkUrl`，并从 `docs/releases/vX.Y.Z.md` 将最新正式版 Markdown 变更日志放入 `releaseNotes` 字符串。保留 `schemaVersion:1`：旧版 `version.json` 缺少此可选字段时，APP 仅为该版本日志请求 GitHub 对应 tag 的 Release 内容，不影响正常检查更新或 APK 下载。

从 v2.0.23 起，Android APP 使用自有原生下载插件将 APK 流式写入应用私有缓存，并在下载后验证文件大小和 `sha256`，检查包名及版本号，然后通过 FileProvider 打开 Android 系统安装器。无需系统 DownloadManager 或公共下载目录，也无需存储权限；首次安装可能需要用户授予「安装未知应用」权限，且最终安装仍由用户确认。


### APK 保留策略

- **阿里云只保留最新 5 个规范命名的正式版 APK**，例如最新版本为 v2.0.25 时保留 v2.0.21 至 v2.0.25（假设每个版本均已发布）。
- 每次 `main` 发布新版本并成功上传 `version.json` 后执行清理；无需服务器定时任务，也不会在查询更新或下载时触发。
- 清理前会核对 `version.json` 指向的 APK 是否存在，并确认其属于最新 5 个版本。如果检查不通过，则拒绝删除任何 APK，以免造成下载链接失效。
- 不删除 `version.json`、其他项目文件或非规范名称的 APK。GitHub Releases 历史版本不受影响。

## 5. 故障处理

- 未配置任何 SSH 凭据时跳过镜像，只配置部分凭据时任务会报错。修复配置后可在 Actions → Sync latest stable APK to Aliyun → Run workflow 选择 main，补同步最新正式版，无需重新构建。修改该同步工作流或共用 SSH 脚本并合入 main 时也会触发补同步。
- SSH 连接失败时，请核对公网 IPv4、TCP 22、安全组、防火墙、部署公钥、主机密钥及 `/srv/app-updates` 写权限。可手动运行 Verify Aliyun Lucky update mirror 验证上传和下载，测试仅使用临时文件。
- 镜像同步失败时，GitHub Release 依然保留。APP 在镜像请求失败时尝试访问 GitHub，若镜像仍返回有效的旧清单则可能继续显示旧版本。
- 下载慢：检查云服务器实际公网出口带宽和下载流量计费/限额。
- APP 没检测到升级：必须把 Android 版本从旧版递增（例如 2.0.20 → 2.0.21），仅替换同版本 APK 不会显示为新版本。
- 正式版通知由阿里云服务器监测 `/srv/app-updates/version.json` 变化的脚本负责。GitHub Actions 已不再调用 Webhook，避免重复通知及因通知接口故障导致构建显示失败。
