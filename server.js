// Invest-Live — backend live-data proxy
//
// This server is a thin, stateless proxy in front of reputable public market /
// sports data providers. It exists so the browser can pull *live* data without
// hitting CORS walls, and so we can cache responses to stay friendly with the
// upstream rate limits. The game state itself (cash, holdings, bets) lives in
// the browser's localStorage — the server never stores player data.
//
// Data sources (all real, all reputable):
//   Stocks/ETFs : Yahoo Finance chart API (query1.finance.yahoo.com), with a
//                 Stooq CSV fallback (stooq.com).
//   Crypto      : CoinGecko public API (api.coingecko.com).
//   Sports      : ESPN public scoreboard API (site.api.espn.com).

import express from "express";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = process.env.PORT || 3000;

const UA =
  "Mozilla/5.0 (compatible; Invest-Live/1.0; +https://github.com/) Node";

// ---------------------------------------------------------------------------
// Tiny in-memory TTL cache. Keeps us under provider rate limits and makes the
// UI snappy. Nothing here is persisted.
// ---------------------------------------------------------------------------
const cache = new Map();
function cacheGet(key) {
  const hit = cache.get(key);
  if (!hit) return null;
  if (Date.now() > hit.expires) {
    cache.delete(key);
    return null;
  }
  return hit.value;
}
function cacheSet(key, value, ttlMs) {
  cache.set(key, { value, expires: Date.now() + ttlMs });
}

async function fetchJson(url, { ttl = 15000, headers = {} } = {}) {
  const key = "json:" + url;
  const cached = cacheGet(key);
  if (cached) return cached;
  const res = await fetch(url, {
    headers: { "User-Agent": UA, Accept: "application/json", ...headers },
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) {
    const err = new Error(`Upstream ${res.status} for ${url}`);
    err.status = res.status;
    throw err;
  }
  const data = await res.json();
  cacheSet(key, data, ttl);
  return data;
}

async function fetchText(url, { ttl = 15000, headers = {} } = {}) {
  const key = "text:" + url;
  const cached = cacheGet(key);
  if (cached) return cached;
  const res = await fetch(url, {
    headers: { "User-Agent": UA, ...headers },
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) {
    const err = new Error(`Upstream ${res.status} for ${url}`);
    err.status = res.status;
    throw err;
  }
  const data = await res.text();
  cacheSet(key, data, ttl);
  return data;
}

// ---------------------------------------------------------------------------
// STOCKS
// ---------------------------------------------------------------------------

// Yahoo Finance chart endpoint — works without auth and returns a rich `meta`
// block (live price, previous close, day range, currency, exchange).
async function yahooQuote(symbol) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
    symbol
  )}?range=1d&interval=1d`;
  const data = await fetchJson(url, { ttl: 10000 });
  const r = data?.chart?.result?.[0];
  if (!r || !r.meta) throw new Error("No Yahoo data for " + symbol);
  const m = r.meta;
  const price = m.regularMarketPrice;
  const prev = m.chartPreviousClose ?? m.previousClose ?? price;
  return {
    symbol: (m.symbol || symbol).toUpperCase(),
    name: m.longName || m.shortName || symbol.toUpperCase(),
    price,
    previousClose: prev,
    change: price - prev,
    changePercent: prev ? ((price - prev) / prev) * 100 : 0,
    currency: m.currency || "USD",
    exchange: m.fullExchangeName || m.exchangeName || "",
    dayHigh: m.regularMarketDayHigh,
    dayLow: m.regularMarketDayLow,
    marketState: m.marketState,
    source: "Yahoo Finance",
    asOf: new Date((m.regularMarketTime || Date.now() / 1000) * 1000).toISOString(),
  };
}

// Stooq CSV fallback: Symbol,Date,Time,Open,High,Low,Close,Volume
async function stooqQuote(symbol) {
  const s = symbol.toLowerCase().includes(".") ? symbol.toLowerCase() : `${symbol.toLowerCase()}.us`;
  const url = `https://stooq.com/q/l/?s=${encodeURIComponent(s)}&f=sd2t2ohlcv&h&e=csv`;
  const csv = await fetchText(url, { ttl: 10000 });
  const lines = csv.trim().split("\n");
  if (lines.length < 2) throw new Error("No Stooq data for " + symbol);
  const cols = lines[1].split(",");
  const close = parseFloat(cols[6]);
  const open = parseFloat(cols[3]);
  if (!isFinite(close)) throw new Error("Stooq: no price for " + symbol);
  return {
    symbol: symbol.toUpperCase(),
    name: symbol.toUpperCase(),
    price: close,
    previousClose: isFinite(open) ? open : close,
    change: isFinite(open) ? close - open : 0,
    changePercent: isFinite(open) && open ? ((close - open) / open) * 100 : 0,
    currency: "USD",
    exchange: "",
    source: "Stooq",
    asOf: new Date().toISOString(),
  };
}

async function getStockQuote(symbol) {
  try {
    return await yahooQuote(symbol);
  } catch (e) {
    // Fall back to Stooq if Yahoo is unreachable / rate-limited.
    return await stooqQuote(symbol);
  }
}

app.get("/api/stocks/quote", async (req, res) => {
  const symbols = String(req.query.symbols || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 25);
  if (!symbols.length)
    return res.status(400).json({ error: "Provide ?symbols=AAPL,MSFT" });
  const results = await Promise.allSettled(symbols.map(getStockQuote));
  const quotes = [];
  const errors = [];
  results.forEach((r, i) => {
    if (r.status === "fulfilled") quotes.push(r.value);
    else errors.push({ symbol: symbols[i], error: String(r.reason?.message || r.reason) });
  });
  res.json({ quotes, errors });
});

// Historical candles for the price chart.
app.get("/api/stocks/history", async (req, res) => {
  const symbol = String(req.query.symbol || "").trim();
  const range = String(req.query.range || "1mo");
  const interval = String(req.query.interval || (range === "1d" ? "5m" : "1d"));
  if (!symbol) return res.status(400).json({ error: "Provide ?symbol=AAPL" });
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
      symbol
    )}?range=${encodeURIComponent(range)}&interval=${encodeURIComponent(interval)}`;
    const data = await fetchJson(url, { ttl: 30000 });
    const r = data?.chart?.result?.[0];
    if (!r) throw new Error("No history for " + symbol);
    const ts = r.timestamp || [];
    const closes = r.indicators?.quote?.[0]?.close || [];
    const points = ts
      .map((t, i) => ({ t: t * 1000, c: closes[i] }))
      .filter((p) => p.c != null);
    res.json({ symbol: symbol.toUpperCase(), range, points, source: "Yahoo Finance" });
  } catch (e) {
    res.status(e.status || 502).json({ error: String(e.message || e) });
  }
});

// Symbol search (equities/ETFs) via Yahoo.
app.get("/api/stocks/search", async (req, res) => {
  const q = String(req.query.q || "").trim();
  if (!q) return res.json({ results: [] });
  try {
    const url = `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(
      q
    )}&quotesCount=8&newsCount=0`;
    const data = await fetchJson(url, { ttl: 60000 });
    const results = (data.quotes || [])
      .filter((x) => x.symbol && (x.quoteType === "EQUITY" || x.quoteType === "ETF" || x.quoteType === "INDEX"))
      .map((x) => ({
        symbol: x.symbol,
        name: x.shortname || x.longname || x.symbol,
        exchange: x.exchDisp || "",
        type: x.quoteType,
      }));
    res.json({ results });
  } catch (e) {
    res.status(e.status || 502).json({ error: String(e.message || e) });
  }
});

// ---------------------------------------------------------------------------
// CRYPTO — CoinGecko
// ---------------------------------------------------------------------------
app.get("/api/crypto/markets", async (req, res) => {
  const perPage = Math.min(parseInt(req.query.per_page) || 30, 100);
  try {
    const url = `https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=${perPage}&page=1&sparkline=false&price_change_percentage=24h`;
    const data = await fetchJson(url, { ttl: 20000 });
    const coins = data.map((c) => ({
      id: c.id,
      symbol: (c.symbol || "").toUpperCase(),
      name: c.name,
      price: c.current_price,
      change: c.price_change_24h,
      changePercent: c.price_change_percentage_24h,
      marketCap: c.market_cap,
      image: c.image,
      source: "CoinGecko",
      asOf: c.last_updated,
    }));
    res.json({ coins });
  } catch (e) {
    res.status(e.status || 502).json({ error: String(e.message || e) });
  }
});

app.get("/api/crypto/history", async (req, res) => {
  const id = String(req.query.id || "").trim();
  const days = String(req.query.days || "30");
  if (!id) return res.status(400).json({ error: "Provide ?id=bitcoin" });
  try {
    const url = `https://api.coingecko.com/api/v3/coins/${encodeURIComponent(
      id
    )}/market_chart?vs_currency=usd&days=${encodeURIComponent(days)}`;
    const data = await fetchJson(url, { ttl: 60000 });
    const points = (data.prices || []).map((p) => ({ t: p[0], c: p[1] }));
    res.json({ id, days, points, source: "CoinGecko" });
  } catch (e) {
    res.status(e.status || 502).json({ error: String(e.message || e) });
  }
});

// ---------------------------------------------------------------------------
// SPORTS — ESPN scoreboard (real fixtures, live scores, final results, odds)
// ---------------------------------------------------------------------------
const LEAGUES = {
  nba: { sport: "basketball", league: "nba", label: "NBA" },
  nfl: { sport: "football", league: "nfl", label: "NFL" },
  mlb: { sport: "baseball", league: "mlb", label: "MLB" },
  nhl: { sport: "hockey", league: "nhl", label: "NHL" },
  epl: { sport: "soccer", league: "eng.1", label: "Premier League" },
  wnba: { sport: "basketball", league: "wnba", label: "WNBA" },
  cfb: { sport: "football", league: "college-football", label: "College Football" },
};

app.get("/api/sports/leagues", (_req, res) => {
  res.json({
    leagues: Object.entries(LEAGUES).map(([k, v]) => ({ key: k, label: v.label })),
  });
});

app.get("/api/sports/scoreboard", async (req, res) => {
  const key = String(req.query.league || "nba").toLowerCase();
  const lg = LEAGUES[key];
  if (!lg) return res.status(400).json({ error: "Unknown league: " + key });
  const dates = req.query.dates ? `?dates=${encodeURIComponent(String(req.query.dates))}` : "";
  try {
    const url = `https://site.api.espn.com/apis/site/v2/sports/${lg.sport}/${lg.league}/scoreboard${dates}`;
    const data = await fetchJson(url, { ttl: 15000 });
    const events = (data.events || []).map((ev) => {
      const comp = ev.competitions?.[0] || {};
      const competitors = comp.competitors || [];
      const home = competitors.find((c) => c.homeAway === "home") || competitors[0] || {};
      const away = competitors.find((c) => c.homeAway === "away") || competitors[1] || {};
      const status = ev.status?.type || {};
      const oddsRaw = comp.odds?.[0] || null;
      const mkTeam = (c) => ({
        id: c.id,
        name: c.team?.displayName || c.team?.name || "TBD",
        abbrev: c.team?.abbreviation || "",
        logo: c.team?.logo || "",
        score: c.score != null ? Number(c.score) : null,
        winner: c.winner === true,
      });
      let odds = null;
      if (oddsRaw) {
        odds = {
          details: oddsRaw.details || "",
          overUnder: oddsRaw.overUnder ?? null,
          homeMoneyLine: oddsRaw.homeTeamOdds?.moneyLine ?? null,
          awayMoneyLine: oddsRaw.awayTeamOdds?.moneyLine ?? null,
          provider: oddsRaw.provider?.name || "",
        };
      }
      return {
        id: ev.id,
        league: key,
        name: ev.name || ev.shortName,
        date: ev.date,
        state: status.state, // pre | in | post
        completed: status.completed === true,
        detail: status.shortDetail || status.detail || "",
        home: mkTeam(home),
        away: mkTeam(away),
        odds,
      };
    });
    res.json({ league: key, label: lg.label, events, source: "ESPN" });
  } catch (e) {
    res.status(e.status || 502).json({ error: String(e.message || e) });
  }
});

// Fetch a single event's current state (used to settle bets).
app.get("/api/sports/event", async (req, res) => {
  const key = String(req.query.league || "").toLowerCase();
  const id = String(req.query.id || "").trim();
  const lg = LEAGUES[key];
  if (!lg || !id) return res.status(400).json({ error: "Provide ?league=nba&id=<eventId>" });
  try {
    const url = `https://site.api.espn.com/apis/site/v2/sports/${lg.sport}/${lg.league}/summary?event=${encodeURIComponent(
      id
    )}`;
    const data = await fetchJson(url, { ttl: 15000 });
    const comp = data.header?.competitions?.[0] || {};
    const competitors = comp.competitors || [];
    const status = comp.status?.type || data.header?.competitions?.[0]?.status?.type || {};
    const mkTeam = (c) => ({
      id: c.id,
      name: c.team?.displayName || "TBD",
      score: c.score != null ? Number(c.score) : null,
      winner: c.winner === true,
      homeAway: c.homeAway,
    });
    res.json({
      id,
      completed: status.completed === true,
      state: status.state,
      detail: status.shortDetail || "",
      competitors: competitors.map(mkTeam),
      source: "ESPN",
    });
  } catch (e) {
    res.status(e.status || 502).json({ error: String(e.message || e) });
  }
});

// ---------------------------------------------------------------------------
// HEALTH — reports whether each upstream provider is reachable right now.
// ---------------------------------------------------------------------------
app.get("/api/health", async (_req, res) => {
  async function probe(name, fn) {
    try {
      await fn();
      return { name, ok: true };
    } catch (e) {
      return { name, ok: false, error: String(e.message || e) };
    }
  }
  const checks = await Promise.all([
    probe("Yahoo Finance (stocks)", () => yahooQuote("AAPL")),
    probe("CoinGecko (crypto)", () =>
      fetchJson("https://api.coingecko.com/api/v3/ping", { ttl: 5000 })
    ),
    probe("ESPN (sports)", () =>
      fetchJson("https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard", { ttl: 5000 })
    ),
  ]);
  res.json({ status: "up", time: new Date().toISOString(), providers: checks });
});

// ---------------------------------------------------------------------------
app.use(express.static(path.join(__dirname, "public")));
app.get("*", (_req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.listen(PORT, () => {
  console.log(`Invest-Live running at http://localhost:${PORT}`);
});
