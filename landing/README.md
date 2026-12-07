# MemoryKit 产品页

产品介绍和真实 Android 演示，公开入口为 https://memkit.xiaopingfeng.com/ 。独立 Cloudflare Worker 托管静态页面，记忆服务和 Agent 仍按原部署运行。页面无需登录，可播放约 106 秒（含八段各两秒的步骤说明）的文字输入、随记生成与行程实录，并跳转到首次授权、写入、召回和撤销环节。

## 本机预览

在仓库根目录运行下方命令。视频和封面存放在 landing/public/media，仓库仅保留它们的大小和 SHA-256 校验清单。现有发布媒体可从同源公开地址恢复，也可用本机已获准公开的实录准备新媒体。

```sh
curl --fail --location https://memkit.xiaopingfeng.com/media/travel-story.mp4 --output landing/public/media/travel-story.mp4
curl --fail --location https://memkit.xiaopingfeng.com/media/recall.jpg --output landing/public/media/recall.jpg
npx wrangler@4.169.1 dev --config landing/wrangler.jsonc
```

使用 Wrangler 预览视频，以验证分段读取。网页使用原生视频控件。视频分段路径由 worker.mjs 提供单区间、尾部区间和 HEAD 响应，以支持播放器拖动进度条与步骤按钮跳转。该处理面向这段约 4.8 MB 的短视频。

## 发布

需要可部署 Workers、配置该域名路由的 Cloudflare 登录。发布前核对媒体与 manifest.json 的 SHA-256 一致。

```sh
node --check landing/worker.mjs
node --check landing/public/script.js
npx wrangler@4.169.1 deploy --config landing/wrangler.jsonc --dry-run
npx wrangler@4.169.1 deploy --config landing/wrangler.jsonc
```

Worker 名称为 memkit-product，Custom Domain 为 memkit.xiaopingfeng.com。静态页面和视频均为公开内容。这里展示的录像只含合成出行偏好，页面不接收账号、记忆正文或 Agent 凭据。更换录像时需重新核对公开范围，准备对应封面，并更新媒体校验清单和页面上的时长与跳转时间。

产品特点包含手机号鉴权接入与云端密文模式的端到端加密说明。号码认证的适配接口、真实运营商服务的开通要求及录像使用配对账号的状态在页面就近说明，身份认证与记忆授权分别核验。

当前录像展示服务端约束首日不早于 11:00 出发的文字验收，时长和步骤跳转点按 media/manifest.json 更新。没有把语音作为本轮验收项。
