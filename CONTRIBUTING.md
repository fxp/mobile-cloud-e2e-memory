# 参与开发

从仓库根目录运行以下命令。使用 Node.js 24 可以运行全部 Node 套件，包括依赖内置 SQLite 的独立 Vault 测试。

```sh
npm ci
npm run check
npm run test:local
```

`npm test` 保留 v1 登录、共享空间和加解密的快速回归。完整的本地套件还会运行号码认证模拟上游、MemoryKit、设备 Vault、云端 Agent 与独立 SQLite Vault 测试。GitHub Actions 使用相同的安装与测试命令。

## HTTP 与 Android 验收

要通过 HTTP 复核 v1，请在一个终端启动使用独立临时目录的本地服务：

```sh
DATA_DIR="$(mktemp -d)" AUTH_MODE=dev STORE=local DEV_OTP=123456 PORT=8787 npm start
```

在第二个终端运行以下命令。它们会在该实例创建合成记录并修改测试授权。可通过 `BASE_URL` 指向自己的临时 v1 实例。

```sh
npm run test:remote
npm run test:agent-decrypt
npm run test:memorykit:remote
```

Android 构建需要 JDK 17 或 21 和 Android SDK 35。以下域名仅用于构建检查。连接手机时，改为你部署的测试服务。[Android 手册](docs/ANDROID-APP.md)

```sh
cd android
./gradlew -PmemoryKitOrigin=https://memory.example.org assembleDebug :app:assembleDebugAndroidTest lintDebug
```

## 提交改动

- 沿用所在模块的代码风格。默认的本机存储路径仅使用 Node 内置模块，MySQL 适配器使用 `mysql2`。
- 修改权限判断、密钥派生、存储或 API 时，补充对应测试，并在 PR 中说明对既有会话、数据和客户端的影响。更新相关协议文档与变更日志。
- 示例、测试和问题报告使用合成数据。配对目录、会话、设备截图、云账号标识和个人记忆导出留在仓库外。
- 提交安全问题请使用私密渠道。[安全报告说明](SECURITY.md)
