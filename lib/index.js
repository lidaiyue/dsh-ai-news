import { applyTrustDecision, isLoopbackRequest } from "./request-trust.js";

const name = "dsh-ai-news";
const STATUS_PATH = "/plugins/dsh-ai-news/status";
const TODAY_BASE_URL = "https://todayforai.com";
const TODAY_PAGE_URL = TODAY_BASE_URL + "/zh/news";
const HOT_PAGE_URL = TODAY_BASE_URL + "/zh/hot";
const ALLOWED_UPSTREAM_HOSTS = new Set(["todayforai.com", "www.todayforai.com"]);
const CACHE_TTL_MS = 2 * 60 * 1000;
const REFRESH_COOLDOWN_MS = 15_000;
const FAILURE_BACKOFF_MS = 30_000;
const REQUEST_TIMEOUT_MS = 12_000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const UTC_PLUS_8_MS = 8 * 60 * 60 * 1000;
const MAX_HOT_TOPICS = 10;

function json(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(payload);
}


function safeLink(value, fallback = TODAY_PAGE_URL, base = TODAY_PAGE_URL) {
  if (typeof value !== "string") return fallback;
  try {
    const url = new URL(value, base);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : fallback;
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
  return String(value ?? "").replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/giu, (match, entity) => {
    const lower = entity.toLowerCase();
    if (Object.hasOwn(NAMED_ENTITIES, lower)) return NAMED_ENTITIES[lower];
    if (!lower.startsWith("#")) return match;
    const codePoint = lower.startsWith("#x")
      ? Number.parseInt(lower.slice(2), 16)
      : Number.parseInt(lower.slice(1), 10);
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
  const input = String(tag ?? "");
  const wanted = String(attribute ?? "").toLowerCase();
  if (!wanted) return "";
  let i = 0;
  const n = input.length;
  // Skip optional opening `<tagName`
  if (input[i] === "<") {
    i += 1;
    while (i < n && !/\s|>|\//u.test(input[i])) i += 1;
  }
  while (i < n) {
    while (i < n && /\s/u.test(input[i])) i += 1;
    if (i >= n || input[i] === ">" || input[i] === "/") break;
    const nameStart = i;
    while (i < n && !/[\s=/>]/u.test(input[i])) i += 1;
    const attrName = input.slice(nameStart, i).toLowerCase();
    while (i < n && /\s/u.test(input[i])) i += 1;
    let value = "";
    if (input[i] === "=") {
      i += 1;
      while (i < n && /\s/u.test(input[i])) i += 1;
      const quote = input[i];
      if (quote === '"' || quote === "'") {
        i += 1;
        const valStart = i;
        const close = input.indexOf(quote, i);
        if (close === -1) {
          value = input.slice(valStart);
          i = n;
        } else {
          value = input.slice(valStart, close);
          i = close + 1;
        }
      } else {
        const valStart = i;
        while (i < n && !/[\s>]/u.test(input[i])) i += 1;
        value = input.slice(valStart, i);
      }
    }
    if (attrName === wanted) return decodeHtml(value);
  }
  return "";
}

function spanLabels(markup) {
  return [...String(markup).matchAll(/<span\b[^>]*>([\s\S]*?)<\/span>/giu)]
    .map((item) => htmlText(item[1]))
    .filter(Boolean);
}

function pickCategory(labels, rankText) {
  return labels.find((label) => (
    label !== rankText && label !== "·" && !label.includes("🔥")
    && !/(?:个)?信源$/u.test(label) && !/热度$/u.test(label)
  )) || "";
}

function makeHotTopic(idSuffix, rank, title, category, heat, sourceCount, href) {
  return {
    id: "todayforai-hot:" + idSuffix,
    rank,
    title,
    category,
    heat,
    sourceCount,
    url: safeLink(href, HOT_PAGE_URL, TODAY_BASE_URL),
  };
}

function calendarTimestamp(year, month, day, hour, minute) {
  const timestamp = Date.UTC(year, month - 1, day, hour - 8, minute);
  if (!Number.isFinite(timestamp)) return null;
  const check = new Date(timestamp + UTC_PLUS_8_MS);
  // Date.UTC overflows invalid days (Feb 31 -> Mar 3). Require the calendar fields to stick.
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
  return timestamp;
}

function parseClockTimestamp(clockValue, dateValue, now = new Date()) {
  const clock = String(clockValue ?? "").match(/(?:^|\D)(\d{1,2}):(\d{2})(?:\D|$)/u);
  if (!clock) return null;
  const hour = Number(clock[1]);
  const minute = Number(clock[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  const nowUtc8 = new Date(now.getTime() + UTC_PLUS_8_MS);
  const date = String(dateValue ?? "").match(/(\d{4})[-/.年]\s*(\d{1,2})[-/.月]\s*(\d{1,2})/u);
  const monthDay = String(dateValue ?? "").match(/(\d{1,2})\s*月\s*(\d{1,2})\s*日/u);
  const year = date ? Number(date[1]) : nowUtc8.getUTCFullYear();
  const month = date ? Number(date[2]) : monthDay ? Number(monthDay[1]) : nowUtc8.getUTCMonth() + 1;
  const day = date ? Number(date[3]) : monthDay ? Number(monthDay[2]) : nowUtc8.getUTCDate();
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

function extractHotHeat(markup, markupText) {
  const labeled = markupText.match(/🔥\s*(\d+(?:\.\d+)?)|(\d+(?:\.\d+)?)\s*热度/u);
  if (labeled) return Number(labeled[1] ?? labeled[2]);
  const monoNumbers = [...markup.matchAll(/<span\b([^>]*)>\s*(\d+(?:\.\d+)?)\s*<\/span>/giu)]
    .filter((match) => {
      const cls = readAttribute("<span" + match[1] + ">", "class");
      return /\bfont-mono\b/u.test(cls) && /\bfont-(?:extra)?bold\b/u.test(cls) && !cls.includes("--rank-");
    });
  if (monoNumbers.length) return Number(monoNumbers[monoNumbers.length - 1][2]);
  return null;
}

function parseHotBoardCard(markup, fallbackRank) {
  const titleMatch = /<h[23]\b[^>]*>[\s\S]*?<a\b([^>]*)>([\s\S]*?)<\/a>[\s\S]*?<\/h[23]>/iu.exec(markup);
  if (!titleMatch) return null;
  const title = htmlText(titleMatch[2]).slice(0, 300);
  if (!title) return null;
  const href = readAttribute("<a" + titleMatch[1] + ">", "href");
  const markupText = htmlText(markup);
  const noRankMatch = markupText.match(/\bNO\.\s*(\d+)/iu);
  const leadingRankMatch = /^\s*<span\b[^>]*>\s*(\d+)\s*<\/span>/iu.exec(markup);
  const rank = Number(noRankMatch?.[1] ?? leadingRankMatch?.[1]) || fallbackRank;
  const sourceCountMatch = markupText.match(/(\d+)\s*(?:个)?信源/u);
  return makeHotTopic(
    href || rank,
    rank,
    title,
    "",
    extractHotHeat(markup, markupText),
    sourceCountMatch ? Number(sourceCountMatch[1]) : null,
    href
  );
}

function decodeFlightStream(html) {
  let stream = "";
  const pattern = /self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/gu;
  for (const match of String(html ?? "").matchAll(pattern)) {
    try {
      stream += JSON.parse(match[1]);
    } catch {}
  }
  return stream;
}

function extractJsonArray(stream, key, predicate) {
  const marker = "\"" + key + "\":";
  let from = 0;
  let attempts = 0;
  const maxAttempts = 128;
  let scanned = 0;
  const maxScanned = Math.max(stream.length * 4, 65_536);
  while (from < stream.length && attempts < maxAttempts && scanned < maxScanned) {
    const index = stream.indexOf(marker, from);
    if (index < 0) return null;
    attempts += 1;
    let start = index + marker.length;
    while (start < stream.length && /\s/u.test(stream[start])) start += 1;
    if (stream[start] !== "[") {
      from = start;
      continue;
    }
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let cursor = start; cursor < stream.length; cursor += 1) {
      scanned += 1;
      if (scanned > maxScanned) return null;
      const char = stream[cursor];
      if (inString) {
        if (escaped) escaped = false;
        else if (char === "\\") escaped = true;
        else if (char === "\"") inString = false;
        continue;
      }
      if (char === "\"") inString = true;
      else if (char === "[") depth += 1;
      else if (char === "]") {
        depth -= 1;
        if (depth === 0) {
          try {
            const parsed = JSON.parse(stream.slice(start, cursor + 1));
            if (Array.isArray(parsed) && (typeof predicate !== "function" || predicate(parsed))) return parsed;
          } catch {}
          break;
        }
      }
    }
    from = start + 1;
  }
  return null;
}

function isNewsItemRecord(entry) {
  if (!entry || typeof entry !== "object") return false;
  const hasTitle = typeof entry.title === "string" || typeof entry.title_zh === "string" || typeof entry.title_en === "string";
  const hasNewsField = typeof entry.url === "string" || typeof entry.published_at === "string" || typeof entry.source_name === "string" || typeof entry.summary_zh === "string";
  return hasTitle && hasNewsField;
}

function isHotTopicRecord(entry) {
  if (!entry || typeof entry !== "object") return false;
  const hasTitle = typeof entry.title === "string" || typeof entry.title_en === "string";
  const hasHotField = typeof entry.public_id === "string" || typeof entry.publicId === "string" || typeof entry.url === "string"
    || typeof entry.rank === "number" || typeof entry.heat === "number"
    || typeof entry.source_count === "number" || typeof entry.sourceCount === "number";
  return hasTitle && hasHotField;
}

const CATEGORY_LABELS = {
  agent: "智能体",
  agents: "智能体",
  compute: "算力",
  hardware: "硬件",
  industry: "行业",
  llm: "大模型",
  model: "模型",
  multimodal: "多模态",
  open_source: "开源",
  opensource: "开源",
  policy: "政策",
  product: "产品",
  research: "研究",
  robotics: "机器人",
  safety: "安全",
  science: "科学",
  tools: "工具",
  video: "视频",
};

function categoryLabel(value) {
  const raw = text(value, 60);
  if (!raw) return "";
  return CATEGORY_LABELS[raw.toLowerCase()] || raw;
}

function formatUtc8Clock(date) {
  const shifted = new Date(date.getTime() + UTC_PLUS_8_MS);
  const pad = (value) => String(value).padStart(2, "0");
  return pad(shifted.getUTCHours()) + ":" + pad(shifted.getUTCMinutes());
}

function formatUtc8Date(date) {
  const shifted = new Date(date.getTime() + UTC_PLUS_8_MS);
  return (shifted.getUTCMonth() + 1) + "月" + shifted.getUTCDate() + "日";
}

function finiteNumber(value) {
  if (typeof value !== "number" && (typeof value !== "string" || value.trim() === "")) return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function parseFlightNews(html) {
  const stream = decodeFlightStream(html);
  if (!stream) return [];
  const items = extractJsonArray(stream, "items", (arr) => arr.some(isNewsItemRecord));
  if (!items) return [];
  const news = [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const title = text(item.title || item.title_zh || item.title_en, 300);
    if (!title) continue;
    const summary = text(item.summary_zh || item.summary || item.excerpt || "", 600);
    const score = finiteNumber(item.score);
    const publishedAt = item.published_at;
    const publishedDate = typeof publishedAt === "string" && publishedAt ? new Date(publishedAt) : null;
    const validDate = publishedDate && Number.isFinite(publishedDate.getTime()) ? publishedDate : null;
    news.push({
      id: "todayforai:" + text(item.id || item.url || title, 100),
      providerId: "todayforai",
      providerName: "Today for AI",
      title,
      subtitle: summary,
      publishedAt: validDate ? formatUtc8Clock(validDate) : "",
      publishedAtDate: validDate ? formatUtc8Date(validDate) : "",
      publishedAtTs: validDate ? validDate.getTime() : null,
      sourceName: text(item.source_name || "Today for AI", 100),
      category: categoryLabel(item.category),
      tier: text(item.source_tier || "", 10),
      score,
      url: safeLink(item.url, TODAY_PAGE_URL, TODAY_BASE_URL),
    });
  }
  return news;
}

function parseStoryTopics(stories) {
  const topics = [];
  const seen = new Set();
  for (let index = 0; index < stories.length; index += 1) {
    const story = stories[index];
    if (!story || typeof story !== "object") continue;
    const title = text(story.title || story.title_en, 300);
    if (!title) continue;
    const publicId = text(story.public_id || story.publicId || "", 100);
    const href = typeof story.url === "string" && story.url ? story.url : publicId ? "/zh/story/" + encodeURIComponent(publicId) : "";
    const id = "todayforai-hot:" + (href || story.id || story.rank || index + 1);
    if (seen.has(id)) continue;
    seen.add(id);
    const rank = finiteNumber(story.rank);
    const heat = finiteNumber(story.heat);
    const sourceCount = finiteNumber(story.source_count ?? story.sourceCount);
    topics.push({
      id,
      rank: rank !== null && rank > 0 ? rank : index + 1,
      title,
      category: categoryLabel(story.category),
      heat,
      sourceCount,
      url: safeLink(href, HOT_PAGE_URL, TODAY_BASE_URL),
    });
  }
  return topics.sort((a, b) => a.rank - b.rank).slice(0, MAX_HOT_TOPICS);
}

function parseFlightHotTopics(html) {
  const stream = decodeFlightStream(html);
  if (!stream) return [];
  const stories = extractJsonArray(stream, "stories", (arr) => arr.some(isHotTopicRecord))
    || extractJsonArray(stream, "radar", (arr) => arr.some(isHotTopicRecord));
  return stories ? parseStoryTopics(stories) : [];
}

function parseTodayHotBoard(html) {
  const flightTopics = parseFlightHotTopics(html);
  if (flightTopics.length) return flightTopics;
  if (!/<h1\b[^>]*>\s*AI\s*全网热点榜\s*<\/h1>/iu.test(html)) return [];
  const mainMatch = /<main\b[^>]*>([\s\S]*?)<\/main>/iu.exec(html);
  const content = mainMatch ? mainMatch[1] : html;
  const items = [];
  const seen = new Set();
  const push = (item) => {
    if (!item || seen.has(item.id)) return;
    seen.add(item.id);
    items.push(item);
  };
  for (const match of content.matchAll(/<article\b[^>]*>([\s\S]*?)<\/article>/giu)) {
    push(parseHotBoardCard(match[1], items.length + 1));
  }
  for (const list of content.matchAll(/<ol\b[^>]*>([\s\S]*?)<\/ol>/giu)) {
    for (const row of list[1].matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/giu)) {
      push(parseHotBoardCard(row[1], items.length + 1));
    }
  }
  return items.sort((a, b) => a.rank - b.rank).slice(0, MAX_HOT_TOPICS);
}

function parseRadarAnchor(attrs, markup, index) {
  const href = readAttribute("<a" + attrs + ">", "href");
  const markupText = htmlText(markup);
  const rankMatch = /^\s*<span\b[^>]*>([\s\S]*?)<\/span>/iu.exec(markup);
  const rankText = htmlText(rankMatch?.[1]);
  const titleMatch = /<div\b[^>]*>\s*<span\b[^>]*>([\s\S]*?)<\/span>/iu.exec(markup);
  const title = htmlText(titleMatch?.[1]).slice(0, 300);
  if (!title) return null;
  const metaDivMatch = /<div\b[^>]*>\s*<span\b[^>]*>[\s\S]*?<\/span>\s*<div\b[^>]*>([\s\S]*?)<\/div>/iu.exec(markup);
  const labels = spanLabels(metaDivMatch?.[1] || "");
  const sourceCountMatch = markupText.match(/(\d+)\s*(?:个)?信源/u);
  return makeHotTopic(
    href || index + 1,
    Number(rankText) || index + 1,
    title,
    pickCategory(labels, rankText),
    extractHotHeat(markup, markupText),
    sourceCountMatch ? Number(sourceCountMatch[1]) : null,
    href
  );
}

function parseArticleHotTopic(markup, index) {
  const markupText = htmlText(markup);
  const rankMatch = /^\s*<span\b[^>]*>([\s\S]*?)<\/span>/iu.exec(markup);
  const rankText = htmlText(rankMatch?.[1]);
  const anchorMatch = /<a\b([^>]*)>([\s\S]*?)<\/a>/iu.exec(markup);
  if (!anchorMatch) return null;
  const title = htmlText(anchorMatch[2]).slice(0, 300);
  if (!title) return null;
  const labels = spanLabels(markup);
  const sourceCountMatch = markupText.match(/(\d+)\s*(?:个)?信源/u);
  const href = readAttribute("<a" + anchorMatch[1] + ">", "href");
  return makeHotTopic(
    href || index + 1,
    Number(rankText) || index + 1,
    title,
    pickCategory(labels, rankText),
    extractHotHeat(markup, markupText),
    sourceCountMatch ? Number(sourceCountMatch[1]) : null,
    href
  );
}

function parseTodayHotTopics(html) {
  const flightTopics = parseFlightHotTopics(html);
  if (flightTopics.length) return flightTopics;
  const heading = /<h[12]\b[^>]*id=["']news-hot-radar["'][^>]*>[\s\S]*?<\/h[12]>|<h[12]\b[^>]*>\s*(?:24h\s*AI\s*热点聚焦|AI\s*全网热点榜)\s*<\/h[12]>/iu.exec(html);
  if (!heading) return parseTodayHotBoard(html);
  const afterHeading = html.slice(heading.index + heading[0].length);
  const sectionEnd = afterHeading.search(/<\/section>/iu);
  const section = sectionEnd >= 0 ? afterHeading.slice(0, sectionEnd) : afterHeading;

  const parseLinks = (links) => {
    if (!links.length) return null;
    const parsed = links.slice(0, MAX_HOT_TOPICS).map((match, index) => parseRadarAnchor(match[1], match[2], index)).filter(Boolean);
    return parsed.length ? parsed : null;
  };
  const radarLinks = [...section.matchAll(/<a\b([^>]*\bclass=["'][^"']*group\/radar[^"']*["'][^>]*)>([\s\S]*?)<\/a>/giu)];
  const radarParsed = parseLinks(radarLinks);
  if (radarParsed) return radarParsed;

  const listMatch = /<ol\b[^>]*>([\s\S]*?)<\/ol>/iu.exec(section);
  const listLinks = listMatch
    ? [...listMatch[1].matchAll(/<li\b[^>]*>\s*<a\b([^>]*)>([\s\S]*?)<\/a>\s*<\/li>/giu)]
    : [];
  const listParsed = parseLinks(listLinks);
  if (listParsed) return listParsed;

  const articles = [...section.matchAll(/<article\b[^>]*class=["'][^"']*group\/radar[^"']*["'][^>]*>([\s\S]*?)<\/article>/giu)];
  if (articles.length) {
    return articles.slice(0, MAX_HOT_TOPICS).map((match, index) => parseArticleHotTopic(match[1], index)).filter(Boolean);
  }

  return parseTodayHotBoard(html);
}

function stripNonContentBlocks(html) {
  return String(html ?? "").replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/giu, "");
}

function parseTodayNewsHtml(contentHtml) {
  // Day headers are elements whose whole text is "M月D日". Dates inside summaries are not.
  const sectionDates = [];
  for (const match of contentHtml.matchAll(/>\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日\s*</gu)) {
    sectionDates.push({ index: match.index, value: match[1] + "月" + match[2] + "日" });
  }
  const news = [];
  const cards = contentHtml.matchAll(/<li\b(?=[^>]*\bid=["']feed-card-([^"']+)["'])[^>]*>([\s\S]*?)<\/li>/giu);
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
  return news;
}

function parseTodayForAi(html) {
  const flightNews = parseFlightNews(html);
  const flightHotTopics = parseFlightHotTopics(html);
  const contentHtml = !flightNews.length || !flightHotTopics.length ? stripNonContentBlocks(html) : "";
  const news = flightNews.length ? flightNews : parseTodayNewsHtml(contentHtml);
  const hotTopics = flightHotTopics.length ? flightHotTopics : parseTodayHotTopics(contentHtml);
  if (!news.length && !hotTopics.length) throw new Error("Today for AI 页面没有识别到快讯或热点");
  news.sort((a, b) => (Number(b.publishedAtTs) || 0) - (Number(a.publishedAtTs) || 0));
  const updatedAt = new Date().toISOString();
  return { news: news.slice(0, 30), hotTopics, updatedAt };
}

async function readBoundedText(response, maxBytes = MAX_RESPONSE_BYTES) {
  const contentLength = Number(response.headers?.get?.("content-length") || 0);
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await response.body?.cancel?.().catch(() => {});
    throw new Error("Today for AI 响应体过大");
  }
  if (!response.body || typeof response.body.getReader !== "function") {
    const body = await response.text();
    if (Buffer.byteLength(body, "utf8") > maxBytes) throw new Error("Today for AI 响应体过大");
    return body;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let totalBytes = 0;
  let result = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error("Today for AI 响应体过大");
      }
      result += decoder.decode(value, { stream: true });
    }
    result += decoder.decode();
    return result;
  } finally {
    reader.releaseLock();
  }
}

async function fetchTodayHtml(url, fetchImpl = fetch, options = {}) {
  let currentUrl = url;
  const signal = options.signal ?? AbortSignal.timeout(options.timeoutMs ?? REQUEST_TIMEOUT_MS);
  for (let hop = 0; hop <= 5; hop += 1) {
    const response = await fetchImpl(currentUrl, {
      redirect: "manual",
      headers: { Accept: "text/html", "Accept-Language": "zh-CN,zh;q=0.9", "User-Agent": "Mozilla/5.0", Referer: currentUrl },
      signal,
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers?.get?.("location");
      await response.body?.cancel?.().catch(() => {});
      if (!location) throw new Error("Today for AI 重定向缺少 Location");
      const nextUrl = new URL(location, currentUrl);
      if (
        nextUrl.protocol !== "https:"
        || (nextUrl.port !== "" && nextUrl.port !== "443")
        || !ALLOWED_UPSTREAM_HOSTS.has(nextUrl.hostname.toLowerCase())
      ) {
        throw new Error("Today for AI 重定向到非受信任域名");
      }
      if (hop === 5) throw new Error("Today for AI 重定向次数过多");
      currentUrl = nextUrl.toString();
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel?.().catch(() => {});
      throw new Error("Today for AI HTTP " + response.status);
    }
    return readBoundedText(response);
  }
  throw new Error("Today for AI 重定向次数过多");
}

async function fetchTodayForAi(fetchImpl = fetch, timeoutMs = REQUEST_TIMEOUT_MS) {
  const signal = AbortSignal.timeout(timeoutMs);
  const [newsRes, hotRes] = await Promise.allSettled([
    fetchTodayHtml(TODAY_PAGE_URL, fetchImpl, { signal }),
    fetchTodayHtml(HOT_PAGE_URL, fetchImpl, { signal }),
  ]);
  if (newsRes.status === "rejected") throw newsRes.reason;
  const data = parseTodayForAi(newsRes.value);
  if (hotRes.status === "fulfilled") {
    try {
      const hotTopics = parseTodayHotBoard(hotRes.value);
      if (hotTopics.length > data.hotTopics.length) data.hotTopics = hotTopics;
    } catch {}
  }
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

function makeStalePayload(cached, message) {
  return {
    ...cached,
    stale: true,
    error: message,
    sourceStatus: cached.sourceStatus.map((source) => ({ ...source, stale: true, error: message })),
  };
}

function createNewsStore(fetcher = fetchTodayForAi, options = {}) {
  const cacheTtlMs = options.cacheTtlMs ?? CACHE_TTL_MS;
  const refreshCooldownMs = options.refreshCooldownMs ?? REFRESH_COOLDOWN_MS;
  const failureBackoffMs = options.failureBackoffMs ?? FAILURE_BACKOFF_MS;
  const nowFn = options.now ?? (() => Date.now());

  let cache;
  let cacheAt = 0;
  let lastFailedAt = 0;
  let lastError = "";
  let inflight;

  async function getNews(refresh) {
    const now = nowFn();
    if (!refresh && cache && now - cacheAt < cacheTtlMs) return cache;
    if (refresh && cache && now - cacheAt < refreshCooldownMs) return cache;
    if (lastFailedAt && now - lastFailedAt < failureBackoffMs) {
      if (cache) return makeStalePayload(cache, lastError);
      throw new Error(lastError || "upstream unavailable");
    }
    if (inflight) return inflight;
    const pending = Promise.resolve().then(() => fetcher()).then((value) => {
      cache = value;
      cacheAt = nowFn();
      lastFailedAt = 0;
      lastError = "";
      return value;
    }, (error) => {
      lastFailedAt = nowFn();
      lastError = String(error?.message ?? error).slice(0, 160);
      throw error;
    }).finally(() => {
      if (inflight === pending) inflight = undefined;
    });
    inflight = pending;
    return pending;
  }

  return {
    getNews,
    getCache: () => cache,
  };
}

function wantsRefresh(req) {
  return String((req.headers && req.headers["x-dsh-ai-news-refresh"]) || "") === "1";
}

function statusHandler(ctx, store = createNewsStore()) {
  return async (req, res, peer) => {
    if (req.method !== "GET") {
      json(res, 405, { error: "method not allowed" });
      return;
    }
    if (!applyTrustDecision(req, res, ctx, json, peer)) return;
    const refresh = wantsRefresh(req);
    try {
      json(res, 200, await store.getNews(refresh));
    } catch (error) {
      const cached = store.getCache();
      const message = String(error?.message ?? error).slice(0, 160);
      if (cached) {
        json(res, 200, makeStalePayload(cached, message));
        return;
      }
      json(res, 502, { error: message });
    }
  };
}

function apply(ctx) {
  const store = createNewsStore();
  ctx.inject(["webServer"], (webCtx) => {
    webCtx.effect(() => webCtx.webServer.register({
      kind: "exact",
      path: STATUS_PATH,
      handler: statusHandler(ctx, store),
    }), "dsh-ai-news: status route");
  });
}

export { apply, name, createNewsStore, extractJsonArray, fetchTodayForAi, fetchTodayHtml, readBoundedText, statusHandler, parseTodayForAi, parseTodayHotTopics, parseTodayHotBoard, safeLink, isLoopbackRequest, decodeHtml, parseClockTimestamp, wantsRefresh };
