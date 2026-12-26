window.__ModuleLoader__.load({
  id: "@lidaiyue/dsh-ai-news",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;

    let React = require("react");
    if (React === null || typeof React !== "object") throw new Error("dsh-ai-news: react is unavailable");
    if (React.useState === undefined && React.default !== undefined && typeof React.default === "object") React = React.default;

    const STATUS_PATH = "/plugins/dsh-ai-news/status";
    const NEWS_PAGE_URL = "https://todayforai.com/zh/news";
    const HOT_PAGE_URL = "https://todayforai.com/zh/hot";
    const REFRESH_MS = 15 * 60 * 1000;
    const ROTATE_MS = 45_000;
    const listeners = new Set();
    let newsData = { news: [], hotTopics: [], sourceStatus: [], updatedAt: null, error: "", stale: false };
    let pending;
    let pendingIsRefresh = false;
    let refreshQueued = false;
    let lastLoadedAt = 0;
    let refreshTimer = 0;
    let onVisibilityChange = null;

    const CSS = [
      ".dsh-ai-news { display:inline-flex; align-items:center; min-width:0; }",
      ".dsh-ai-news-hover { position:relative; display:inline-flex; align-items:center; min-width:0; }",
      ".dsh-ai-news-ticker { box-sizing:border-box; display:flex; align-items:center; gap:7px; width:210px; max-width:28vw; min-width:116px; margin:0; padding:4px 8px; border:1px solid var(--dsw-alias-border-l2); border-radius:7px; background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-primary); font:inherit; font-size:12px; font-weight:500; line-height:16px; text-decoration:none; white-space:nowrap; overflow:hidden; position:relative; z-index:1; transition:background-color .12s, border-color .12s; }",
      ".dsh-ai-news-ticker:hover { z-index:2; background:var(--dsw-alias-interactive-bg-hover); }",
      ".dsh-ai-news-ticker:focus-visible { z-index:2; outline:2px solid var(--dsw-alias-brand-primary); outline-offset:1px; }",
      ".dsh-ai-news-live { flex:none; width:6px; height:6px; border-radius:50%; background:var(--dsw-alias-brand-primary, #4568ff); }",
      ".dsh-ai-news-title { display:block; flex:1 1 0; min-width:0; overflow:hidden; white-space:nowrap; }",
      ".dsh-ai-news-track { display:flex; flex:0 0 max-content; width:max-content; white-space:nowrap; will-change:transform; transform:translate3d(0,0,0); animation-name:dsh-ai-news-marquee; animation-duration:var(--dsh-ai-news-duration, 30s); animation-timing-function:linear; animation-iteration-count:infinite; animation-play-state:running; }",
      ".dsh-ai-news-track[data-hidden=true] { animation-play-state:paused; }",
      ".dsh-ai-news-copy { display:flex; align-items:center; flex:0 0 auto; box-sizing:border-box; min-width:180px; padding-right:30px; }",
      ".dsh-ai-news-copy-title { color:var(--dsw-alias-label-primary); font-weight:500; }",
      "@keyframes dsh-ai-news-marquee { from { transform:translate3d(0,0,0); } to { transform:translate3d(-50%,0,0); } }",
      ".dsh-ai-news-panel { box-sizing:border-box; display:none; position:absolute; top:calc(100% + 6px); right:0; z-index:50; width:350px; max-width:calc(100vw - 16px); max-height:min(76vh, 640px); overflow:auto; padding:6px; border:1px solid var(--dsw-alias-border-l2); border-radius:8px; background:var(--dsw-alias-bg-layer-1); box-shadow:0 4px 16px rgba(0,0,0,.18); color:var(--dsw-alias-label-primary); }",
      ".dsh-ai-news-panel::before { content:''; position:absolute; left:0; right:0; top:-7px; height:8px; }",
      ".dsh-ai-news-hover:hover .dsh-ai-news-panel, .dsh-ai-news-hover:focus-within .dsh-ai-news-panel, .dsh-ai-news-panel:hover { display:block; }",
      ".dsh-ai-news-panel-top { display:flex; align-items:center; justify-content:space-between; gap:8px; padding:2px 2px 6px; border-bottom:1px solid var(--dsw-alias-border-l2); }",
      ".dsh-ai-news-panel-title { min-width:0; color:var(--dsw-alias-label-primary); font-size:12px; font-weight:650; line-height:17px; }",
      ".dsh-ai-news-panel-actions { display:flex; align-items:center; justify-content:flex-end; gap:6px; flex:none; }",
      ".dsh-ai-news-panel-updated { color:var(--dsw-alias-label-secondary); font-size:10px; line-height:15px; white-space:nowrap; font-variant-numeric:tabular-nums; }",
      ".dsh-ai-news-refresh { padding:2px 5px; border:0; border-radius:5px; background:transparent; color:var(--dsw-alias-label-secondary); font:inherit; font-size:11px; line-height:16px; cursor:pointer; }",
      ".dsh-ai-news-refresh:hover { background:var(--dsw-alias-interactive-bg-hover); color:var(--dsw-alias-label-primary); }",
      ".dsh-ai-news-refresh:disabled { opacity:.55; cursor:progress; }",
      ".dsh-ai-news-section { min-width:0; }",
      ".dsh-ai-news-heading { display:flex; align-items:center; justify-content:space-between; gap:8px; margin:0; padding:6px 2px 4px; color:var(--dsw-alias-label-primary); font-size:12px; font-weight:650; line-height:17px; }",
      ".dsh-ai-news-more { flex:none; color:var(--dsw-alias-label-secondary); font-size:10px; font-weight:500; text-decoration:none; white-space:nowrap; }",
      ".dsh-ai-news-more:hover { color:var(--dsw-alias-label-primary); text-decoration:underline; }",
      ".dsh-ai-news-list { display:flex; flex-direction:column; gap:1px; }",
      ".dsh-ai-news-hot { display:grid; grid-template-columns:39px minmax(0,1fr); align-items:start; gap:7px; padding:4px 3px; border-radius:5px; color:inherit; font-size:12px; line-height:16px; text-decoration:none; transition:background-color .12s; }",
      ".dsh-ai-news-hot:hover, .dsh-ai-news-item:hover { background:var(--dsw-alias-interactive-bg-hover); }",
      ".dsh-ai-news-rank { display:flex; flex:none; align-items:center; justify-content:center; box-sizing:border-box; width:20px; height:20px; overflow:hidden; border-radius:4px; background:var(--dsw-alias-bg-layer-2, var(--dsw-alias-border-l2)); color:var(--dsw-alias-label-secondary); font-size:10px; font-variant-numeric:tabular-nums; font-weight:700; }",
      ".dsh-ai-news-rank[data-rank=1] { background:rgba(245,158,11,.16); color:#d97706; }",
      ".dsh-ai-news-rank[data-rank=2] { background:rgba(249,115,22,.14); color:#ea580c; }",
      ".dsh-ai-news-rank[data-rank=3] { background:rgba(244,63,94,.12); color:#e11d48; }",
      ".dsh-ai-news-hot-copy { display:flex; flex-direction:column; gap:2px; min-width:0; }",
      ".dsh-ai-news-hot-title { display:block; overflow:hidden; color:var(--dsw-alias-label-primary); font-size:12px; font-weight:500; line-height:16px; text-overflow:ellipsis; white-space:nowrap; }",
      ".dsh-ai-news-hot-meta { overflow:hidden; color:var(--dsw-alias-label-secondary); font-size:10px; line-height:14px; text-overflow:ellipsis; white-space:nowrap; }",
      ".dsh-ai-news-hot-heat { color:#e97816; font-variant-numeric:tabular-nums; font-weight:600; }",
      ".dsh-ai-news-item { display:grid; grid-template-columns:39px minmax(0,1fr); align-items:start; gap:7px; padding:4px 3px; border-radius:5px; color:inherit; font-size:12px; line-height:16px; text-decoration:none; transition:background-color .12s; }",
      ".dsh-ai-news-time { color:var(--dsw-alias-label-secondary); font-size:11px; font-variant-numeric:tabular-nums; line-height:17px; text-align:right; white-space:nowrap; }",
      ".dsh-ai-news-item-copy { display:flex; flex-direction:column; gap:2px; min-width:0; }",
      ".dsh-ai-news-item-title { display:block; overflow:hidden; color:var(--dsw-alias-label-primary); font-size:12px; font-weight:500; line-height:16px; text-overflow:ellipsis; white-space:nowrap; }",
      ".dsh-ai-news-item-source { overflow:hidden; color:var(--dsw-alias-label-secondary); font-size:10px; line-height:14px; text-overflow:ellipsis; white-space:nowrap; }",
      ".dsh-ai-news-status { padding:7px 4px; color:var(--dsw-alias-label-secondary); font-size:11px; line-height:16px; text-align:center; }",
      ".dsh-ai-news-status[data-kind=error] { color:var(--dsw-alias-state-error-primary, #d44); }",
      ".dsh-ai-news-warning { margin:4px 2px 0; color:var(--dsw-alias-label-secondary); font-size:10px; line-height:14px; }",
      "@media (prefers-reduced-motion: reduce) { .dsh-ai-news-track { animation:none; transform:none; width:100%; } .dsh-ai-news-copy[aria-hidden=true] { display:none; } .dsh-ai-news-copy { min-width:0; max-width:100%; padding-right:0; } .dsh-ai-news-copy-title { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; } }",
      "@media (max-width:640px) { .dsh-ai-news-ticker { width:150px; max-width:40vw; } .dsh-ai-news-panel { right:-6px; } .dsh-ai-news-copy { min-width:120px; } }",
    ].join("\n");

    function emit() {
      listeners.forEach((listener) => { try { listener(); } catch {} });
    }

    async function load(refresh) {
      if (pending) {
        if (refresh && !pendingIsRefresh) refreshQueued = true;
        return pending;
      }
      const url = new URL(STATUS_PATH, window.location.origin);
      const fetchOptions = { headers: { Accept: "application/json" }, cache: "no-store" };
      if (refresh) fetchOptions.headers["x-dsh-ai-news-refresh"] = "1";
      if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
        fetchOptions.signal = AbortSignal.timeout(15_000);
      }
      pendingIsRefresh = refresh === true;
      const run = (async () => {
        newsData = { ...newsData, loading: true, error: "" };
        emit();
        try {
          const response = await fetch(url, fetchOptions);
          if (!response.ok) {
            const errBody = await response.json().catch(() => ({}));
            throw new Error(errBody.error || "HTTP " + response.status);
          }
          const body = await response.json();
          if (!body || typeof body !== "object") throw new Error("响应格式无效");
          newsData = {
            news: Array.isArray(body.news) ? body.news : [],
            hotTopics: Array.isArray(body.hotTopics) ? body.hotTopics : [],
            sourceStatus: Array.isArray(body.sourceStatus) ? body.sourceStatus : [],
            updatedAt: body.updatedAt || new Date().toISOString(),
            stale: body.stale === true,
            error: body.error || "",
            loading: false,
          };
          if (!body.stale) lastLoadedAt = Date.now();
        } catch (error) {
          newsData = {
            ...newsData,
            loading: false,
            stale: newsData.news.length > 0 || newsData.hotTopics.length > 0,
            error: String(error?.message ?? error).slice(0, 160),
          };
        } finally {
          const chainRefresh = pending === run && refreshQueued;
          if (pending === run) {
            pending = undefined;
            pendingIsRefresh = false;
          }
          if (chainRefresh) refreshQueued = false;
          if (chainRefresh) load(true);
          else emit();
        }
        return newsData;
      })();
      pending = run;
      return run;
    }

    const visibilityListeners = new Set();
    let sharedVisHandler = null;
    function subscribeVisibility(listener) {
      visibilityListeners.add(listener);
      if (!sharedVisHandler && typeof document !== "undefined") {
        sharedVisHandler = () => {
          for (const fn of visibilityListeners) fn(document.hidden);
        };
        document.addEventListener("visibilitychange", sharedVisHandler);
      }
      return () => {
        visibilityListeners.delete(listener);
        if (visibilityListeners.size === 0 && sharedVisHandler && typeof document !== "undefined") {
          document.removeEventListener("visibilitychange", sharedVisHandler);
          sharedVisHandler = null;
        }
      };
    }

    function startAutoRefresh() {
      if (refreshTimer) return;
      refreshTimer = window.setInterval(() => {
        if (!document.hidden) load(false);
      }, REFRESH_MS);
      onVisibilityChange = subscribeVisibility((isHidden) => {
        if (!isHidden && Date.now() - lastLoadedAt >= REFRESH_MS) load(false);
      });
    }

    function stopAutoRefresh() {
      if (refreshTimer) {
        window.clearInterval(refreshTimer);
        refreshTimer = 0;
      }
      if (onVisibilityChange) {
        onVisibilityChange();
        onVisibilityChange = null;
      }
    }

    function useNews() {
      const [, update] = React.useState(0);
      React.useEffect(() => {
        const listener = () => update((value) => value + 1);
        const startLifecycle = listeners.size === 0;
        listeners.add(listener);
        if (startLifecycle) startAutoRefresh();
        if (lastLoadedAt === 0 || Date.now() - lastLoadedAt >= REFRESH_MS) load(false);
        return () => {
          listeners.delete(listener);
          if (listeners.size === 0) stopAutoRefresh();
        };
      }, []);
      return newsData;
    }

    function formatUpdatedAt(value) {
      if (!value) return "";
      const date = new Date(value);
      if (!Number.isFinite(date.getTime())) return "";
      return new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit" }).format(date);
    }

    function safeHref(value, fallback) {
      if (typeof value !== "string" || value.trim() === "") return fallback;
      try {
        const url = new URL(value, window.location.origin);
        return url.protocol === "http:" || url.protocol === "https:" ? url.href : fallback;
      } catch {
        return fallback;
      }
    }

    function HotItem(props) {
      const item = props.item;
      const rank = item.rank !== null && item.rank !== undefined && Number.isFinite(Number(item.rank))
        ? Number(item.rank)
        : props.index + 1;
      const meta = [
        item.category ? { text: item.category, isHeat: false } : null,
        item.heat !== null && item.heat !== undefined && Number.isFinite(Number(item.heat)) ? { text: "🔥 " + item.heat, isHeat: true } : null,
        item.sourceCount !== null && item.sourceCount !== undefined && Number.isFinite(Number(item.sourceCount)) ? { text: item.sourceCount + " 个信源", isHeat: false } : null,
      ]
        .filter(Boolean);
      return React.createElement("a", {
        className: "dsh-ai-news-hot",
        href: safeHref(item.url, HOT_PAGE_URL),
        target: "_blank",
        rel: "noopener noreferrer",
        title: item.title,
      },
        React.createElement("span", { className: "dsh-ai-news-rank", "data-rank": rank <= 3 ? String(rank) : "other" }, String(rank).padStart(2, "0")),
        React.createElement("span", { className: "dsh-ai-news-hot-copy" },
          React.createElement("span", { className: "dsh-ai-news-hot-title" }, item.title),
          meta.length ? React.createElement("span", { className: "dsh-ai-news-hot-meta" },
            meta.map((part, index) => React.createElement(React.Fragment, { key: index },
              index ? React.createElement("span", null, " · ") : null,
              part.isHeat ? React.createElement("span", { className: "dsh-ai-news-hot-heat" }, part.text) : part.text,
            )),
          ) : null,
        ),
      );
    }

    function NewsItem(props) {
      const item = props.item;
      return React.createElement("a", {
        className: "dsh-ai-news-item",
        href: safeHref(item.url, NEWS_PAGE_URL),
        target: "_blank",
        rel: "noopener noreferrer",
        title: item.title,
      },
        React.createElement("span", { className: "dsh-ai-news-time" }, item.publishedAt || "快讯"),
        React.createElement("span", { className: "dsh-ai-news-item-copy" },
          React.createElement("span", { className: "dsh-ai-news-item-title" }, item.title),
          item.sourceName ? React.createElement("span", { className: "dsh-ai-news-item-source" }, item.sourceName) : null,
        ),
      );
    }

    function MovingHeadline(props) {
      const title = String(props.item.title || "");
      const duration = Math.max(24, Math.min(60, Math.round(Array.from(title).length * 0.7))) + "s";
      const copy = (hidden) => React.createElement("span", { className: "dsh-ai-news-copy", "aria-hidden": hidden ? "true" : undefined },
        React.createElement("span", { className: "dsh-ai-news-copy-title" }, title),
      );
      return React.createElement("span", { className: "dsh-ai-news-title" },
        React.createElement("span", {
          className: "dsh-ai-news-track",
          "data-hidden": props.hidden ? "true" : undefined,
          style: { "--dsh-ai-news-duration": duration },
        }, copy(false), copy(true)),
      );
    }

    function NewsPanel(props) {
      const data = props.data;
      const updatedText = formatUpdatedAt(data.updatedAt);
      return React.createElement("div", { className: "dsh-ai-news-panel", role: "region", "aria-label": "AI 动态" },
        React.createElement("div", { className: "dsh-ai-news-panel-top" },
          React.createElement("strong", { className: "dsh-ai-news-panel-title" }, "AI 动态"),
          React.createElement("span", { className: "dsh-ai-news-panel-actions" },
            updatedText ? React.createElement("span", {
              className: "dsh-ai-news-panel-updated",
              title: "最近更新时间 " + updatedText,
            }, (data.stale ? "缓存 " : "更新 ") + updatedText) : null,
            React.createElement("button", {
              type: "button",
              className: "dsh-ai-news-refresh",
              disabled: data.loading,
              onMouseDown: (event) => event.stopPropagation(),
              onClick: (event) => {
                event.preventDefault();
                event.stopPropagation();
                props.onRefresh();
              },
            }, data.loading ? "更新中…" : "刷新"),
          ),
        ),
        React.createElement("section", { className: "dsh-ai-news-section", "aria-label": "AI 全网热点榜" },
          React.createElement("h3", { className: "dsh-ai-news-heading" },
            React.createElement("span", null, "AI 全网热点榜"),
            React.createElement("a", { className: "dsh-ai-news-more", href: HOT_PAGE_URL, target: "_blank", rel: "noopener noreferrer" }, "完整榜单 ↗"),
          ),
          data.hotTopics.length
            ? React.createElement("div", { className: "dsh-ai-news-list" }, data.hotTopics.slice(0, 5).map((item, index) => React.createElement(HotItem, { key: item.id || item.title + "-" + index, item, index })))
            : React.createElement("div", { className: "dsh-ai-news-status", "data-kind": data.error ? "error" : "" }, data.loading ? "热点加载中…" : "暂无热点数据"),
        ),
        React.createElement("section", { className: "dsh-ai-news-section", "aria-label": "最新快讯" },
          React.createElement("h3", { className: "dsh-ai-news-heading" },
            React.createElement("span", null, "最新快讯"),
            React.createElement("a", { className: "dsh-ai-news-more", href: NEWS_PAGE_URL, target: "_blank", rel: "noopener noreferrer" }, "Today for AI ↗"),
          ),
          data.news.length
            ? React.createElement("div", { className: "dsh-ai-news-list" }, data.news.slice(0, 5).map((item, index) => React.createElement(NewsItem, { key: item.id || item.title + "-" + index, item })))
            : React.createElement("div", { className: "dsh-ai-news-status", "data-kind": data.error ? "error" : "" }, data.loading ? "快讯加载中…" : data.error || "暂无快讯"),
        ),
        data.error && (data.news.length || data.hotTopics.length) ? React.createElement("div", { className: "dsh-ai-news-warning" }, "更新暂不可用，当前显示上次获取的内容。") : null,
      );
    }

    function AiNews() {
      const data = useNews();
      const items = data.news;
      const hoverRef = React.useRef(null);
      const [paused, setPaused] = React.useState(false);
      const [hidden, setHidden] = React.useState(() => typeof document !== "undefined" && document.hidden);
      const [index, setIndex] = React.useState(0);

      React.useEffect(() => {
        if (typeof document === "undefined") return undefined;
        return subscribeVisibility((isHidden) => setHidden(isHidden));
      }, []);

      React.useEffect(() => {
        if (paused || hidden || items.length <= 1) return undefined;
        const timer = window.setInterval(() => setIndex((value) => (value + 1) % items.length), ROTATE_MS);
        return () => window.clearInterval(timer);
      }, [paused, hidden, items.length]);

      React.useEffect(() => {
        if (index >= items.length) setIndex(0);
      }, [index, items.length]);

      const current = items[Math.min(index, Math.max(items.length - 1, 0))] || null;
      const tickerLabel = current ? current.title : data.loading ? "快讯加载中…" : "查看 AI 动态";
      return React.createElement("span", { className: "dsh-ai-news" },
        React.createElement("span", {
          className: "dsh-ai-news-hover",
          ref: hoverRef,
          onMouseEnter: () => setPaused(true),
          onMouseLeave: () => setPaused(false),
          onFocusCapture: () => setPaused(true),
          onBlurCapture: (event) => {
            const root = hoverRef.current;
            if (root && event.relatedTarget && root.contains(event.relatedTarget)) return;
            setPaused(false);
          },
        },
          React.createElement("a", {
            className: "dsh-ai-news-ticker",
            href: safeHref(current?.url, NEWS_PAGE_URL),
            target: "_blank",
            rel: "noopener noreferrer",
            title: tickerLabel,
            "aria-label": current ? "AI 动态标题：" + tickerLabel + "；悬浮查看 AI 全网热点榜和最新快讯" : "AI 动态，悬浮查看 AI 全网热点榜和最新快讯",
          },
            React.createElement("span", { className: "dsh-ai-news-live", "aria-hidden": "true" }),
            current
              ? React.createElement(MovingHeadline, { key: current.id, item: current, hidden })
              : React.createElement("span", { className: "dsh-ai-news-title" }, tickerLabel),
          ),
          React.createElement(NewsPanel, { data, onRefresh: () => load(true) }),
        ),
      );
    }

    function apply(ctx) {
      const slots = ctx.get("slots");
      if (!slots) return;
      const styleTag = document.createElement("style");
      styleTag.dataset.plugin = "dsh-ai-news";
      styleTag.textContent = CSS;
      document.head.appendChild(styleTag);
      ctx.effect(() => () => {
        stopAutoRefresh();
        refreshQueued = false;
        if (styleTag.isConnected) styleTag.remove();
      });
      ctx.effect(() => slots.inject("conversation.session.header.utilities", () => slots.register(
        { name: "conversation.session.header.utilities", id: "dsh-ai-news", order: -18, label: () => "AI 动态" },
        AiNews,
      )));
    }

    exports.apply = apply;
    exports.inject = ["slots"];
    exports.name = "dsh-ai-news-client";
    return module.exports;
  },
});
