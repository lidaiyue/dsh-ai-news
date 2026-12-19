# dsh-ai-news

在 DSH 会话标题栏展示 Today for AI 的 AI 动态。标题栏卡片宽度固定，仅标题以较慢速度连续跑马灯滚动；每 45 秒轮播一条资讯，打开悬浮面板时标题仍继续滚动。悬浮面板采用 DSH 默认浮层样式，单栏先展示 Today for AI 的前 5 条“AI 全网热点榜”，再展示最新快讯。最新快讯只显示时间、标题和来源，不展示摘要正文。点击卡片或列表条目会在新标签页打开对应内容。

客户端每 15 分钟刷新一次，标签页重新变为可见且距离上次成功加载已超过 15 分钟时也会刷新。悬浮面板提供手动刷新。服务端读取 Today for AI 的服务端渲染信息流及 AI 全网热点榜，缓存 2 分钟；上游暂时不可用时保留上次成功的数据。

内容来源：[Today for AI 全部 AI 动态](https://todayforai.com/zh/news)，热点榜链接至 [AI 全网热点榜](https://todayforai.com/zh/hot)。插件解析页面中的标题、摘要、发布时间、原始来源及热点名次、热度和信源数。

![A DSH Web session](screenshots/ai-news.png)

## 安装

```sh
# 从 npm 安装
dsh plugin --profile web add @lidaiyue/dsh-ai-news

# 更新到最新版本
dsh plugin --profile web add @lidaiyue/dsh-ai-news@latest
```

装完重启 DSH Web。

## 本地接口

```text
GET /plugins/dsh-ai-news/status
GET /plugins/dsh-ai-news/status  (Header: x-dsh-ai-news-refresh: 1)  # 强制刷新 Today for AI
```

接口只接受 loopback Host/Origin 请求。响应提供 news、Today for AI 的 hotTopics、sourceStatus 和 updatedAt；外部链接会经过协议校验。
