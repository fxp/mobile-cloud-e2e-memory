# ECS 直连 HTTPS

同一个公网 IP 的 443 端口接入三个服务。手机登录、授权和撤销使用根源地址，写入和规划分别使用 `/agents/agent-a` 和 `/agents/agent-b`。TLS 在 ECS 上的专用 Nginx 进程终止，后端服务继续监听原有回环端口。域名解析、Cloudflare Worker、隧道和 SSH 转发均不参与这条数据路径。ECS 的入口进程能够处理明文请求；A、B、主机 root 的信任边界沿用[systemd 部署说明](../systemd/README.md)。

## 签发和续期

1. 在移动云确认目标弹性网卡已绑定固定 EIP，并放通入站 TCP 80 和 443；保留原安全组。在 ECS 安装 Ubuntu 的 Nginx 和 Python venv。将 Certbot 5.4 或更新版本安装到独立目录 `/opt/memorykit-acme/venv`。现场使用版本 5.10.0。初次签发需要公网 80，443 供应用使用。用手机和外部证书机构分别验证实际网络可达性。
2. 创建 `/var/lib/memorykit-acme/.well-known/acme-challenge`，让 80 端口上的临时静态 HTTP 服务从 `/var/lib/memorykit-acme` 提供该路径。只在空闲的专用监听器上操作。先用独立的 staging 配置目录执行验证，成功后对正式 ACME 端点执行相同流程。以下命令在 ECS 上运行，`PUBLIC_IP` 为目标 EIP。

```sh
certbot=/opt/memorykit-acme/venv/bin/certbot
"$certbot" certonly --staging --config-dir /var/lib/memorykit-acme-staging/config \
  --work-dir /var/lib/memorykit-acme-staging/work --logs-dir /var/lib/memorykit-acme-staging/logs \
  --webroot -w /var/lib/memorykit-acme --required-profile shortlived \
  --cert-name memorykit-ip --ip-address "$PUBLIC_IP"
"$certbot" certonly --webroot -w /var/lib/memorykit-acme --required-profile shortlived \
  --cert-name memorykit-ip --ip-address "$PUBLIC_IP"
```

3. 创建不可登录的系统用户和组 `memorykit-https`。把本目录的 `nginx.conf` 安装到 `/etc/memorykit-https/nginx.conf`，把三个 systemd 文件安装到 `/etc/systemd/system/`。停止临时 80 监听器，再执行以下命令。systemd 按服务加载证书和私钥。成功续期时重新启动 HTTPS 服务以加载新证书。

```sh
systemctl daemon-reload
systemctl enable --now memorykit-https memorykit-cert-renew.timer
systemctl list-timers memorykit-cert-renew.timer
"$certbot" renew --cert-name memorykit-ip --dry-run
```

公网 IP 证书有效期约六天，定时器每日检查两次。确认需要持续提供 HTTP-01 路径，并监控续期结果。证书机构负责签发；应用流量与内容不经过证书机构。[Let's Encrypt IP 证书说明](https://letsencrypt.org/2026/03/11/shorter-certs-certbot)

## 切换及真机验收

在 Vault 的 systemd drop-in 中把 `MEMORYKIT_PUBLIC_ORIGIN` 设为新的 `https://<公网 IP>`，重新加载 systemd 并重启 Vault。管理机从可信配置读取同一地址，设置 `MEMORYKIT_PUBLIC_ORIGIN`。将绑定新地址的主 APK 和测试 APK 安装到测试手机。构建参数由部署方提供，用户依旧只需登录。切换来源后需重新登录。

```sh
(cd android && ./gradlew :app:assembleDebug :app:assembleDebugAndroidTest)
adb -s "$ANDROID_SERIAL" install -r android/app/build/outputs/apk/debug/app-debug.apk
adb -s "$ANDROID_SERIAL" install -r android/app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
```

通过管理通道只取回 ECS 的公开叶证书 `/etc/letsencrypt/live/memorykit-ip/cert.pem`。在停用旧专用隧道的验收窗口，从外网和手机各做一次带系统信任校验的 TLS 握手，比较服务端、管理机和 Android 观察到的叶证书。再用无出行授权的专用账号运行以下步骤，测试只生成合成偏好。对单独准备的测试终端使用 Android 原生登录界面，避免在共享日志记录凭据。

```sh
out=$(mktemp -d)
profile="$HOME/.memorykit-mobilecloud/profile"
python3 deploy/mobilecloud/https/verify-transport.py --origin "$MEMORYKIT_PUBLIC_ORIGIN" \
  --cert "$ECS_LEAF_PEM" --serial "$ANDROID_SERIAL"
python3 android/test-account.py --serial "$ANDROID_SERIAL" --url "$MEMORYKIT_PUBLIC_ORIGIN" \
  --profile "$profile" --out "$out/account"
python3 deploy/cloudflare/verify.py --backend standalone --url "$MEMORYKIT_PUBLIC_ORIGIN" \
  --profile "$profile" --out "$out/flow" --deployed-agents --direct-https \
  --serial "$ANDROID_SERIAL" --device-decisions direct
```

验收脚本名称沿用仓库已有路径。`--direct-https` 直接连接指定 IP 的三个 ECS 服务。验证 A 只写、B 只读，新会话召回，撤销后旧、新会话的首个请求均为 403。核对 SQLite 密文摘要与响应一致后，保留脱敏截图与日志。切换完成后停用旧专用隧道的自动启动，解绑该部署的三个旧 Worker 域名，再核对旧路径已经失效。
