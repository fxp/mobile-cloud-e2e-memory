# 手机号与设备自助登记验证报告

日期：2026-12-08（北京时间）。源代码分支：`feat/self-service-onboarding`，初始基于 `main@a00cf32`，随后整合 `main@dfb1673` 的 memorykit/2 schema 更新。本报告证据来自整合后及撤销竞争修正后的最后一次通过运行。

本轮已通过本机接口回归和努比亚 P0110 上的原生隔离全流程。短信及文本模型由独立测试 fixture 替代，后端在 Mac 回环端口运行，手机通过专用 USB 转发访问。本报告不代表真实短信发送成功或移动云新版本已验收。真实短信应用、签名及模板仍待登录移动云控制台核实；新功能未开启到生产，未合并 main。

## 实现结果

用户安装后无需填写 URL、配对密钥或等待管理员逐台登记。公开服务地址与登记公钥随构建分发，手机号验证码首次登录时创建用户并登记本机公钥；从助手发起操作即可调起 MemoryKit 批准类别权限。A 只能申请写入出行偏好，B 只能申请读取。首次许可后重复保存不弹出逐条许可。

生产代码没有固定验证码或读取测试收件箱的接口。现有配对模式仍保留，手机号模式通过独立环境开关启用。按用户隔离的 Vault 继续保存 Agent 加密信封，手机号索引使用服务器秘密 HMAC；APK 不携带短信凭据或后台配对秘密。

## 本轮检查

| 检查 | 结果与边界 |
| --- | --- |
| `npm run check`、`npm run test:local` | 通过；现有本机、移动云适配、MemoryKit、出行、云 Agent、独立 Vault 与自助登记回归均通过 |
| 新增安全套件 `npm run test:self-service` | 11 项通过；包括一次性 OTP、过期/限流、设备签名和重放、租户隔离、密文上下文绑定、立即设备撤销、并发签发撤销、并发授权变更撤销、登记信封篡改、跨安装会话拒绝和 memorykit/2 扩展信封大小兼容 |
| Android 构建 | 授权 App、writer、planner 的 debug 构建及隔离测试 instrumentation 构建通过；release 尚未签名分发 |
| 努比亚原生操作 | 完整通过，使用专用 `.selftest.localtest` 包；没有给 App 导入管理员配对文件 |
| 密文落盘 | 用户一两条记录、用户二零条，所有实际记录均为加密信封；持久化及 Agent 凭据库密文由接口测试另行覆盖 |
| 真实短信和移动云新用户全流程 | 尚未完成；不以测试短信或已有旧账号代替 |
| 生产开启与 main 合并 | 尚未执行，待真实云端验收通过 |

## 努比亚操作证据

手机为已授权的 P0110。测试使用 scrcpy 虚拟显示器、仅绑定回环的19794–19796端口，以及两个明确的合成号码。原有生产包、账号、Wi-Fi、主屏其他 App 和已有 USB 转发保持原状。成功运行后测试包及自己的转发已清理，fixture 也已停止。

| 顺序 | 原生操作 | 脱敏接口证据 |
| --- | --- | --- |
| 1 | 从游记手帐输入文字，自动调起 MemoryKit 登录；先提交错误验证码，再提交测试收件箱中的随机验证码 | `/v1/phone/challenges → 200`；verify `401 → 200` |
| 2 | 「写入出行偏好」默认未选，主动勾选后连接 A | Vault `/v1/enroll → 201`；A `/enroll → 201` |
| 3 | 自动回到 A 整理随记，点击两次保存，无第二次授权 | A `/compose → 200`；两次 `/journal → 201`，均为 fresh |
| 4 | 打开 B，首次批准读取，无需再次登录；生成行程 | B 登记201；`/plan → 200, fresh`，显示11:00出发 |
| 5 | 再次生成，关闭上次会话并建立新会话 | `/session/close → 200, resumed`；`/plan → 200, fresh`，仍召回11:00偏好 |
| 6 | 在手机关闭 B 读取，返回原会话，再新建会话 | `/plan → 403, resumed`；`/plan → 403, fresh` |
| 7 | 退出授权 App，登录第二个合成账号；B 重新连接当前账号 | 旧登记 `/plan → 401`；重新登记201；新账号 `/plan → 200, fresh`，默认09:00，无第一账号偏好 |
| 8 | 在「我的设备」移除当前设备，再回到 B | `/v1/devices/:id → 200`；B `/plan → 401, resumed`；原生界面提示重新连接 |

[完整脱敏收据](evidence/self-service-onboarding/evidence.json)只保留固定操作名、状态和会话模式；不含正文、验证码、令牌、真实手机号、设备序列号或用户 ID。[原生测试结果](evidence/self-service-onboarding/result.txt)、[APK SHA-256](evidence/self-service-onboarding/apk-digests.json)、[后端和测试源码 SHA-256](evidence/self-service-onboarding/source-sha256.json)与[相对步骤时间](evidence/self-service-onboarding/steps.json)用于复核本轮隔离运行。

### A 从文字整理随记

以下均为真实手机截图，内容及模型输出为合成测试数据。测试模型会把输入整理为固定示例文章，用来验证原生交互和数据路径，不用于评价生成质量。首日时间约束和记忆读取则经过实际 Agent/Vault 逻辑。

![A 已连接并整理随记](evidence/self-service-onboarding/writer-enrolled.png)

### B 在新会话自动召回

![新会话参考11点后出发的出行偏好](evidence/self-service-onboarding/new-session-recall.png)

### 撤销后已有会话拒绝读取

![撤销后偏好不可用](evidence/self-service-onboarding/old-session-denied.png)

### 第二个账号不能读取第一个账号的记忆

![第二账号无历史偏好，采用默认09点建议时间](evidence/self-service-onboarding/tenant-isolation.png)

其余截图：[输入](evidence/self-service-onboarding/start.png)、[两次保存后](evidence/self-service-onboarding/two-writes.png)、[首次召回](evidence/self-service-onboarding/first-recall.png)。登录及授权窗口的安全保护保持启用，不为录制关闭。最后设备移除后的尾帧未完整进入录屏，因此该步保留原生断言及401收据，不提供替代截图。未将带安全黑屏的私有录屏发布到产品页。

## 测试中修正的问题

- 回环隔离构建暴露出原生网络代码强制转换 `HttpsURLConnection`，无法使用测试 HTTP 回环。改用共同父类 `HttpURLConnection`；正常构建仍强制 HTTPS，USB 变体禁止构建 release。
- 原生自动化最初选择了「手机号」标签而非输入框，现限定可编辑节点。
- 设备移除后最后的界面断言曾读取停留的授权页面。测试现显式回到已有目标 Activity，并刷新辅助功能缓存；通过时同时有 B 的401收据与重新连接提示。保留失败运行在本机忽略目录，未把失败记录标作通过。
- 额外修正撤销与异步会话签发之间的竞争：完成读取会话返回后，再检查设备及登记状态，避免撤销期间产生可用的新会话。

## 真实云端验收待办

使用[操作手册](SELF-SERVICE-ONBOARDING.md#隔离复现与真实云端验收)按顺序执行。当前没有证据表明短信供应商应用、签名和模板已经就绪，已打开可使用手机号短信登录的移动云主站窗口，等待用户完成登录后继续核实。云资源 AccessKey 不能替代网页登录，也不能直接当作短信应用凭据。

获得真实通道后，部署同版本 Vault、A/B 和入口，启用自助登记；用未配对的生产 HTTPS 构建及可接收短信的新号码重复本报告的全部操作，去掉 USB 业务转发。报告再补真实短信会话、移动云版本、密文数据库检查、截图与401/403收据。通过真实全流程、CI 与脱敏检查后再合并 main。

MemoryKit 的正文加密、服务器/模型可见范围、同机 root 风险，以及撤销不能收回已经交付的正文，均见[安全边界](SELF-SERVICE-ONBOARDING.md#安全边界)。
