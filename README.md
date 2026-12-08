# Mobile Cloud E2E Memory

[产品介绍与真机演示](https://memkit.xiaopingfeng.com/)

MemoryKit 让用户决定哪个 Agent 可以读写哪一类记忆。仓库提供 Web 和 Android 授权中心、Agent 接入示例，以及分别在设备和云端管理密钥的参考实现。用自带的两个出行助手就能试用授权、跨会话召回和撤销。

在 Android 手机上体验两款独立的 Agent App，可按[游记手帐与周末路书使用手册](android/travel-apps/README.md)安装和授权。

## 手机号登录与设备自助登记

新用户流程代码已加入可选的移动云自助登记模式：安装后验证手机号，设备自动登记，随后分别批准游记手帐写入、周末路书读取。无需用户填写 URL 或配对密钥。开启服务前必须配置真实短信应用；[部署与操作手册](docs/SELF-SERVICE-ONBOARDING.md)说明配置、信任边界和验收步骤，[验证报告](docs/SELF-SERVICE-ONBOARDING-REPORT.md)区分隔离测试与真实云端验收状态。

## 在本机试用

在项目根目录使用 Node.js 24 和 npm 运行：

```sh
npm ci
npm run memorykit:service
```

打开 [本机授权中心](http://127.0.0.1:8794/memorykit/)。首次启动时服务会生成账号，终端会显示 `owner-login.json` 的位置。默认数据目录是 `~/.memorykit`，可用 `MEMORYKIT_DIR` 指定其他目录。

1. 登录后打开「记忆类别 → 出行偏好」，给 Agent A 打开写入，给 Agent B 打开读取。
2. 保持服务运行，在第二个终端、同一仓库目录运行以下命令。A 写入合成偏好，B 在全新会话中规划行程。

   ```sh
   pair="${MEMORYKIT_DIR:-$HOME/.memorykit}/pairing/agents"
   MEMORYKIT_AGENT_KEY_FILE="$pair/agent-a.key" node examples/paired-travel.js remember "优先铁路"
   MEMORYKIT_AGENT_KEY_FILE="$pair/agent-b.key" node examples/paired-travel.js plan "周五去杭州"
   ```

3. B 的结果会包含「优先铁路」。在授权中心关闭 B 的读取，再运行同一条 `plan` 命令，B 将返回默认行程。撤销在下一次访问生效，Agent 先前保存的副本仍由它掌握。

## 选择运行方式

| 运行方式 | 谁能解密记忆正文 | 入口 |
| --- | --- | --- |
| 本机配对服务 | 本机 Node 服务及获准读取的 Agent | [Web 授权中心与容器部署](docs/MEMORYKIT-APP.md) |
| 云端密文服务 | A 加密写入，持有类别私钥的 B 解密。Vault 保存密文信封和授权元数据 | [Node 24 + SQLite](deploy/mobilecloud/README.md) · [Cloudflare Workers](docs/CLOUDFLARE.md) |
| macOS 出行 Vault | Mac 钥匙串持钥，设备完成加解密。远程 Agent C 可委托设备选择行程并收到回执 | [设备端演示](docs/TRAVEL-VAULT.md) · [云端 Agent 协议](docs/CLOUD-AGENT.md) |
| v1 手机号与共享空间 | Node 服务持有主密钥，登录后也可给获准的 Agent 发放空间密钥 | [架构与密钥层级](docs/ARCHITECTURE.md) · [v1 API](docs/V1.md) |

本机入门使用第一行的配对服务。v1 的固定验证码仅供本地开发。各模式的授权角色、可见元数据和信任边界见[安全说明](SECURITY.md)。

## 接入自己的 Agent

- 记忆类型、逐项读写授权和审计接口见 [MemoryKit 协议](docs/MEMORYKIT.md)。
- 记忆正文的来源、证据、有效时间与可选置信度使用 [`memorykit/2` schema](docs/MEMORY-SCHEMA-RESEARCH.md)，标注随正文加密。
- Android 端包含授权 App、客户端 SDK 和示例助手。构建时指定自己的 HTTPS 服务，用户可以在助手发起申请后逐项批准。[Android 构建](docs/ANDROID-APP.md) · [申请与回调](docs/AGENT-CONSENT.md)
- 独立 Vault 和云端 Agent 可分别部署。部署模板中的 `example.org` 地址需换成自己控制的域名。云端验收脚本会变更授权并清理合成记录，请使用专用测试实例。[部署手册](deploy/mobilecloud/README.md)

## 开发与验证

```sh
npm run check
npm run test:local
```

本地套件会启动临时服务，使用合成数据覆盖登录、授权、读写、会话撤销和 SQLite 重启恢复。远程 HTTP 测试、Android 构建和贡献流程见[贡献指南](CONTRIBUTING.md)。安全问题请按[安全报告说明](SECURITY.md)私下反馈。

仓库也提供用于 v1 接入和验收的 [OpenCode Skill](.opencode/skills/mobile-cloud-e2e-memory/SKILL.md)。

项目代码沿用 [MIT 许可证](LICENSE)。Android Gradle Wrapper 随附上游的[许可证](android/gradle/wrapper/LICENSE)和[声明](android/gradle/wrapper/NOTICE)。
