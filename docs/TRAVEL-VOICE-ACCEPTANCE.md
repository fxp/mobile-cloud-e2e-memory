# 口述随记与智能行程验收记录

2026-12-07，努比亚 P0110，Android 16。两款 App 为 1.2，Agent A、B 与 Vault 运行在北京移动云。手机通过已保存的公网 Wi-Fi 直接访问 HTTPS，测试未使用 ADB reverse 或 SSH 转发业务流量。

## 已实现

「游记手帐」支持本机中文口述、可编辑转写、BigModel 生成标题和随记、本机文章列表及系统分享。保存时仅从用户原始片段提取明确习惯；模型润色后的句子不直接成为长期记忆。

「周末路书」支持自由描述目的地、天数、同行人和要求，读取获准的出行记忆后生成路线，并支持分享、更新当前会话或新建会话。普通保存和规划无需重复申请权限，缺少权限时调起 MemoryKit。

使用方法、构建安装与模型配置见 [Android 手册](../android/travel-apps/README.md)。

## 验证结果

| 项目 | 证据与结果 |
| --- | --- |
| 离线语音识别 | 在手机运行与正式 App 相同的模型加载器，识别合成中文 PCM 样本，返回完整旅行片段；有同音错误，可编辑 |
| 麦克风入口 | 能开始和结束采集；自动外放回采仅得到短句，完整真人近距离口述尚未验收 |
| 随记生成与本机保存 | 将上述实际识别文本输入真实 App，模型生成可编辑文章，保存后可从随记列表打开 |
| A 只写 | 第一次保存缺少权限返回 403；在手机批准写入后连续两次写入返回 201，仅申请一次授权 |
| B 只读、新会话召回 | 批准读取后，两次独立新会话均返回 200；业务需求没有再次输入交通偏好，页面显示实际召回的习惯 |
| 路线质量 | 模型确实接收偏好，但本轮仍安排早于“十一点以后出发”的交通；偏好遵从质量未通过，不能把链路成功视为路线质量合格 |
| 手机撤销 | 关闭 B 读取后，已有会话及新会话下一次访问均返回 403 |
| 生成期间撤销 | 本地测试用阻塞生成模拟撤销，模型返回后再次核验授权并拒绝交付结果 |
| 加密持久化 | 两条测试记录均为 RSA-OAEP-256+A256GCM 信封，脱敏检查仅导出算法、记录数及密文摘要 |
| 清理与恢复 | 删除两条合成测试记忆并关闭本次出行授权；恢复测试期间音量并重新打开 ThirdSeat |

## 脱敏业务回执

```text
agent-a mobile /compose 200 fresh
agent-a mobile /journal 403 fresh
agent-a mobile /authorize 201 fresh
agent-a mobile /journal 201 fresh
agent-a mobile /journal 201 fresh
agent-b mobile /plan 403 fresh
agent-b mobile /authorize 201 fresh
agent-b mobile /plan 200 fresh
agent-b mobile /session/close 200 resumed
agent-b mobile /plan 200 fresh
agent-b mobile /plan 403 resumed
agent-b mobile /session/close 200 resumed
agent-b mobile /plan 403 fresh
```

本地完整回归、Android 双应用构建和 Lint 通过。真机 `TravelFlow` 返回 `result=PASS`，覆盖上述业务链路；完整真人口述和生成路线质量不包含在该 PASS 内。

## 正文处理边界

原始音频在手机进程内识别，App 不保存录音、不上传音频。待整理文字、需求及获准偏好发送给用户同意接入的 BigModel 标准 API，本次显式配置 `glm-4-flash-250414`。模型服务方和获准 Agent 都是正文处理端点；Vault 仅持久保存类别记忆的密文信封。手机到 Agent 的请求和响应另有应用层加密。

凭据通过 SSH 标准输入与 systemd LoadCredential 配置，不在 APK、源码或回执里。录像使用独立 Android 显示区，只呈现三个产品自身界面，无遮挡层。约 103 秒业务实录、六张关键截图、安装包和详细使用报告保存在管理员本机交付目录，原始设备捕获和模型文件不进入 Git。
