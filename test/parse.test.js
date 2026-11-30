import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { decodeHtml, isLoopbackRequest, parseClockTimestamp, parseTodayForAi, parseTodayHotTopics, safeLink, wantsRefresh } from "../lib/index.js";

const here = dirname(fileURLToPath(import.meta.url));

async function fixture(name) {
  return readFile(join(here, "fixtures", name), "utf8");
}

test("a captured Today for AI page still parses into news and hot topics", async () => {
  const data = parseTodayForAi(await fixture("today-news.html"));
  assert.ok(data.news.length > 0, "no news parsed");
  assert.ok(data.news.length <= 30);
  assert.ok(data.hotTopics.length >= 5);
  assert.match(data.updatedAt, /^\d{4}-\d{2}-\d{2}T/);
});

test("every parsed story carries the fields the chip and the panel read", async () => {
  const { news } = parseTodayForAi(await fixture("today-news.html"));
  for (const item of news) {
    assert.equal(item.providerId, "todayforai");
    assert.equal(typeof item.title, "string");
    assert.ok(item.title.length > 0);
    assert.ok(item.title.length <= 300);
    assert.equal(typeof item.subtitle, "string");
    assert.ok(item.subtitle.length <= 600);
    // The chip prints `publishedAt` verbatim, so it must stay a short clock.
    assert.ok(item.publishedAt === "" || /^\d{1,2}:\d{2}$/.test(item.publishedAt), item.publishedAt);
    assert.ok(item.url.startsWith("https://todayforai.com/"), item.url);
    assert.ok(item.publishedAtTs === null || Number.isFinite(item.publishedAtTs));
  }
  // Newest first: the ticker's first item is the one the panel shows on top.
  const stamped = news.filter((item) => typeof item.publishedAtTs === "number");
  for (let i = 1; i < stamped.length; i++) {
    assert.ok(stamped[i - 1].publishedAtTs >= stamped[i].publishedAtTs, "news is not sorted by time");
  }
});

test("hot topics keep their rank, heat, and source count", async () => {
  const topics = parseTodayHotTopics(await fixture("today-news.html"));
  assert.ok(topics.length > 0);
  assert.equal(topics[0].rank, 1);
  for (const topic of topics) {
    assert.ok(Number.isInteger(topic.rank) && topic.rank >= 1);
    assert.ok(topic.title.length > 0);
    assert.ok(topic.url.startsWith("https://todayforai.com/"), topic.url);
    assert.ok(topic.heat === null || Number.isInteger(topic.heat));
    assert.ok(topic.sourceCount === null || Number.isInteger(topic.sourceCount));
  }
});

test("a page with no recognisable story fails loudly instead of reporting empty news", () => {
  // What a redesign looks like from here: the parsers find nothing. The route
  // turns this throw into a 502 (or serves the previous cache), which is the
  // only signal a maintainer gets that the markup changed.
  assert.throws(() => parseTodayForAi("<html><body><p>Nothing here</p></body></html>"), /没有识别到/);
});

function request({ host, origin, remoteAddress, fetchSite }) {
  const headers = {};
  if (host !== undefined) headers.host = host;
  if (origin !== undefined) headers.origin = origin;
  if (fetchSite !== undefined) headers["sec-fetch-site"] = fetchSite;
  const req = { headers };
  if (remoteAddress !== undefined) req.socket = { remoteAddress };
  return req;
}

test("isLoopbackRequest allows loopback hosts and origins only", () => {
  assert.equal(isLoopbackRequest(request({ host: "localhost:3000" })), false);
  assert.equal(isLoopbackRequest(request({ host: "127.0.0.1:3000" })), false);
  assert.equal(isLoopbackRequest(request({ host: "[::1]:3000" })), false);
  assert.equal(isLoopbackRequest(request({ host: "localhost:3000", origin: "http://localhost:3000" })), true);
  assert.equal(isLoopbackRequest(request({ host: "127.0.0.1:8787", origin: "http://127.0.0.1:8787" })), true);
  assert.equal(isLoopbackRequest(request({ host: "[::1]:3000", origin: "http://[::1]:3000" })), true);
  assert.equal(isLoopbackRequest(request({ host: "127.0.0.1", origin: "http://127.0.0.1", remoteAddress: "127.0.0.1" })), true);
  assert.equal(isLoopbackRequest(request({ host: "[::1]:3000", origin: "http://[::1]:3000", remoteAddress: "::1" })), true);
  assert.equal(isLoopbackRequest(request({ host: "127.0.0.1", origin: "http://127.0.0.1", remoteAddress: "::ffff:127.0.0.1" })), true);
  assert.equal(isLoopbackRequest(request({ host: "example.com" })), false);
  assert.equal(isLoopbackRequest(request({ host: "127.0.0.1:3000", origin: "https://news.example" })), false);
  assert.equal(isLoopbackRequest(request({ host: "127.0.0.1:3000", origin: "http://[::1]:3000", remoteAddress: "203.0.113.4" })), false);
  assert.equal(isLoopbackRequest(request({ host: "127.0.0.1:3000", origin: "http://127.0.0.1:9999" })), false);
  assert.equal(isLoopbackRequest(request({ host: "127.0.0.1:3000", origin: "http://127.0.0.1:3000", fetchSite: "same-site" })), false);
});

test("wantsRefresh only accepts x-dsh-ai-news-refresh and ignores query param", () => {
  assert.equal(wantsRefresh({ url: "/plugins/dsh-ai-news/status?refresh=1", headers: {} }), false);
  assert.equal(wantsRefresh({ url: "/plugins/dsh-ai-news/status", headers: { "x-dsh-ai-news-refresh": "1" } }), true);
  assert.equal(wantsRefresh({ url: "/plugins/dsh-ai-news/status", headers: { "x-dsh-ai-news-refresh": "0" } }), false);
});

test("decodeHtml decodes news-title entities and skips NUL and surrogates", () => {
  assert.equal(decodeHtml("A&mdash;B&ndash;C&hellip;"), "A\u2014B\u2013C\u2026");
  assert.equal(decodeHtml("&ldquo;hi&rdquo; &lsquo;yo&rsquo; &middot;"), "\u201chi\u201d \u2018yo\u2019 \u00b7");
  assert.equal(decodeHtml("a&#0;b"), "a&#0;b");
  assert.equal(decodeHtml("a&#x0;b").includes("\0"), false);
  assert.equal(decodeHtml("&#xd800;"), "&#xd800;");
  assert.equal(decodeHtml("&#55296;"), "&#55296;");
  assert.equal(decodeHtml("&#xDFFF;"), "&#xDFFF;");
  assert.equal(decodeHtml("&#x1F600;"), "\u{1F600}");
  assert.doesNotThrow(() => decodeHtml("&#0;&#xd800;&#x110000;"));
});

test("parseClockTimestamp rejects bad clocks and rolls December across New Year", () => {
  const stamped = parseClockTimestamp("9:05", "2026年11月26日");
  assert.equal(stamped, new Date(2026, 10, 26, 9, 5).getTime());
  assert.equal(parseClockTimestamp("23:45", "2026-11-26"), new Date(2026, 10, 26, 23, 45).getTime());
  assert.equal(parseClockTimestamp("25:99", "2026年1月1日"), null);
  assert.equal(parseClockTimestamp("24:00", "2026年1月1日"), null);
  assert.equal(parseClockTimestamp("12:30", "2026年2月31日"), null);
  const newYear = new Date(2026, 0, 1, 0, 30);
  const rolled = parseClockTimestamp("23:59", "12月31日", newYear);
  assert.equal(rolled, new Date(2025, 11, 31, 23, 59).getTime());
  assert.equal(parseClockTimestamp("08:00", "1月1日", newYear), new Date(2026, 0, 1, 8, 0).getTime());
  assert.equal(parseClockTimestamp("23:59", "2026年12月31日", newYear), new Date(2026, 11, 31, 23, 59).getTime());
});

test("each story uses the nearest preceding day header", () => {
  const html = [
    "<p>早前 1月2日 的摘要</p>",
    "<span>3月4日</span>",
    "<ul>",
    "<li id=\"feed-card-a\"><article><h3><a href=\"/zh/story/a\">Title A</a></h3><time>10:00</time></article></li>",
    "<li id=\"feed-card-b\"><article><h3><a href=\"/zh/story/b\">正文 5月6日 出现</a></h3><time>11:00</time><p>lead</p><p>摘要 8月9日</p></article></li>",
    "</ul>",
    "<span>7月8日</span>",
    "<ul>",
    "<li id=\"feed-card-c\"><article><h3><a href=\"/zh/story/c\">Title C</a></h3><time>09:15</time></article></li>",
    "</ul>",
  ].join("");
  const { news } = parseTodayForAi(html);
  const byTitle = Object.fromEntries(news.map((item) => [item.title, item.publishedAtDate]));
  assert.equal(byTitle["Title A"], "3月4日");
  assert.equal(byTitle["正文 5月6日 出现"], "3月4日");
  assert.equal(byTitle["Title C"], "7月8日");
});

test("links that are not http(s) fall back to the site page", () => {
  assert.equal(safeLink("javascript:alert(1)"), "https://todayforai.com/zh/news");
  assert.equal(safeLink("data:text/html,<script>"), "https://todayforai.com/zh/news");
  // A protocol-relative href keeps the page's scheme and can point elsewhere:
  // an article's original source lives on another host, and the chip opens it.
  assert.equal(safeLink("//other.example/x"), "https://other.example/x");
  assert.equal(safeLink("/zh/story/abc"), "https://todayforai.com/zh/story/abc");
  assert.equal(safeLink("https://todayforai.com/zh/hot?x=1"), "https://todayforai.com/zh/hot?x=1");
  assert.equal(safeLink(undefined), "https://todayforai.com/zh/news");
});
