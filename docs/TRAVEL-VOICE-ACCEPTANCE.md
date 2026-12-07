# 旅行随记与行程验收记录

2026-12-07，努比亚 P0110，Android 16，App 1.2。Agent A、B 和 Vault 运行在北京移动云。本轮按用户最新要求使用文字输入，不将语音作为验收项。手机通过 ZPQY 公网 Wi-Fi 直连 HTTPS，未使用 ADB reverse 或 SSH 转发业务流量。

## 出发时间修复

之前让模型自由编写整段时间表，会出现“偏好十一点以后出发，路线却安排十点出发”。现在模型只返回有序活动与预计分钟数，服务端读取明确钟点并构造首日时间表。当前需求优先于历史偏好。模型文本夹带钟点、时长非法或跨日溢出时，结果被拒绝；生成后仍再次核验 MemoryKit 读取权限。

已覆盖中文和数字钟点、半点、分钟、下午时间、当前需求覆盖历史偏好，以及冲突时刻、非法时长、日期溢出等回归用例。支持明确钟点；“午饭后”等模糊表达暂不转换成强制时间约束。后续交通耗时仍是估算，需要按实际车次调整。

## 努比亚完整文字复验

| 项目 | 结果 |
| --- | --- |
| 随记 | 文字输入真实 App，BigModel 生成可编辑标题和正文，保存并从本机列表打开 |
| A 只写 | 缺少权限时 403；手机批准写入后连续两次保存 201，只申请一次授权 |
| B 只读、新会话召回 | 首次批准读取后，连续两个独立新会话各返回 200；需求中没有重复输入交通偏好，页面显示实际召回的习惯 |
| 首日出发时刻 | 两份真实生成结果均显示“首日最早 11:00 出发（出行偏好）”，首段交通均为 11:00–12:30，后续首日活动时间不早于该时刻 |
| 手机撤销 | B 读取关闭后，已有会话和新会话下一次访问均为 403 |
| 生成期间撤销 | 本地阻塞生成测试验证返回前再次检查授权，撤销后的在途结果被拒绝 |
| 密文持久化 | 两条测试记录均为 RSA-OAEP-256+A256GCM 信封，仅导出算法、记录数和密文摘要 |
| 清理 | 两条测试记忆和本次出行授权已清理，ThirdSeat 恢复运行 |

真机 TravelFlow 返回 result=PASS；其余验证包括完整本地回归、双应用 Android Lint，以及三次实际模型结构化行程调用。首次尝试中有一次第二会话生成返回 503，未交付错误路线；该次缺少具体错误码，原因未定。已补充不含正文的固定错误码日志。后续完整复跑两次规划均成功，模型服务暂时不可用时仍需重试。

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

本轮约 90 秒原始剪辑，以及含八段各两秒步骤说明的约 106 秒版本、八张截图和脱敏回执均已保存。产品页展示更新后的文字实录，媒体摘要见 [校验清单](../landing/public/media/manifest.json)。录像使用独立 Android 显示区，只呈现三个产品的真实界面；步骤说明置于界面片段之间。

## 正文处理边界

待整理文字、需求及获准偏好发送给用户同意接入的 BigModel 标准 API，本次显式配置 glm-4-flash-250414。模型服务方和获准 Agent 是正文处理端点；Vault 仅持久保存类别记忆密文信封。手机与 Agent 的请求、响应另有应用层加密。凭据通过 SSH 标准输入和 systemd LoadCredential 配置，不在 APK、源码、回执或录像里。

原有离线口述能力及历史语音文件测试保留，完整真人近距离口述尚未验收。本轮全部使用文字，没有把语音测试计入 PASS。

使用、安装和复跑方法见 [Android 手册](../android/travel-apps/README.md)。
