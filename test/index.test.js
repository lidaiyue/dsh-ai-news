import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import vm from "node:vm";
import {
  createNewsStore,
  extractJsonArray,
  fetchTodayForAi,
  fetchTodayHtml,
  parseClockTimestamp,
  parseTodayForAi,
  parseTodayHotBoard,
  parseTodayHotTopics,
  readBoundedText,
  safeLink,
  statusHandler,
  wantsRefresh,
} from "../lib/index.js";
import {
  connectionVerdict,
  loopbackRequest,
  remoteAddressAllowed,
  requestTrustDecision,
} from "../lib/request-trust.js";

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

test("createNewsStore applies failure backoff during cold start without cache", async () => {
  let clock = 50_000;
  let calls = 0;
  let shouldFail = true;
  const store = createNewsStore(async () => {
    calls += 1;
    if (shouldFail) throw new Error("cold upstream error");
    return { news: [{ id: "ok" }], hotTopics: [], sourceStatus: [], updatedAt: "2026-12-01T00:00:00.000Z", stale: false, error: "" };
  }, { now: () => clock, failureBackoffMs: 30_000 });

  await assert.rejects(() => store.getNews(false), /cold upstream error/);
  assert.equal(calls, 1);

  clock += 10_000;
  await assert.rejects(() => store.getNews(false), /cold upstream error/);
  assert.equal(calls, 1);

  clock += 25_000;
  shouldFail = false;
  const recovered = await store.getNews(false);
  assert.equal(calls, 2);
  assert.equal(recovered.news[0].id, "ok");
});

test("extractJsonArray terminates in linear time on malformed unclosed arrays", () => {
  const malformed = "\"items\":[".repeat(5000);
  const start = Date.now();
  const result = extractJsonArray(malformed, "items");
  const elapsedMs = Date.now() - start;
  assert.equal(result, null);
  assert.ok(elapsedMs < 500, `extractJsonArray took ${elapsedMs}ms on malformed stream`);
});

test("extractJsonArray skips an unclosed decoy before a valid array", () => {
  const stream = "{\"items\":[{\"broken\":1}, {\"items\":[{\"id\":\"ok\",\"title\":\"real\"}]}";
  const result = extractJsonArray(stream, "items", (arr) => arr.some((x) => x?.id === "ok"));
  assert.deepEqual(result, [{ id: "ok", title: "real" }]);
});

test("parseTodayForAi encodes publicId in story links", () => {
  const payload = "5:[\"$\",\"div\",null,{\"radar\":[{\"public_id\":\"story/a?b#c\",\"rank\":1,\"title\":\"编码测试\",\"heat\":10}]}]\n";
  const html = `<html><body><script>self.__next_f.push([1,${JSON.stringify(payload)}])</script></body></html>`;
  const result = parseTodayForAi(html);
  assert.equal(result.hotTopics.length, 1);
  assert.equal(result.hotTopics[0].url, "https://todayforai.com/zh/story/story%2Fa%3Fb%23c");
});

test("fetchTodayHtml requires HTTPS on redirects and cancels 3xx response bodies", async () => {
  let cancelled = 0;
  await assert.rejects(() => fetchTodayHtml("https://todayforai.com/zh/news", async () => ({
    status: 302,
    headers: new Headers({ location: "http://todayforai.com/zh/news" }),
    body: { cancel: async () => { cancelled += 1; } },
  })), /非受信任域名/);
  assert.equal(cancelled, 1);

  let hops = 0;
  let cancelledOk = 0;
  const html = await fetchTodayHtml("https://todayforai.com/zh/news", async (url) => {
    hops += 1;
    if (hops === 1) {
      return {
        status: 302,
        headers: new Headers({ location: "https://www.todayforai.com/zh/news" }),
        body: { cancel: async () => { cancelledOk += 1; } },
      };
    }
    assert.equal(url, "https://www.todayforai.com/zh/news");
    return {
      ok: true,
      status: 200,
      headers: new Headers(),
      text: async () => "<html>ok</html>",
    };
  });
  assert.equal(html, "<html>ok</html>");
  assert.equal(cancelledOk, 1);
});

test("request-trust fails closed on missing socket.remoteAddress, invalid admit(), and throwing connection", () => {
  assert.equal(remoteAddressAllowed({ socket: {} }), false);
  assert.equal(remoteAddressAllowed({ socket: { remoteAddress: "" } }), false);
  assert.equal(remoteAddressAllowed({ socket: { remoteAddress: 42 } }), false);
  assert.equal(remoteAddressAllowed({ socket: { remoteAddress: "127.0.0.1" } }), true);

  assert.deepEqual(connectionVerdict({ admit: () => null }, {}), { status: 403 });
  assert.deepEqual(connectionVerdict({ admit: () => true }, {}), { status: 403 });
  assert.deepEqual(connectionVerdict({ admit: () => Promise.resolve({}) }, {}), { status: 403 });

  const req = {
    headers: { host: "127.0.0.1:3080", "sec-fetch-site": "same-origin" },
    socket: { remoteAddress: "127.0.0.1" },
  };
  const throwingCtx = { get: (k) => (k === "connection" ? { admit() { throw new Error("fail"); } } : undefined) };
  assert.deepEqual(requestTrustDecision(req, throwingCtx), { status: 403 });
});

test("extractHotHeat supports decimal heat values in text and mono spans", () => {
  const html = `
    <section>
      <h2 id="news-hot-radar">24h AI 热点聚焦</h2>
      <ol>
        <li>
          <a class="group/radar" href="/zh/story/d1">
            <span>01</span>
            <div><span>小数热度标签</span><div><span>模型</span></div></div>
            <span><span>57.4</span>热度</span>
          </a>
        </li>
        <li>
          <a class="group/radar" href="/zh/story/d2">
            <span>02</span>
            <div><span>火焰小数热度</span><div><span>工具</span></div></div>
            <span>🔥 12.8</span>
          </a>
        </li>
      </ol>
    </section>
  `;
  const topics = parseTodayHotTopics(html);
  assert.equal(topics[0].heat, 57.4);
  assert.equal(topics[1].heat, 12.8);

  const boardHtml = `
    <main>
      <h1>AI 全网热点榜</h1>
      <article>
        <span>NO.01</span>
        <h2><a href="/zh/story/b1">榜单小数</a></h2>
        <span class="font-mono font-extrabold text-[var(--foreground)]">88.5</span>
      </article>
    </main>
  `;
  assert.equal(parseTodayHotBoard(boardHtml)[0].heat, 88.5);
});

test("readAttribute ignores data-href and reads real href attribute", () => {
  const html = `
    <div>12月2日</div>
    <ul>
      <li id="feed-card-attr">
        <time>10:00</time>
        <article>
          <h3><a data-href="https://evil.example/bad" href="/zh/news/real">属性边界测试</a></h3>
          <p>导语</p>
          <p>摘要</p>
        </article>
      </li>
    </ul>
  `;
  const result = parseTodayForAi(html);
  assert.equal(result.news.length, 1);
  assert.equal(result.news[0].url, "https://todayforai.com/zh/news/real");
});

test("parseStoryTopics uses strict finite number parsing for rank, heat, and sourceCount", () => {
  const payload = "5:[\"$\",\"div\",null,{\"radar\":["
    + "{\"public_id\":\"s1\",\"rank\":true,\"title\":\"布尔值测试\",\"heat\":false,\"source_count\":null},"
    + "{\"public_id\":\"s2\",\"rank\":\"  \",\"title\":\"空白测试\",\"heat\":\"   \",\"sourceCount\":\"\"},"
    + "{\"public_id\":\"s3\",\"rank\":\"3\",\"title\":\"合法字符串数字\",\"heat\":\"42.5\",\"source_count\":\"0\"}"
    + "]}]\n";
  const html = `<html><body><script>self.__next_f.push([1,${JSON.stringify(payload)}])</script></body></html>`;
  const result = parseTodayForAi(html);
  const byTitle = new Map(result.hotTopics.map((t) => [t.title, t]));
  assert.equal(byTitle.get("布尔值测试").rank, 1);
  assert.equal(byTitle.get("布尔值测试").heat, null);
  assert.equal(byTitle.get("布尔值测试").sourceCount, null);
  assert.equal(byTitle.get("空白测试").rank, 2);
  assert.equal(byTitle.get("空白测试").heat, null);
  assert.equal(byTitle.get("空白测试").sourceCount, null);
  assert.equal(byTitle.get("合法字符串数字").rank, 3);
  assert.equal(byTitle.get("合法字符串数字").heat, 42.5);
  assert.equal(byTitle.get("合法字符串数字").sourceCount, 0);
});

test("parseTodayForAi falls back to HTML independently for news and strips script/style before date matching", () => {
  const payload = "5:[\"$\",\"div\",null,{\"radar\":[{\"public_id\":\"h1\",\"rank\":1,\"title\":\"Flight 热点\",\"heat\":10}]}]\n";
  const html = `
    <html>
      <head>
        <style>/* >1月1日< */</style>
        <script>self.__next_f.push([1,${JSON.stringify(payload)}])</script>
      </head>
      <body>
        <div>12月5日</div>
        <script>const decoy = ">9月9日<";</script>
        <ul>
          <li id="feed-card-mix">
            <time>09:15</time>
            <article>
              <h3><a href="/zh/news/mix">HTML 回退快讯</a></h3>
              <p>导语</p>
              <p>正文</p>
            </article>
          </li>
        </ul>
      </body>
    </html>
  `;
  const result = parseTodayForAi(html);
  assert.equal(result.hotTopics.length, 1);
  assert.equal(result.hotTopics[0].title, "Flight 热点");
  assert.equal(result.news.length, 1);
  assert.equal(result.news[0].title, "HTML 回退快讯");
  assert.equal(result.news[0].publishedAtDate, "12月5日");
});

test("readBoundedText cancels response body when content-length exceeds limit", async () => {
  let cancelled = 0;
  await assert.rejects(() => readBoundedText({
    headers: new Headers({ "content-length": "999" }),
    body: { cancel: async () => { cancelled += 1; } },
  }, 100), /响应体过大/);
  assert.equal(cancelled, 1);
});

test("fetchTodayHtml rejects redirect URLs with non-default HTTPS ports", async () => {
  await assert.rejects(() => fetchTodayHtml("https://todayforai.com/zh/news", async () => ({
    status: 302,
    headers: new Headers({ location: "https://todayforai.com:8443/zh/news" }),
    body: { cancel: async () => {} },
  })), /非受信任域名/);

  let hops = 0;
  const html = await fetchTodayHtml("https://todayforai.com/zh/news", async () => {
    hops += 1;
    if (hops === 1) {
      return {
        status: 302,
        headers: new Headers({ location: "https://www.todayforai.com:443/zh/news" }),
        body: { cancel: async () => {} },
      };
    }
    return { ok: true, status: 200, headers: new Headers(), text: async () => "<html>ok443</html>" };
  });
  assert.equal(html, "<html>ok443</html>");
});

test("fetchTodayForAi shares a single timeout signal across news and hot requests", async () => {
  const signals = [];
  const newsOnlyHtml = `
    <div>12月5日</div>
    <ul>
      <li id="feed-card-only">
        <time>09:15</time>
        <article><h3><a href="/zh/news/only">仅快讯</a></h3></article>
      </li>
    </ul>
  `;
  const hotHtml = `
    <main>
      <h1>AI 全网热点榜</h1>
      <article><span>NO.01</span><h2><a href="/zh/story/h1">补齐热点</a></h2></article>
    </main>
  `;
  const data = await fetchTodayForAi(async (url, opts) => {
    signals.push(opts.signal);
    const body = String(url).includes("/zh/hot") ? hotHtml : newsOnlyHtml;
    return { ok: true, status: 200, headers: new Headers(), text: async () => body };
  }, 5_000);
  assert.equal(signals.length, 2);
  assert.equal(signals[0], signals[1]);
  assert.equal(data.news.length, 1);
  assert.equal(data.hotTopics.length, 1);
});

test("ai-news client only updates lastLoadedAt when response is not stale", async () => {
  const __dirname = dirname(fileURLToPath(import.meta.url));
  const clientSource = await readFile(join(__dirname, "..", "lib", "client.js"), "utf8");
  let loadedExports = null;
  let registeredComponent = null;
  let fetchCount = 0;
  let returnStale = true;
  let now = 1_000_000;
  const effectCleanups = [];
  const visListeners = new Set();

  const mockWindow = {
    location: { origin: "http://127.0.0.1:3080" },
    setInterval: () => 1,
    clearInterval: () => {},
    setTimeout: () => 1,
    clearTimeout: () => {},
    __ModuleLoader__: {
      load({ factory }) {
        loadedExports = factory((id) => {
          if (id === "react") {
            return {
              Fragment: Symbol("Fragment"),
              createElement: (type, props, ...children) => ({ type, props, children }),
              useState: (init) => [typeof init === "function" ? init() : init, () => {}],
              useEffect: (fn) => { const c = fn(); if (typeof c === "function") effectCleanups.push(c); },
              useRef: (init) => ({ current: init }),
            };
          }
          throw new Error("unexpected require: " + id);
        });
      },
    },
  };
  const mockDocument = {
    hidden: false,
    head: { appendChild(n) { n.isConnected = true; } },
    createElement() { return { dataset: {}, textContent: "", isConnected: false, remove() { this.isConnected = false; } }; },
    addEventListener(type, fn) { if (type === "visibilitychange") visListeners.add(fn); },
    removeEventListener(type, fn) { if (type === "visibilitychange") visListeners.delete(fn); },
  };
  const fakeDate = Object.assign(function FakeDate(...args) { return new Date(...args); }, { now: () => now });
  vm.runInNewContext(clientSource, {
    window: mockWindow,
    document: mockDocument,
    URL,
    Date: fakeDate,
    Intl,
    Set,
    Array,
    String,
    Number,
    Math,
    Object,
    Error,
    console,
    fetch: async () => {
      fetchCount += 1;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          news: [{ id: "n1", title: "快讯", url: "https://todayforai.com/zh/news/1" }],
          hotTopics: [],
          sourceStatus: [],
          updatedAt: new Date(now).toISOString(),
          stale: returnStale,
          error: returnStale ? "stale" : "",
        }),
      };
    },
  });

  loadedExports.apply({
    get: (k) => (k === "slots" ? {
      inject(_name, fn) { return fn(); },
      register(_meta, comp) { registeredComponent = comp; return () => {}; },
    } : undefined),
    effect(fn) { const c = fn(); if (typeof c === "function") effectCleanups.push(c); },
  });

  registeredComponent();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(fetchCount, 1);

  // Stale response did NOT advance lastLoadedAt, so visibility resume triggers another fetch immediately
  now += 1_000;
  for (const fn of visListeners) fn();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(fetchCount, 2);

  // Non-stale response advances lastLoadedAt, so visibility resume within REFRESH_MS skips fetch
  returnStale = false;
  now += 16 * 60 * 1000;
  for (const fn of visListeners) fn();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(fetchCount, 3);

  now += 1_000;
  for (const fn of visListeners) fn();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(fetchCount, 3);

  for (const c of effectCleanups) c();
});

test("parseTodayHotBoard caps hot topics at 10 sorted by rank", () => {
  const stories = Array.from({ length: 12 }, (_, idx) => ({
    public_id: `story-${12 - idx}`,
    rank: 12 - idx,
    title: `热点 ${12 - idx}`,
    category: "llm",
    heat: 100 - (12 - idx),
    source_count: 3,
  }));
  const payload = `5:["$","div",null,{"stories":${JSON.stringify(stories)}}]\n`;
  const html = `<html><body><script>self.__next_f.push([1,${JSON.stringify(payload)}])</script></body></html>`;
  const topics = parseTodayHotBoard(html);
  assert.equal(topics.length, 10);
  assert.deepEqual(topics.map((t) => t.rank), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.equal(topics[0].title, "热点 1");
  assert.equal(topics[9].title, "热点 10");
});

test("fetchTodayForAi fetches /zh/hot concurrently, upgrades 5 radar items to 10, falls back on /zh/hot error, and rejects on /zh/news error", async () => {
  const makeNewsHtml = (radarCount) => {
    const radar = Array.from({ length: radarCount }, (_, idx) => ({
      public_id: `radar-${idx + 1}`,
      rank: idx + 1,
      title: `雷达热点 ${idx + 1}`,
      heat: 50 - idx,
      source_count: 2,
    }));
    const items = [{
      id: "news-1",
      url: "https://www.ithome.com/1.htm",
      source_name: "IT之家",
      title: "快讯 1",
      published_at: "2026-12-31T10:00:00+08:00",
    }];
    const payload = `5:["$","div",null,${JSON.stringify({ items, radar })}]\n`;
    return `<html><body><script>self.__next_f.push([1,${JSON.stringify(payload)}])</script></body></html>`;
  };
  const makeHotHtml = (count) => {
    const stories = Array.from({ length: count }, (_, idx) => ({
      public_id: `hot-${idx + 1}`,
      rank: idx + 1,
      title: `榜单热点 ${idx + 1}`,
      heat: 90 - idx,
      source_count: 5,
    }));
    const payload = `5:["$","div",null,${JSON.stringify({ stories })}]\n`;
    return `<html><body><script>self.__next_f.push([1,${JSON.stringify(payload)}])</script></body></html>`;
  };

  // Upgrades 5 radar items to 10 hot board items and requests both URLs before resolving
  const startedUrls = [];
  const upgraded = await fetchTodayForAi(async (url) => {
    startedUrls.push(String(url));
    const body = String(url).includes("/zh/hot") ? makeHotHtml(12) : makeNewsHtml(5);
    return { ok: true, status: 200, headers: new Headers(), text: async () => body };
  }, 5_000);
  assert.equal(startedUrls.length, 2);
  assert.ok(startedUrls.some((u) => u.includes("/zh/news")));
  assert.ok(startedUrls.some((u) => u.includes("/zh/hot")));
  assert.equal(upgraded.hotTopics.length, 10);
  assert.equal(upgraded.hotTopics[0].title, "榜单热点 1");
  assert.equal(upgraded.hotTopics[9].title, "榜单热点 10");

  // Falls back cleanly to 5 radar items if /zh/hot fails
  const fallback = await fetchTodayForAi(async (url) => {
    if (String(url).includes("/zh/hot")) throw new Error("hot page down");
    return { ok: true, status: 200, headers: new Headers(), text: async () => makeNewsHtml(5) };
  }, 5_000);
  assert.equal(fallback.news.length, 1);
  assert.equal(fallback.hotTopics.length, 5);
  assert.equal(fallback.hotTopics[0].title, "雷达热点 1");

  // Rejects when /zh/news fails
  await assert.rejects(() => fetchTodayForAi(async (url) => {
    if (String(url).includes("/zh/news")) throw new Error("news page down");
    return { ok: true, status: 200, headers: new Headers(), text: async () => makeHotHtml(10) };
  }, 5_000), /news page down/);
});

test("ai-news client renders 10 single-line hot topics, 8 news items, tooltips, and fixed CSS", async () => {
  const __dirname = dirname(fileURLToPath(import.meta.url));
  const clientSource = await readFile(join(__dirname, "..", "lib", "client.js"), "utf8");
  let loadedExports = null;
  let registeredComponent = null;
  const styleNodes = [];
  const effectCleanups = [];

  const mockReact = {
    Fragment: Symbol("Fragment"),
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    useState: (init) => [typeof init === "function" ? init() : init, () => {}],
    useEffect: (fn) => { const c = fn(); if (typeof c === "function") effectCleanups.push(c); },
    useRef: (init) => ({ current: init }),
  };

  const mockWindow = {
    location: { origin: "http://127.0.0.1:3080" },
    setInterval: () => 1,
    clearInterval: () => {},
    setTimeout: () => 1,
    clearTimeout: () => {},
    __ModuleLoader__: {
      load({ factory }) {
        loadedExports = factory((id) => {
          if (id === "react") return mockReact;
          throw new Error("unexpected require: " + id);
        });
      },
    },
  };
  const mockDocument = {
    hidden: false,
    head: { appendChild(n) { n.isConnected = true; styleNodes.push(n); } },
    createElement() { return { dataset: {}, textContent: "", isConnected: false, remove() { this.isConnected = false; } }; },
    addEventListener() {},
    removeEventListener() {},
  };

  const hotTopics = Array.from({ length: 12 }, (_, idx) => ({
    id: `hot-${idx + 1}`,
    rank: idx + 1,
    title: `热点标题 ${idx + 1}`,
    category: "大模型",
    heat: 60 - idx,
    sourceCount: 5,
    url: `https://todayforai.com/zh/story/hot-${idx + 1}`,
  }));
  const news = Array.from({ length: 12 }, (_, idx) => ({
    id: `news-${idx + 1}`,
    title: `快讯标题 ${idx + 1}`,
    publishedAt: `16:${String(50 - idx).padStart(2, "0")}`,
    publishedAtDate: "12月31日",
    sourceName: "IT之家",
    url: `https://todayforai.com/zh/news/${idx + 1}`,
  }));

  vm.runInNewContext(clientSource, {
    window: mockWindow,
    document: mockDocument,
    URL,
    Date,
    Intl,
    Set,
    Array,
    String,
    Number,
    Math,
    Object,
    Error,
    console,
    fetch: async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        hotTopics,
        news,
        sourceStatus: [],
        updatedAt: "2026-12-31T09:00:00.000Z",
        stale: false,
        error: "",
      }),
    }),
  });

  loadedExports.apply({
    get: (k) => (k === "slots" ? {
      inject(_name, fn) { return fn(); },
      register(_meta, comp) { registeredComponent = comp; return () => {}; },
    } : undefined),
    effect(fn) { const c = fn(); if (typeof c === "function") effectCleanups.push(c); },
  });

  const renderTree = (node) => {
    if (Array.isArray(node)) return node.flatMap(renderTree);
    if (!node || typeof node !== "object") return node;
    if (typeof node.type === "function") return renderTree(node.type(node.props));
    return { ...node, children: (node.children || []).flatMap(renderTree) };
  };
  const collect = (node, predicate, out = []) => {
    if (Array.isArray(node)) {
      for (const item of node) collect(item, predicate, out);
      return out;
    }
    if (!node || typeof node !== "object") return out;
    if (predicate(node)) out.push(node);
    if (Array.isArray(node.children)) collect(node.children, predicate, out);
    return out;
  };

  // Trigger initial fetch inside useEffect, wait for it to resolve, then re-render tree
  registeredComponent();
  await new Promise((r) => setTimeout(r, 15));
  const tree = renderTree(registeredComponent());

  const hotRows = collect(tree, (n) => n.props?.className === "dsh-ai-news-hot");
  const newsRows = collect(tree, (n) => n.props?.className === "dsh-ai-news-item");
  assert.equal(hotRows.length, 10);
  assert.equal(newsRows.length, 8);
  assert.equal(collect(tree, (n) => n.props?.className === "dsh-ai-news-hot-meta").length, 0);
  assert.equal(collect(tree, (n) => n.props?.className === "dsh-ai-news-item-source").length, 0);
  assert.equal(hotRows[0].props.title, "热点标题 1\n大模型 · 🔥 60 · 5 个信源");
  assert.equal(newsRows[0].props.title, "快讯标题 1\n12月31日 16:50 · IT之家");

  const css = styleNodes[0]?.textContent || "";
  assert.ok(css.includes('.dsh-ai-news-rank[data-rank="1"]'));
  assert.ok(css.includes('.dsh-ai-news-rank[data-rank="2"]'));
  assert.ok(css.includes('.dsh-ai-news-rank[data-rank="3"]'));
  assert.ok(css.includes("width:400px"));
  assert.ok(css.includes(".dsh-ai-news-section + .dsh-ai-news-section"));
  assert.match(css, /\.dsh-ai-news-time\s*\{[^}]*text-align:left;/);
  assert.ok(!css.includes("prefers-reduced-motion"));
  assert.ok(!css.includes(".dsh-ai-news-panel::before"));
  assert.match(css, /\.dsh-ai-news-popover\s*\{[^}]*top:100%;[^}]*padding-top:6px;/);
  assert.ok(css.includes('.dsh-ai-news-hover[data-open="true"] .dsh-ai-news-popover'));
  assert.ok(css.includes("@media (max-width:640px) { .dsh-ai-news-ticker { width:150px; max-width:40vw; } .dsh-ai-news-popover { right:-6px; }"));

  const popovers = collect(tree, (n) => n.props?.className === "dsh-ai-news-popover");
  assert.equal(popovers.length, 1);
  assert.equal(collect(popovers[0], (n) => n.props?.className === "dsh-ai-news-panel").length, 1);

  for (const c of effectCleanups) c();
});

test("ai-news client keeps popover open during 180ms hover grace period", async () => {
  const __dirname = dirname(fileURLToPath(import.meta.url));
  const clientSource = await readFile(join(__dirname, "..", "lib", "client.js"), "utf8");
  let loadedExports = null;
  let registeredComponent = null;
  const hooks = [];
  let hookIdx = 0;
  const pendingEffects = [];
  let nextTimerId = 1;
  const timers = new Map();

  const mockReact = {
    Fragment: Symbol("Fragment"),
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    useState(init) {
      const idx = hookIdx++;
      if (!(idx in hooks)) hooks[idx] = typeof init === "function" ? init() : init;
      const setState = (next) => {
        hooks[idx] = typeof next === "function" ? next(hooks[idx]) : next;
      };
      return [hooks[idx], setState];
    },
    useRef(init) {
      const idx = hookIdx++;
      if (!(idx in hooks)) hooks[idx] = { current: init };
      return hooks[idx];
    },
    useEffect(fn, deps) {
      const idx = hookIdx++;
      const prev = hooks[idx];
      const changed = !prev || !deps || deps.length !== prev.deps?.length || deps.some((d, i) => d !== prev.deps[i]);
      if (changed) {
        pendingEffects.push(() => {
          if (typeof prev?.cleanup === "function") prev.cleanup();
          hooks[idx] = { deps, cleanup: fn() };
        });
      }
    },
  };

  const mockWindow = {
    location: { origin: "http://127.0.0.1:3080" },
    setInterval: () => 1,
    clearInterval: () => {},
    setTimeout(fn, ms) {
      const id = nextTimerId++;
      timers.set(id, { fn, ms });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    __ModuleLoader__: {
      load({ factory }) {
        loadedExports = factory((id) => {
          if (id === "react") return mockReact;
          throw new Error("unexpected require: " + id);
        });
      },
    },
  };
  const mockDocument = {
    hidden: false,
    head: { appendChild(n) { n.isConnected = true; } },
    createElement() { return { dataset: {}, textContent: "", isConnected: false, remove() { this.isConnected = false; } }; },
    addEventListener() {},
    removeEventListener() {},
  };

  const cleanups = [];
  vm.runInNewContext(clientSource, {
    window: mockWindow,
    document: mockDocument,
    URL,
    Date,
    Intl,
    Set,
    Array,
    String,
    Number,
    Math,
    Object,
    Error,
    console,
    fetch: async () => ({
      ok: true,
      status: 200,
      json: async () => ({ hotTopics: [], news: [], sourceStatus: [], updatedAt: "2026-12-31T09:00:00.000Z", stale: false, error: "" }),
    }),
  });

  loadedExports.apply({
    get: (k) => (k === "slots" ? {
      inject(_name, fn) { return fn(); },
      register(_meta, comp) { registeredComponent = comp; return () => {}; },
    } : undefined),
    effect(fn) { const c = fn(); if (typeof c === "function") cleanups.push(c); },
  });

  const render = () => {
    hookIdx = 0;
    pendingEffects.length = 0;
    const node = registeredComponent();
    for (const run of pendingEffects.splice(0)) run();
    return node.children[0];
  };

  let hover = render();
  assert.equal(hover.props["data-open"], undefined);

  hover.props.onMouseEnter();
  hover = render();
  assert.equal(hover.props["data-open"], "true");

  // Leaving starts a 180ms timer without closing immediately
  hover.props.onMouseLeave();
  hover = render();
  assert.equal(hover.props["data-open"], "true");
  assert.equal(timers.size, 1);
  const [[firstTimerId, firstTimer]] = [...timers.entries()];
  assert.equal(firstTimer.ms, 180);

  // Re-entering before 180ms cancels the timer and keeps the panel open
  hover.props.onMouseEnter();
  assert.equal(timers.has(firstTimerId), false);
  hover = render();
  assert.equal(hover.props["data-open"], "true");

  // Letting the timer fire closes the panel
  hover.props.onMouseLeave();
  assert.equal(timers.size, 1);
  for (const [, t] of [...timers.entries()]) t.fn();
  timers.clear();
  hover = render();
  assert.equal(hover.props["data-open"], undefined);

  for (const h of hooks) {
    if (h && typeof h.cleanup === "function") h.cleanup();
  }
  for (const c of cleanups) c();
});
