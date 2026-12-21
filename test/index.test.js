import test from "node:test";
import assert from "node:assert/strict";
import {
  createNewsStore,
  parseClockTimestamp,
  parseTodayForAi,
  parseTodayHotBoard,
  parseTodayHotTopics,
  safeLink,
  statusHandler,
  wantsRefresh,
} from "../lib/index.js";
import { connectionVerdict, loopbackRequest } from "../lib/request-trust.js";

const SAMPLE_HTML = `
<html>
  <body>
    <section>
      <h2>24h AI 热点聚焦</h2>
      <article class="group/radar">
        <span>1</span>
        <a href="/zh/hot/1">DeepSeek 发布新版本 &amp; 开源权重</a>
        <span>模型</span>
        <span>🔥 98</span>
        <span>12 个信源</span>
      </article>
    </section>
    <div>12月1日</div>
    <ul>
      <li id="feed-card-abc">
        <time>14:30</time>
        <article>
          <header>
            <div>
              <span>T1</span>
              <span>OpenAI</span>
              <span>大模型</span>
              <span>92 分</span>
            </div>
          </header>
          <h3><a href="/zh/news/abc">测试快讯标题</a></h3>
          <p>导语</p>
          <p>完整摘要内容</p>
        </article>
      </li>
    </ul>
  </body>
</html>
`;

test("parseTodayForAi parses news and hot topics from HTML", () => {
  const result = parseTodayForAi(SAMPLE_HTML);
  assert.equal(result.news.length, 1);
  assert.equal(result.news[0].id, "todayforai:abc");
  assert.equal(result.news[0].title, "测试快讯标题");
  assert.equal(result.news[0].subtitle, "完整摘要内容");
  assert.equal(result.news[0].sourceName, "OpenAI");
  assert.equal(result.news[0].category, "大模型");
  assert.equal(result.news[0].tier, "T1");
  assert.equal(result.news[0].score, 92);
  assert.equal(result.news[0].url, "https://todayforai.com/zh/news/abc");

  assert.equal(result.hotTopics.length, 1);
  assert.equal(result.hotTopics[0].rank, 1);
  assert.equal(result.hotTopics[0].title, "DeepSeek 发布新版本 & 开源权重");
  assert.equal(result.hotTopics[0].heat, 98);
  assert.equal(result.hotTopics[0].sourceCount, 12);
});

test("parseTodayHotTopics returns empty array when heading missing", () => {
  assert.deepEqual(parseTodayHotTopics("<html></html>"), []);
});

test("parseTodayHotTopics parses current /zh/news radar anchor list", () => {
  const html = `
    <section aria-labelledby="news-hot-radar">
      <div>
        <h2 id="news-hot-radar">24h AI 热点聚焦</h2>
        <a href="/zh/hot"><span>完整榜单</span></a>
      </div>
      <ol>
        <li>
          <a class="group/radar grid" href="/zh/story/story-a22b6f19-e13">
            <span aria-hidden="true">01</span>
            <div class="min-w-0">
              <span>OpenAI 公开 12 篇手稿 &amp; 形式化证明</span>
              <div>
                <span>基座大模型</span>
                <span>5 个信源</span>
              </div>
            </div>
            <span><span>34</span>热度</span>
          </a>
        </li>
      </ol>
    </section>
  `;
  const topics = parseTodayHotTopics(html);
  assert.equal(topics.length, 1);
  assert.deepEqual(topics[0], {
    id: "todayforai-hot:/zh/story/story-a22b6f19-e13",
    rank: 1,
    title: "OpenAI 公开 12 篇手稿 & 形式化证明",
    category: "基座大模型",
    heat: 34,
    sourceCount: 5,
    url: "https://todayforai.com/zh/story/story-a22b6f19-e13",
  });
});

test("parseTodayForAi parses Next.js RSC flight payload", () => {
  const payload = "5:[\"$\",\"div\",null,{\"children\":[\"$\",\"$L14\",null,{"
    + "\"items\":[{\"id\":\"art-1\",\"url\":\"https://www.ithome.com/1.htm\",\"source_name\":\"IT之家\",\"source_tier\":\"T2\",\"title\":\"快讯标题\",\"summary_zh\":\"摘要内容\",\"category\":\"llm\",\"score\":72,\"published_at\":\"2026-12-16T20:49:32+08:00\"}],"
    + "\"total\":1,\"totalPages\":1,\"page\":1,\"locale\":\"zh\","
    + "\"radar\":[{\"id\":4000,\"public_id\":\"story-abc\",\"rank\":1,\"title\":\"热点标题\",\"category\":\"agent\",\"heat\":57.4,\"source_count\":6}]"
    + "}]}]\n";
  const html = `<html><body><script>self.__next_f.push([1,${JSON.stringify(payload)}])</script></body></html>`;
  const result = parseTodayForAi(html);
  assert.equal(result.news.length, 1);
  assert.equal(result.news[0].id, "todayforai:art-1");
  assert.equal(result.news[0].title, "快讯标题");
  assert.equal(result.news[0].sourceName, "IT之家");
  assert.equal(result.news[0].tier, "T2");
  assert.equal(result.news[0].score, 72);
  assert.equal(result.news[0].publishedAt, "20:49");
  assert.equal(result.news[0].publishedAtDate, "12月16日");
  assert.equal(result.news[0].category, "大模型");
  assert.equal(result.news[0].url, "https://www.ithome.com/1.htm");

  assert.equal(result.hotTopics.length, 1);
  assert.deepEqual(result.hotTopics[0], {
    id: "todayforai-hot:/zh/story/story-abc",
    rank: 1,
    title: "热点标题",
    category: "智能体",
    heat: 57.4,
    sourceCount: 6,
    url: "https://todayforai.com/zh/story/story-abc",
  });
});

test("parseTodayHotBoard parses /zh/hot AI 全网热点榜 top cards and ranked rows", () => {
  const html = `
    <html>
      <body>
        <main>
          <h1>AI 全网热点榜</h1>
          <section>
            <article>
              <div>
                <span class="hub-kicker font-extrabold text-[var(--rank-1)]">NO.<!-- -->01</span>
                <span>爆</span>
              </div>
              <h2><a href="/zh/story/story-1">头号热点标题</a></h2>
              <div>
                <span>24h 热度走向</span>
                <span class="font-mono text-base font-extrabold text-[var(--foreground)]">34</span>
              </div>
              <div><span>5<!-- --> <!-- -->信源深度追踪</span></div>
            </article>
            <article>
              <div>
                <span class="hub-kicker font-extrabold text-[var(--rank-2)]">NO.<!-- -->02</span>
              </div>
              <h3><a href="/zh/story/story-2">第二热点标题</a></h3>
              <div>
                <span>3<!-- --> <!-- -->信源报道</span>
                <span class="font-mono font-bold text-[var(--foreground)]">19</span>
              </div>
            </article>
          </section>
          <ol>
            <li>
              <span class="font-mono text-sm font-bold text-[var(--rank-rest)]">04</span>
              <div>
                <h3><a href="/zh/story/story-4">第四热点标题</a></h3>
                <div>
                  <span>2<!-- --> <!-- -->信源</span>
                  <span class="ml-auto font-mono font-bold text-[var(--foreground)]">18</span>
                </div>
              </div>
              <div><span class="font-mono text-base font-extrabold text-[var(--foreground)]">18</span></div>
            </li>
          </ol>
        </main>
      </body>
    </html>
  `;
  const topics = parseTodayHotBoard(html);
  assert.equal(topics.length, 3);
  assert.deepEqual(topics, [
    {
      id: "todayforai-hot:/zh/story/story-1",
      rank: 1,
      title: "头号热点标题",
      category: "",
      heat: 34,
      sourceCount: 5,
      url: "https://todayforai.com/zh/story/story-1",
    },
    {
      id: "todayforai-hot:/zh/story/story-2",
      rank: 2,
      title: "第二热点标题",
      category: "",
      heat: 19,
      sourceCount: 3,
      url: "https://todayforai.com/zh/story/story-2",
    },
    {
      id: "todayforai-hot:/zh/story/story-4",
      rank: 4,
      title: "第四热点标题",
      category: "",
      heat: 18,
      sourceCount: 2,
      url: "https://todayforai.com/zh/story/story-4",
    },
  ]);
  assert.deepEqual(parseTodayHotTopics(html), topics);
});

test("parseClockTimestamp computes UTC+8 timestamps and handles year rollover", () => {
  const now = new Date("2026-01-01T01:00:00Z"); // 2026-01-01 09:00 UTC+8
  const dec31 = parseClockTimestamp("23:30", "12月31日", now);
  assert.equal(dec31, Date.UTC(2025, 11, 31, 15, 30));

  const sameDay = parseClockTimestamp("08:15", "1月1日", now);
  assert.equal(sameDay, Date.UTC(2026, 0, 1, 0, 15));

  assert.equal(parseClockTimestamp("10:00", "2026-02-30", now), null);
});

test("wantsRefresh only accepts x-dsh-ai-news-refresh: 1 header", () => {
  assert.equal(wantsRefresh({ headers: { "x-dsh-ai-news-refresh": "1" } }), true);
  assert.equal(wantsRefresh({ headers: { "x-dsh-ai-news-refresh": "0" } }), false);
  assert.equal(wantsRefresh({ headers: {} }), false);
});

test("safeLink rejects non-http(s) URLs", () => {
  assert.equal(safeLink("javascript:alert(1)", "https://todayforai.com/zh/news"), "https://todayforai.com/zh/news");
  assert.equal(safeLink("/zh/news/1"), "https://todayforai.com/zh/news/1");
});

test("createNewsStore enforces cache TTL, refresh cooldown, and failure backoff", async () => {
  let clock = 100_000;
  let calls = 0;
  let shouldFail = false;
  const store = createNewsStore(async () => {
    calls += 1;
    if (shouldFail) throw new Error("upstream down");
    return { news: [{ id: String(calls) }], hotTopics: [], sourceStatus: [{ id: "todayforai", stale: false, error: "" }], updatedAt: "2026-12-01T00:00:00.000Z", stale: false, error: "" };
  }, { now: () => clock, cacheTtlMs: 120_000, refreshCooldownMs: 15_000, failureBackoffMs: 30_000 });

  const first = await store.getNews(false);
  assert.equal(calls, 1);
  assert.equal(first.news[0].id, "1");

  // Within cooldown, forced refresh still returns cached result
  clock += 5_000;
  const duringCooldown = await store.getNews(true);
  assert.equal(calls, 1);
  assert.equal(duringCooldown.news[0].id, "1");

  // After cooldown, forced refresh hits fetcher; simulate failure
  clock += 15_000;
  shouldFail = true;
  await assert.rejects(() => store.getNews(true), /upstream down/);
  assert.equal(calls, 2);

  // During failure backoff, returns stale cache without hitting fetcher
  clock += 5_000;
  const backedOff = await store.getNews(true);
  assert.equal(calls, 2);
  assert.equal(backedOff.stale, true);
  assert.equal(backedOff.error, "upstream down");
});

test("statusHandler preserves 401 from host connection.requestRejection", async () => {
  const ctx = { get: (key) => (key === "connection" ? { requestRejection: () => 401 } : undefined) };
  const handler = statusHandler(ctx);
  let statusCode = 0;
  let body = "";
  await handler(
    { method: "GET", headers: {} },
    {
      writeHead(code) { statusCode = code; },
      end(chunk) { body = String(chunk ?? ""); },
    },
  );
  assert.equal(statusCode, 401);
  assert.equal(body, "unauthorized");
});

test("request-trust supports DSH 0.3 connection.admit() and rejects comma-only Sec-Fetch-Site", () => {
  assert.equal(connectionVerdict({ admit: () => ({ peer: { id: "p1" } }) }, {}), true);
  assert.deepEqual(connectionVerdict({ admit: () => ({ rejection: 401 }) }, {}), { status: 401 });
  assert.deepEqual(connectionVerdict({ admit: () => ({ rejection: 403 }) }, {}), { status: 403 });
  assert.equal(connectionVerdict({}, {}), undefined);

  const sock = { remoteAddress: "127.0.0.1" };
  assert.equal(loopbackRequest({ headers: { host: "127.0.0.1:3080", "sec-fetch-site": "same-origin" }, socket: sock }), true);
  assert.equal(loopbackRequest({ headers: { host: "127.0.0.1:3080", "sec-fetch-site": "," }, socket: sock }), false);
  assert.equal(loopbackRequest({ headers: { host: "127.0.0.1:3080", "sec-fetch-site": " , " }, socket: sock }), false);
  assert.equal(loopbackRequest({ headers: { host: "127.0.0.1:3080" }, socket: sock }), false);
});

test("parseTodayForAi skips decoy Flight arrays and ignores boolean scores", () => {
  const payload = "5:[\"$\",\"div\",null,{\"children\":["
    + "{\"items\":[{\"label\":\"nav\"}],\"radar\":[{\"label\":\"decoy\"}]},"
    + "{\"items\":[{\"id\":\"art-2\",\"url\":\"https://www.ithome.com/2.htm\",\"source_name\":\"IT之家\",\"title\":\"真实快讯\",\"score\":true,\"published_at\":\"2026-12-16T21:00:00+08:00\"}],"
    + "\"radar\":[{\"public_id\":\"story-real\",\"rank\":1,\"title\":\"真实热点\",\"heat\":42,\"source_count\":3}]"
    + "}]}]\n";
  const html = `<html><body><script>self.__next_f.push([1,${JSON.stringify(payload)}])</script></body></html>`;
  const result = parseTodayForAi(html);
  assert.equal(result.news.length, 1);
  assert.equal(result.news[0].title, "真实快讯");
  assert.equal(result.news[0].score, null);
  assert.equal(result.hotTopics.length, 1);
  assert.equal(result.hotTopics[0].title, "真实热点");
});
