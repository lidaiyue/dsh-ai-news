# dsh-ai-news

在 DSH 会话标题栏展示 Today for AI 的 AI 动态。标题栏卡片宽度固定，标题慢速跑马灯滚动，每 45 秒轮播一条。悬浮面板先列前 10 条「AI 全网热点榜」（序号与单行标题），再列最新 8 条快讯（时间与单行标题），分类、热度、来源等信息在悬停提示中展示；点击卡片或条目在新标签页打开。

客户端每 15 分钟刷新，页面重新可见且距上次成功超过 15 分钟时也会刷新，悬浮面板可手动刷新。服务端读取 Today for AI 的渲染信息流与热点榜，缓存 2 分钟，上游不可用时保留上次数据。

内容来源：[Today for AI](https://todayforai.com/zh/news)、[AI 全网热点榜](https://todayforai.com/zh/hot)。

![dsh-ai-news 界面预览](./docs/preview.png)

## 安装

```sh
dsh plugin --profile web add @lidaiyue/dsh-ai-news            # 安装
dsh plugin --profile web add @lidaiyue/dsh-ai-news@latest     # 更新
```

装完重启 DSH Web。

## 接口

```text
GET /plugins/dsh-ai-news/status
GET /plugins/dsh-ai-news/status   (Header: x-dsh-ai-news-refresh: 1 强制刷新)
```

仅接受 loopback Host/Origin 请求。响应提供 `news`、`hotTopics`、`sourceStatus`、`updatedAt`，外部链接经过协议校验。

## License

[MIT](LICENSE)
