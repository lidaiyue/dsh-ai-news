const name = "dsh-ai-news";
const STATUS_PATH = "/plugins/dsh-ai-news/status";
const TODAY_BASE_URL = "https://todayforai.com";
const TODAY_PAGE_URL = TODAY_BASE_URL + "/zh/news";
const HOT_PAGE_URL = TODAY_BASE_URL + "/zh/hot";
const CACHE_TTL_MS = 2 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 12_000;

let cache;
let cacheAt = 0;
let inflight;

function json(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    "Cache-Control": "no-store",
  });
  res.end(payload);
}

function hostnameOfHost(host) {
  if (typeof host !== "string" || host.trim() === "") return "";
  let hostname = host.trim().toLowerCase();
  if (hostname.startsWith("[")) {
    const end = hostname.indexOf("]");
    return end === -1 ? hostname : hostname.slice(0, end + 1);
  }
  const colon = hostname.lastIndexOf(":");
  if (colon !== -1 && !hostname.slice(0, colon).includes(":") && /^\d+$/.test(hostname.slice(colon + 1))) {
    hostname = hostname.slice(0, colon);
  }
  return hostname;
}

function isLoopbackHost(value) {
  const hostname = String(value ?? "").trim().toLowerCase();
  // Node's URL.hostname keeps the brackets ("[::1]"); socket addresses use "::1".
  const bare = hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;
  return bare === "127.0.0.1" || bare === "localhost" || bare === "::1";
}

function isLoopbackRequest(req) {
  const remoteAddress = req.socket?.remoteAddress;
  if (typeof remoteAddress === "string" && remoteAddress.trim() !== "") {
    const remote = remoteAddress.trim().toLowerCase();
    if (remote !== "127.0.0.1" && remote !== "::1" && remote !== "::ffff:127.0.0.1") return false;
  }
  if (!isLoopbackHost(hostnameOfHost(req.headers?.host))) return false;
  const origin = req.headers?.origin;
  if (typeof origin !== "string" || origin.trim() === "") return true;
  try {
    return isLoopbackHost(new URL(origin).hostname);
  } catch {
    return false;
  }
}

function safeLink(value, fallback = TODAY_PAGE_URL, base = TODAY_PAGE_URL) {
  if (typeof value !== "string") return fallback;
  try {
    const url = new URL(value, base);
    return ["http:", "https:"].includes(url.protocol) ? url.toString() : fallback;
  } catch {
    return fallback;
  }
}

function text(value, maxLength = 600) {
  return typeof value === "string" ? value.replace(/\s+/gu, " ").trim().slice(0, maxLength) : "";
}

const NAMED_ENTITIES = {
  amp: "&",
  quot: "\"",
  apos: "'",
  lt: "<",
  gt: ">",
  nbsp: " ",
  mdash: "\u2014",
  ndash: "\u2013",
  hellip: "\u2026",
  ldquo: "\u201c",
  rdquo: "\u201d",
  lsquo: "\u2018",
  rsquo: "\u2019",
  middot: "\u00b7",
};

function decodeHtml(value) {
  return String(value ?? "").replace(/&(#x[0-9a-f]+|#\d+|amp|quot|apos|lt|gt|nbsp|mdash|ndash|hellip|ldquo|rdquo|lsquo|rsquo|middot);/giu, (match, entity) => {
    const lower = entity.toLowerCase();
    if (Object.hasOwn(NAMED_ENTITIES, lower)) return NAMED_ENTITIES[lower];
    if (lower === "#39" || lower === "#x27") return "'";
    const codePoint = lower.startsWith("#x")
      ? Number.parseInt(lower.slice(2), 16)
      : lower.startsWith("#") ? Number.parseInt(lower.slice(1), 10) : NaN;
    // fromCodePoint throws on surrogates and emits NUL for 0; keep the source text.
    if (!Number.isInteger(codePoint) || codePoint <= 0 || codePoint > 0x10ffff) return match;
    if (codePoint >= 0xd800 && codePoint <= 0xdfff) return match;
    return String.fromCodePoint(codePoint);
  });
}

function htmlText(value) {
  return decodeHtml(String(value ?? "")
    .replace(/<!--[\s\S]*?-->/gu, " ")
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/giu, " ")
    .replace(/<[^>]+>/gu, " "))
    .replace(/\s+/gu, " ")
    .trim();
}

function readAttribute(tag, attribute) {
  const match = new RegExp("\\b" + attribute + "\\s*=\\s*([\"'])(.*?)\\1", "i").exec(tag);
  return match ? decodeHtml(match[2]) : "";
}

function calendarTimestamp(year, month, day, hour, minute) {
  const built = new Date(year, month - 1, day, hour, minute);
  const timestamp = built.getTime();
  if (!Number.isFinite(timestamp)) return null;
  // Date overflows invalid days (Feb 31 -> Mar 3). Require the calendar fields to stick.
  if (built.getFullYear() !== year || built.getMonth() !== month - 1 || built.getDate() !== day) return null;
  return timestamp;
}

function parseClockTimestamp(clockValue, dateValue, now = new Date()) {
  const clock = String(clockValue ?? "").match(/(?:^|\D)(\d{1,2}):(\d{2})(?:\D|$)/u);
  if (!clock) return null;
  const hour = Number(clock[1]);
  const minute = Number(clock[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  const date = String(dateValue ?? "").match(/(\d{4})[-/.年]\s*(\d{1,2})[-/.月]\s*(\d{1,2})/u);
  const monthDay = String(dateValue ?? "").match(/(\d{1,2})\s*月\s*(\d{1,2})\s*日/u);
  const year = date ? Number(date[1]) : now.getFullYear();
  const month = date ? Number(date[2]) : monthDay ? Number(monthDay[1]) : now.getMonth() + 1;
  const day = date ? Number(date[3]) : monthDay ? Number(monthDay[2]) : now.getDate();
  const timestamp = calendarTimestamp(year, month, day, hour, minute);
  if (timestamp === null) return null;
  // "12月31日" seen on January 1 is last year, not the coming December.
  if (!date && monthDay && timestamp > now.getTime() + 2 * 24 * 60 * 60 * 1000) {
    return calendarTimestamp(year - 1, month, day, hour, minute);
  }
  if (!date && !monthDay && timestamp > now.getTime() + 12 * 60 * 60 * 1000) {
    return timestamp - 24 * 60 * 60 * 1000;
  }
  return timestamp;
}

function parseTodayHotTopics(html) {
  const heading = /<h2\b[^>]*>\s*24h\s*AI\s*热点聚焦\s*<\/h2>/iu.exec(html);
  if (!heading) return [];
  const section = html.slice(heading.index + heading[0].length);
  const articles = [...section.matchAll(/<article\b[^>]*class=["'][^"']*group\/radar[^"']*["'][^>]*>([\s\S]*?)<\/article>/giu)];
  return articles.slice(0, 5).map((match, index) => {
    const markup = match[1];
    const markupText = htmlText(markup);
    const rankMatch = /<span\b[^>]*>([\s\S]*?)<\/span>/iu.exec(markup);
    const rankText = htmlText(rankMatch?.[1]);
    const anchorMatch = /<a\b([^>]*)>([\s\S]*?)<\/a>/iu.exec(markup);
    if (!anchorMatch) return null;
    const title = htmlText(anchorMatch[2]).slice(0, 300);
    if (!title) return null;
    const labels = [...markup.matchAll(/<span\b[^>]*>([\s\S]*?)<\/span>/giu)]
      .map((item) => htmlText(item[1]))
      .filter(Boolean);
    const category = labels.find((label) => label !== rankText && label !== "·" && !label.includes("🔥") && !/个信源$/u.test(label)) || "";
    const heatMatch = markupText.match(/🔥\s*(\d+)/u);
    const sourceCountMatch = markupText.match(/(\d+)\s*个信源/u);
    const href = readAttribute("<a" + anchorMatch[1] + ">", "href");
    return {
      id: "todayforai-hot:" + (href || index + 1),
      rank: Number(rankText) || index + 1,
      title,
      category,
      heat: heatMatch ? Number(heatMatch[1]) : null,
      sourceCount: sourceCountMatch ? Number(sourceCountMatch[1]) : null,
      url: safeLink(href, HOT_PAGE_URL, TODAY_BASE_URL),
    };
  }).filter(Boolean);
}

function parseTodayForAi(html) {
  // Day headers are elements whose whole text is "M月D日". Dates inside summaries are not.
  const sectionDates = [];
  for (const match of html.matchAll(/>\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日\s*</gu)) {
    sectionDates.push({ index: match.index, value: match[1] + "月" + match[2] + "日" });
  }
  const news = [];
  const cards = html.matchAll(/<li\b(?=[^>]*\bid=["']feed-card-([^"']+)["'])[^>]*>([\s\S]*?)<\/li>/giu);
  let sectionIndex = 0;
  let dateValue = "";
  for (const card of cards) {
    while (sectionIndex < sectionDates.length && sectionDates[sectionIndex].index < card.index) {
      dateValue = sectionDates[sectionIndex].value;
      sectionIndex += 1;
    }
    const cardId = text(card[1], 100);
    const markup = card[2];
    const articleMatch = /<article\b[^>]*>([\s\S]*?)<\/article>/iu.exec(markup);
    const article = articleMatch ? articleMatch[1] : markup;
    const titleMatch = /<h3\b[^>]*>[\s\S]*?<a\b([^>]*)>([\s\S]*?)<\/a>[\s\S]*?<\/h3>/iu.exec(article);
    if (!titleMatch) continue;
    const title = htmlText(titleMatch[2]).slice(0, 300);
    if (!title) continue;
    const href = readAttribute("<a" + titleMatch[1] + ">", "href");
    const timeMatch = /<time\b[^>]*>([\s\S]*?)<\/time>/iu.exec(markup);
    const publishedAt = timeMatch ? htmlText(timeMatch[1]).slice(0, 20) : "";
    const paragraphs = [...article.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/giu)];
    const subtitle = paragraphs.length > 1 ? htmlText(paragraphs[paragraphs.length - 1][1]).slice(0, 600) : "";
    const headerMatch = /<header\b[^>]*>([\s\S]*?)<\/header>/iu.exec(article);
    const header = headerMatch ? headerMatch[1] : "";
    const metadataDiv = /<div\b[^>]*>([\s\S]*?)<\/div>/iu.exec(header);
    const metadata = metadataDiv ? metadataDiv[1] : header;
    const labels = [...metadata.matchAll(/<span\b[^>]*>([\s\S]*?)<\/span>/giu)]
      .map((item) => htmlText(item[1]))
      .filter((value) => value && value !== "·");
    const tier = labels.find((value) => /^T[123]$/u.test(value)) || "";
    const scoreMatch = htmlText(header).match(/(\d{1,3})\s*分/u);
    const sourceName = labels.find((value) => value !== tier && !/^\d{1,3}\s*分$/u.test(value)) || "Today for AI";
    const category = labels.find((value) => value !== sourceName && value !== tier && !/^\d{1,3}\s*分$/u.test(value)) || "";
    news.push({
      id: "todayforai:" + (cardId || href || title),
      providerId: "todayforai",
      providerName: "Today for AI",
      title,
      subtitle,
      publishedAt,
      publishedAtDate: dateValue,
      publishedAtTs: parseClockTimestamp(publishedAt, dateValue),
      sourceName: sourceName.slice(0, 100),
      category: category.slice(0, 60),
      tier,
      score: scoreMatch ? Number(scoreMatch[1]) : null,
      url: safeLink(href, TODAY_PAGE_URL, TODAY_BASE_URL),
    });
  }
  const hotTopics = parseTodayHotTopics(html);
  if (!news.length && !hotTopics.length) throw new Error("Today for AI 页面没有识别到快讯或热点");
  news.sort((a, b) => (Number(b.publishedAtTs) || 0) - (Number(a.publishedAtTs) || 0));
  const updatedAt = new Date().toISOString();
  return { news: news.slice(0, 30), hotTopics, updatedAt };
}

async function fetchTodayForAi() {
  const response = await fetch(TODAY_PAGE_URL, {
    headers: { Accept: "text/html", "Accept-Language": "zh-CN,zh;q=0.9", "User-Agent": "Mozilla/5.0", Referer: TODAY_PAGE_URL },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error("Today for AI HTTP " + response.status);
  const data = parseTodayForAi(await response.text());
  const sourceStatus = [{
    id: "todayforai",
    name: "Today for AI",
    pageUrl: TODAY_PAGE_URL,
    available: data.news.length > 0 || data.hotTopics.length > 0,
    stale: false,
    error: "",
    count: data.news.length,
    updatedAt: data.updatedAt,
  }];
  return { ...data, sourceStatus, stale: false, error: "" };
}

async function getNews(refresh) {
  if (!refresh && cache && Date.now() - cacheAt < CACHE_TTL_MS) return cache;
  if (inflight) return inflight;
  const pending = fetchTodayForAi().then((value) => {
    cache = value;
    cacheAt = Date.now();
    return value;
  }).finally(() => {
    if (inflight === pending) inflight = undefined;
  });
  inflight = pending;
  return pending;
}

function statusHandler() {
  return async (req, res) => {
    if (req.method !== "GET") {
      json(res, 405, { error: "method not allowed" });
      return;
    }
    if (!isLoopbackRequest(req)) {
      json(res, 403, { error: "request-not-trusted" });
      return;
    }
    let refresh = false;
    try {
      refresh = new URL(req.url ?? "/", "http://localhost").searchParams.get("refresh") === "1";
    } catch {}
    try {
      json(res, 200, await getNews(refresh));
    } catch (error) {
      if (cache) {
        const message = String(error?.message ?? error).slice(0, 160);
        json(res, 200, {
          ...cache,
          stale: true,
          error: message,
          sourceStatus: cache.sourceStatus.map((source) => ({ ...source, stale: true, error: message })),
        });
        return;
      }
      json(res, 502, { error: String(error?.message ?? error).slice(0, 160) });
    }
  };
}

function apply(ctx) {
  ctx.inject(["webServer"], (webCtx) => {
    webCtx.effect(() => webCtx.webServer.register({
      kind: "exact",
      path: STATUS_PATH,
      handler: statusHandler(),
    }), "dsh-ai-news: status route");
  });
}

export { apply, name, parseTodayForAi, parseTodayHotTopics, safeLink, isLoopbackRequest, decodeHtml, parseClockTimestamp };
