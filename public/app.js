// Invest-Live — client game logic
// Game state (cash, holdings, bets, history) lives entirely in localStorage.
// All prices/scores are fetched live from the backend proxy.

const STORAGE_KEY = "investlive.state.v2";
const STARTING_CASH = 100000;
const DEFAULT_WATCHLIST = ["AAPL", "MSFT", "NVDA", "TSLA", "AMZN", "GOOGL", "META", "SPY"];

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
function freshState() {
  return {
    cash: STARTING_CASH,
    startingCash: STARTING_CASH,
    positions: {}, // key -> { type, symbol, id?, name, qty, avgCost }
    bets: [], // { id, league, eventId, name, side, teamName, oppName, stake, moneyLine, toReturn, status, placedAt, settledAt }
    watchlist: [...DEFAULT_WATCHLIST],
    history: [], // { t, value }
    txns: [], // { t, text }
    createdAt: Date.now(),
  };
}

let state = loadState();

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return { ...freshState(), ...JSON.parse(raw) };
  } catch (e) {
    console.warn("state load failed", e);
  }
  return freshState();
}
function saveState() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

// live price cache: key -> { price, name, changePercent }
const prices = {};
// Debug/testing handle — lets you inspect the live price cache from the
// console (e.g. window.IL.prices). Harmless for this local single-player game.
window.IL = { prices };

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const $ = (sel) => document.querySelector(sel);
const fmt = (n, d = 2) =>
  n == null || isNaN(n)
    ? "—"
    : n.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
const money = (n) => (n < 0 ? "-$" + fmt(Math.abs(n)) : "$" + fmt(n));
const signMoney = (n) => (n >= 0 ? "+$" + fmt(n) : "-$" + fmt(Math.abs(n)));
const pct = (n) => (n == null || isNaN(n) ? "—" : (n >= 0 ? "+" : "") + fmt(n) + "%");

function toast(msg, kind = "") {
  const el = $("#toast");
  el.textContent = msg;
  el.className = "toast " + kind;
  el.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => (el.hidden = true), 2600);
}

function logTxn(text) {
  state.txns.unshift({ t: Date.now(), text });
  state.txns = state.txns.slice(0, 200);
}

async function api(path) {
  const res = await fetch(path);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

// ---------------------------------------------------------------------------
// Portfolio math
// ---------------------------------------------------------------------------
function positionValue(pos) {
  const key = pos.type === "crypto" ? "crypto:" + pos.id : "stock:" + pos.symbol;
  const p = prices[key]?.price;
  return p != null ? p * pos.qty : pos.avgCost * pos.qty;
}
function investedValue() {
  return Object.values(state.positions).reduce((s, p) => s + positionValue(p), 0);
}
function openBetsStake() {
  return state.bets.filter((b) => b.status === "open").reduce((s, b) => s + b.stake, 0);
}
function netWorth() {
  return state.cash + investedValue() + openBetsStake();
}

function snapshotHistory() {
  const value = netWorth();
  const last = state.history[state.history.length - 1];
  // throttle: at most one snapshot per 30s
  if (!last || Date.now() - last.t > 30000) {
    state.history.push({ t: Date.now(), value });
    state.history = state.history.slice(-500);
  }
}

// ---------------------------------------------------------------------------
// Rendering: header + dashboard
// ---------------------------------------------------------------------------
function renderHeader() {
  const nw = netWorth();
  const pl = nw - state.startingCash;
  const plPct = (pl / state.startingCash) * 100;
  $("#netWorth").textContent = money(nw);
  const plEl = $("#netWorthPL");
  plEl.textContent = `${signMoney(pl)} (${pct(plPct)})`;
  plEl.className = "pl " + (pl >= 0 ? "up" : "down");
}

function renderDashboard() {
  $("#cashValue").textContent = money(state.cash);
  $("#investedValue").textContent = money(investedValue());
  $("#betsValue").textContent = money(openBetsStake());
  const pl = netWorth() - state.startingCash;
  const plEl = $("#totalPL");
  plEl.textContent = signMoney(pl);
  plEl.className = "stat-value " + (pl >= 0 ? "up" : "down");

  renderHoldings();
  renderOpenBets("#openBets");
  renderChart("#nwChart", state.history.map((h) => ({ t: h.t, c: h.value })));
}

function renderHoldings() {
  const el = $("#holdingsList");
  const positions = Object.values(state.positions).filter((p) => p.qty > 1e-9);
  if (!positions.length) {
    el.innerHTML = `<div class="empty">No holdings yet. Head to Stocks or Crypto to start trading.</div>`;
    return;
  }
  el.innerHTML = positions
    .map((p) => {
      const key = p.type === "crypto" ? "crypto:" + p.id : "stock:" + p.symbol;
      const price = prices[key]?.price ?? p.avgCost;
      const mv = price * p.qty;
      const cost = p.avgCost * p.qty;
      const pl = mv - cost;
      const plPct = cost ? (pl / cost) * 100 : 0;
      return `<div class="list-row">
        <div class="lr-main">
          <span class="lr-title">${p.symbol} <span class="muted">· ${p.type}</span></span>
          <span class="lr-sub">${fmt(p.qty, p.type === "crypto" ? 6 : 4)} @ avg ${money(p.avgCost)}</span>
        </div>
        <div class="lr-right">
          <span class="lr-title">${money(mv)}</span>
          <span class="lr-sub ${pl >= 0 ? "up" : "down"}">${signMoney(pl)} (${pct(plPct)})</span>
        </div>
      </div>`;
    })
    .join("");
}

function renderOpenBets(sel) {
  const el = $(sel);
  const open = state.bets.filter((b) => b.status === "open");
  if (!open.length) {
    el.innerHTML = `<div class="empty">No open bets. Visit the Sports tab to bet on real games.</div>`;
    return;
  }
  el.innerHTML = open
    .map(
      (b) => `<div class="list-row">
      <div class="lr-main">
        <span class="lr-title">${b.teamName} <span class="badge open">${b.league.toUpperCase()}</span></span>
        <span class="lr-sub">${b.name} · ML ${b.moneyLine > 0 ? "+" + b.moneyLine : b.moneyLine}</span>
      </div>
      <div class="lr-right">
        <span class="lr-sub">Stake ${money(b.stake)}</span>
        <span class="lr-title up">→ ${money(b.toReturn)}</span>
      </div>
    </div>`
    )
    .join("");
}

// ---------------------------------------------------------------------------
// SVG line chart (self-contained, no libraries)
// ---------------------------------------------------------------------------
function renderChart(sel, points) {
  const el = $(sel);
  if (!points || points.length < 2) {
    el.innerHTML = `<div class="empty">Not enough data yet — keep playing to build history.</div>`;
    return;
  }
  const W = 640, H = 200, pad = 8;
  const xs = points.map((p) => p.t);
  const ys = points.map((p) => p.c);
  const minX = Math.min(...xs), maxX = Math.max(...xs);
  const minY = Math.min(...ys), maxY = Math.max(...ys);
  const rangeY = maxY - minY || 1;
  const sx = (x) => pad + ((x - minX) / (maxX - minX || 1)) * (W - 2 * pad);
  const sy = (y) => H - pad - ((y - minY) / rangeY) * (H - 2 * pad);
  const up = ys[ys.length - 1] >= ys[0];
  const color = up ? "#22c55e" : "#ef4444";
  const line = points.map((p, i) => `${i ? "L" : "M"}${sx(p.t).toFixed(1)},${sy(p.c).toFixed(1)}`).join(" ");
  const area = `${line} L${sx(maxX).toFixed(1)},${H - pad} L${sx(minX).toFixed(1)},${H - pad} Z`;
  const gid = "g" + Math.random().toString(36).slice(2, 7);
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="line chart">
    <defs><linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${color}" stop-opacity="0.25"/>
      <stop offset="100%" stop-color="${color}" stop-opacity="0"/>
    </linearGradient></defs>
    <path d="${area}" fill="url(#${gid})"/>
    <path d="${line}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
  </svg>`;
}

// ---------------------------------------------------------------------------
// STOCKS
// ---------------------------------------------------------------------------
async function refreshStocks() {
  const held = Object.values(state.positions).filter((p) => p.type === "stock").map((p) => p.symbol);
  const symbols = [...new Set([...state.watchlist, ...held])];
  const table = $("#stockTable");
  if (!symbols.length) {
    table.innerHTML = `<div class="empty">Search for a company or ticker above to add it.</div>`;
    return;
  }
  table.innerHTML = `<div class="empty">Loading live prices…</div>`;
  try {
    const data = await api(`/api/stocks/quote?symbols=${symbols.join(",")}`);
    data.quotes.forEach((q) => (prices["stock:" + q.symbol] = { price: q.price, name: q.name, changePercent: q.changePercent }));
    renderStockTable(data.quotes, data.errors);
    afterDataUpdate();
  } catch (e) {
    table.innerHTML = `<div class="empty">Couldn't load prices: ${e.message}. Data providers may be unreachable from this network.</div>`;
  }
}

function renderStockTable(quotes, errors = []) {
  const table = $("#stockTable");
  if (!quotes.length) {
    table.innerHTML = `<div class="empty">No quotes returned.</div>`;
    return;
  }
  table.innerHTML = quotes
    .map((q) => {
      const held = state.positions["stock:" + q.symbol];
      const cls = q.changePercent >= 0 ? "up" : "down";
      return `<div class="quote-row">
        <span class="rank">●</span>
        <div class="q-name">
          <div style="min-width:0">
            <div class="sym">${q.symbol}</div>
            <div class="full">${q.name || ""}</div>
          </div>
        </div>
        <div class="q-price">${money(q.price)}</div>
        <div class="q-change ${cls}">${pct(q.changePercent)}</div>
        <div class="q-meta">${q.exchange || ""}${held ? ` · you own ${fmt(held.qty, 4)}` : ""}</div>
        <div class="q-actions">
          <button class="btn small" onclick="openTrade('stock','${q.symbol}','buy')">Buy</button>
          ${held ? `<button class="btn small sell" onclick="openTrade('stock','${q.symbol}','sell')">Sell</button>` : ""}
        </div>
      </div>`;
    })
    .join("") +
    (errors.length
      ? `<div class="source-note">Couldn't load: ${errors.map((e) => e.symbol).join(", ")}</div>`
      : "");
}

// stock search
let searchTimer;
function setupStockSearch() {
  const input = $("#stockSearch");
  const box = $("#stockSearchResults");
  input.addEventListener("input", () => {
    clearTimeout(searchTimer);
    const q = input.value.trim();
    if (q.length < 2) { box.innerHTML = ""; return; }
    searchTimer = setTimeout(async () => {
      try {
        const data = await api(`/api/stocks/search?q=${encodeURIComponent(q)}`);
        box.innerHTML = data.results
          .map(
            (r) => `<div class="search-item" onclick="addToWatchlist('${r.symbol}')">
              <span><span class="sym">${r.symbol}</span> <span class="ex">${r.name}</span></span>
              <span class="ex">${r.exchange}</span>
            </div>`
          )
          .join("");
      } catch (e) { box.innerHTML = ""; }
    }, 280);
  });
  document.addEventListener("click", (e) => {
    if (!$("#stockSearch").parentElement.contains(e.target)) box.innerHTML = "";
  });
}
window.addToWatchlist = function (symbol) {
  if (!state.watchlist.includes(symbol)) state.watchlist.unshift(symbol);
  state.watchlist = state.watchlist.slice(0, 40);
  saveState();
  $("#stockSearch").value = "";
  $("#stockSearchResults").innerHTML = "";
  refreshStocks();
  toast(`${symbol} added to watchlist`, "ok");
};

// ---------------------------------------------------------------------------
// CRYPTO
// ---------------------------------------------------------------------------
async function refreshCrypto() {
  const table = $("#cryptoTable");
  table.innerHTML = `<div class="empty">Loading live crypto market…</div>`;
  try {
    const data = await api(`/api/crypto/markets?per_page=30`);
    data.coins.forEach((c) => (prices["crypto:" + c.id] = { price: c.price, name: c.name, changePercent: c.changePercent }));
    renderCryptoTable(data.coins);
    afterDataUpdate();
  } catch (e) {
    table.innerHTML = `<div class="empty">Couldn't load crypto: ${e.message}. CoinGecko may be unreachable from this network.</div>`;
  }
}

function renderCryptoTable(coins) {
  const table = $("#cryptoTable");
  table.innerHTML = coins
    .map((c, i) => {
      const held = state.positions["crypto:" + c.id];
      const cls = c.changePercent >= 0 ? "up" : "down";
      return `<div class="quote-row">
        <span class="rank">${i + 1}</span>
        <div class="q-name">
          <img class="coin-logo" src="${c.image}" alt="" onerror="this.style.display='none'"/>
          <div style="min-width:0">
            <div class="sym">${c.symbol}</div>
            <div class="full">${c.name}</div>
          </div>
        </div>
        <div class="q-price">${money(c.price)}</div>
        <div class="q-change ${cls}">${pct(c.changePercent)}</div>
        <div class="q-meta">MCap ${c.marketCap ? "$" + fmt(c.marketCap / 1e9, 1) + "B" : "—"}${held ? ` · own ${fmt(held.qty, 6)}` : ""}</div>
        <div class="q-actions">
          <button class="btn small" onclick="openTrade('crypto','${c.id}','buy')">Buy</button>
          ${held ? `<button class="btn small sell" onclick="openTrade('crypto','${c.id}','sell')">Sell</button>` : ""}
        </div>
      </div>`;
    })
    .join("");
}

// ---------------------------------------------------------------------------
// TRADE modal
// ---------------------------------------------------------------------------
window.openTrade = function (type, key, side) {
  const priceKey = type === "crypto" ? "crypto:" + key : "stock:" + key;
  const info = prices[priceKey];
  if (!info || info.price == null) { toast("Price not loaded yet — refresh first.", "err"); return; }
  const price = info.price;
  const posKey = priceKey;
  const held = state.positions[posKey];
  const symbol = type === "crypto" ? info.name : key;

  const modal = $("#modal");
  modal.innerHTML = `
    <h3>${side === "buy" ? "Buy" : "Sell"} ${symbol}</h3>
    <div class="m-sub">Live price ${money(price)} · ${type}</div>
    <div class="field">
      <label>Amount in USD</label>
      <input id="tradeUsd" type="number" min="0" step="1" placeholder="0.00" autofocus />
      <div class="quick-amts">
        <button onclick="setTradeUsd(100)">$100</button>
        <button onclick="setTradeUsd(1000)">$1,000</button>
        <button onclick="setTradeUsd(10000)">$10,000</button>
        <button onclick="setTradeUsd(${side === "buy" ? state.cash.toFixed(2) : ((held?.qty || 0) * price).toFixed(2)})">${side === "buy" ? "Max" : "All"}</button>
      </div>
    </div>
    <div class="m-info"><span>${side === "buy" ? "Available cash" : "You hold"}</span><span>${side === "buy" ? money(state.cash) : fmt(held?.qty || 0, 6) + " (" + money((held?.qty || 0) * price) + ")"}</span></div>
    <div class="m-info"><span>Est. quantity</span><span id="estQty">0</span></div>
    <div class="m-actions">
      <button class="btn ghost" onclick="closeModal()">Cancel</button>
      <button class="btn ${side === "sell" ? "sell" : ""}" onclick="confirmTrade('${type}','${key}','${side}')">${side === "buy" ? "Buy" : "Sell"}</button>
    </div>`;
  $("#modalBackdrop").hidden = false;
  const usdInput = $("#tradeUsd");
  const update = () => {
    const usd = parseFloat(usdInput.value) || 0;
    $("#estQty").textContent = fmt(usd / price, type === "crypto" ? 6 : 4);
  };
  usdInput.addEventListener("input", update);
  window._tradeCtx = { price, posKey, type, key, side, symbol, info };
  setTimeout(() => usdInput.focus(), 50);
};
window.setTradeUsd = function (v) {
  const el = $("#tradeUsd");
  el.value = v;
  el.dispatchEvent(new Event("input"));
};
window.closeModal = function () {
  $("#modalBackdrop").hidden = true;
  $("#modal").innerHTML = "";
};
window.confirmTrade = function (type, key, side) {
  const ctx = window._tradeCtx;
  const usd = parseFloat($("#tradeUsd").value) || 0;
  if (usd <= 0) { toast("Enter an amount.", "err"); return; }
  const price = ctx.price;
  const qty = usd / price;
  const posKey = ctx.posKey;

  if (side === "buy") {
    if (usd > state.cash + 1e-6) { toast("Not enough cash.", "err"); return; }
    state.cash -= usd;
    const pos = state.positions[posKey] || {
      type, symbol: type === "crypto" ? ctx.info.name : key,
      id: type === "crypto" ? key : undefined, name: ctx.info.name, qty: 0, avgCost: 0,
    };
    const newQty = pos.qty + qty;
    pos.avgCost = (pos.avgCost * pos.qty + usd) / newQty;
    pos.qty = newQty;
    // pretty symbol for crypto
    if (type === "crypto") pos.symbol = (prices[posKey]?.symbol) || pos.symbol;
    state.positions[posKey] = pos;
    logTxn(`Bought ${money(usd)} of ${pos.symbol} @ ${money(price)}`);
    toast(`Bought ${money(usd)} of ${pos.symbol}`, "ok");
  } else {
    const pos = state.positions[posKey];
    if (!pos || pos.qty <= 0) { toast("Nothing to sell.", "err"); return; }
    const sellQty = Math.min(qty, pos.qty);
    const proceeds = sellQty * price;
    state.cash += proceeds;
    pos.qty -= sellQty;
    logTxn(`Sold ${money(proceeds)} of ${pos.symbol} @ ${money(price)}`);
    toast(`Sold ${money(proceeds)} of ${pos.symbol}`, "ok");
    if (pos.qty <= 1e-9) delete state.positions[posKey];
  }
  saveState();
  closeModal();
  renderAll();
};

// crypto symbol lookup for pretty labels
function stashCryptoSymbols(coins) {
  coins.forEach((c) => {
    if (prices["crypto:" + c.id]) prices["crypto:" + c.id].symbol = c.symbol;
  });
}

// ---------------------------------------------------------------------------
// SPORTS
// ---------------------------------------------------------------------------
let currentLeague = "nba";

async function setupLeagues() {
  try {
    const data = await api("/api/sports/leagues");
    $("#leagueSelect").innerHTML = data.leagues
      .map((l) => `<option value="${l.key}">${l.label}</option>`)
      .join("");
  } catch (e) {
    $("#leagueSelect").innerHTML = `<option value="nba">NBA</option>`;
  }
}

async function refreshSports() {
  currentLeague = $("#leagueSelect").value || "nba";
  const el = $("#gamesList");
  el.innerHTML = `<div class="empty">Loading real ${currentLeague.toUpperCase()} games…</div>`;
  try {
    const data = await api(`/api/sports/scoreboard?league=${currentLeague}`);
    renderGames(data.events);
  } catch (e) {
    el.innerHTML = `<div class="empty">Couldn't load games: ${e.message}. ESPN may be unreachable from this network.</div>`;
  }
}

function renderGames(events) {
  const el = $("#gamesList");
  if (!events || !events.length) {
    el.innerHTML = `<div class="empty">No games scheduled for this league today.</div>`;
    return;
  }
  el.innerHTML = events
    .map((ev) => {
      const stateBadge =
        ev.state === "in" ? `<span class="badge live">● LIVE</span>` :
        ev.state === "post" ? `<span class="badge final">FINAL</span>` :
        `<span class="badge pre">${new Date(ev.date).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</span>`;
      const canBet = ev.state === "pre";
      const homeML = ev.odds?.homeMoneyLine;
      const awayML = ev.odds?.awayMoneyLine;
      const mlLabel = (v) => (v == null ? "even" : v > 0 ? "+" + v : "" + v);
      const teamLine = (t) => `<div class="team-row">
          ${t.logo ? `<img src="${t.logo}" alt=""/>` : `<span style="width:26px"></span>`}
          <span class="tname">${t.name}</span>
          ${t.score != null ? `<span class="tscore">${t.score}</span>` : ""}
        </div>`;
      return `<div class="game-card">
        <div class="game-head"><span>${ev.detail || ""}</span>${stateBadge}</div>
        ${teamLine(ev.away)}
        ${teamLine(ev.home)}
        <div class="bet-buttons">
          <button class="bet-btn" ${canBet ? "" : "disabled"} onclick='openBet(${encodeGame(ev, "away", awayML)})'>
            Bet ${ev.away.abbrev || ev.away.name}<span class="ml">${mlLabel(awayML)}</span>
          </button>
          <button class="bet-btn" ${canBet ? "" : "disabled"} onclick='openBet(${encodeGame(ev, "home", homeML)})'>
            Bet ${ev.home.abbrev || ev.home.name}<span class="ml">${mlLabel(homeML)}</span>
          </button>
        </div>
      </div>`;
    })
    .join("");
}

function encodeGame(ev, side, ml) {
  const team = side === "home" ? ev.home : ev.away;
  const opp = side === "home" ? ev.away : ev.home;
  return JSON.stringify(
    JSON.stringify({
      league: ev.league, eventId: ev.id, name: ev.name,
      side, teamName: team.name, oppName: opp.name,
      moneyLine: ml == null ? 100 : ml,
    })
  );
}

window.openBet = function (payloadStr) {
  const p = JSON.parse(payloadStr);
  const modal = $("#modal");
  modal.innerHTML = `
    <h3>Bet on ${p.teamName}</h3>
    <div class="m-sub">${p.name} · Moneyline ${p.moneyLine > 0 ? "+" + p.moneyLine : p.moneyLine}</div>
    <div class="field">
      <label>Stake (USD)</label>
      <input id="betStake" type="number" min="1" step="1" placeholder="0.00" autofocus />
      <div class="quick-amts">
        <button onclick="setBetStake(50)">$50</button>
        <button onclick="setBetStake(100)">$100</button>
        <button onclick="setBetStake(500)">$500</button>
        <button onclick="setBetStake(1000)">$1,000</button>
      </div>
    </div>
    <div class="m-info"><span>Available cash</span><span>${money(state.cash)}</span></div>
    <div class="m-info"><span>To return if ${p.teamName} wins</span><span id="betReturn" class="up">—</span></div>
    <div class="m-actions">
      <button class="btn ghost" onclick="closeModal()">Cancel</button>
      <button class="btn" onclick="confirmBet()">Place bet</button>
    </div>`;
  $("#modalBackdrop").hidden = false;
  const input = $("#betStake");
  const update = () => {
    const stake = parseFloat(input.value) || 0;
    $("#betReturn").textContent = money(stake + profitFromMoneyline(stake, p.moneyLine));
  };
  input.addEventListener("input", update);
  window._betCtx = p;
  setTimeout(() => input.focus(), 50);
};
window.setBetStake = function (v) {
  const el = $("#betStake"); el.value = v; el.dispatchEvent(new Event("input"));
};
function profitFromMoneyline(stake, ml) {
  if (ml > 0) return stake * (ml / 100);
  if (ml < 0) return stake * (100 / Math.abs(ml));
  return stake; // even money
}
window.confirmBet = function () {
  const p = window._betCtx;
  const stake = parseFloat($("#betStake").value) || 0;
  if (stake <= 0) { toast("Enter a stake.", "err"); return; }
  if (stake > state.cash + 1e-6) { toast("Not enough cash.", "err"); return; }
  const toReturn = stake + profitFromMoneyline(stake, p.moneyLine);
  state.cash -= stake;
  state.bets.unshift({
    id: "bet_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6),
    league: p.league, eventId: p.eventId, name: p.name,
    side: p.side, teamName: p.teamName, oppName: p.oppName,
    stake, moneyLine: p.moneyLine, toReturn,
    status: "open", placedAt: Date.now(),
  });
  logTxn(`Placed ${money(stake)} bet on ${p.teamName} (${p.league.toUpperCase()})`);
  toast(`Bet placed on ${p.teamName}`, "ok");
  saveState();
  closeModal();
  renderAll();
};

// Settle open bets from real outcomes.
async function settleBets() {
  const open = state.bets.filter((b) => b.status === "open");
  if (!open.length) return;
  for (const bet of open) {
    try {
      const data = await api(`/api/sports/event?league=${bet.league}&id=${bet.eventId}`);
      if (!data.completed) continue;
      const comps = data.competitors || [];
      // Determine winner: prefer explicit winner flag, fall back to score.
      let winnerName = null;
      const flagged = comps.find((c) => c.winner);
      if (flagged) winnerName = flagged.name;
      else if (comps.length === 2 && comps[0].score != null && comps[1].score != null) {
        if (comps[0].score !== comps[1].score)
          winnerName = comps[0].score > comps[1].score ? comps[0].name : comps[1].name;
      }
      if (winnerName === null && comps.length === 2 && comps[0].score === comps[1].score) {
        // draw / push -> refund
        bet.status = "push";
        state.cash += bet.stake;
        logTxn(`Bet on ${bet.teamName} pushed (draw) — ${money(bet.stake)} refunded`);
      } else if (winnerName && normalize(winnerName) === normalize(bet.teamName)) {
        bet.status = "won";
        state.cash += bet.toReturn;
        logTxn(`WON bet on ${bet.teamName}: +${money(bet.toReturn - bet.stake)} profit`);
        toast(`You won your bet on ${bet.teamName}!`, "ok");
      } else if (winnerName) {
        bet.status = "lost";
        logTxn(`Lost bet on ${bet.teamName} (${money(bet.stake)})`);
      } else {
        continue; // couldn't determine yet
      }
      bet.settledAt = Date.now();
    } catch (e) {
      // leave open; try again next refresh
    }
  }
  saveState();
}
function normalize(s) { return (s || "").toLowerCase().replace(/[^a-z0-9]/g, ""); }

// ---------------------------------------------------------------------------
// ACTIVITY
// ---------------------------------------------------------------------------
function renderActivity() {
  const el = $("#activityLog");
  const items = [];
  state.bets
    .filter((b) => b.status !== "open")
    .forEach((b) => items.push({ t: b.settledAt || b.placedAt, node: settledBetRow(b) }));
  state.txns.forEach((tx) => items.push({ t: tx.t, node: txnRow(tx) }));
  items.sort((a, b) => b.t - a.t);
  if (!items.length) {
    el.innerHTML = `<div class="empty">No activity yet. Start trading and betting!</div>`;
    return;
  }
  el.innerHTML = items.slice(0, 100).map((i) => i.node).join("");
}
function settledBetRow(b) {
  const cls = b.status;
  const label = b.status === "won" ? `+${money(b.toReturn - b.stake)}` : b.status === "push" ? "refunded" : `-${money(b.stake)}`;
  return `<div class="list-row">
    <div class="lr-main">
      <span class="lr-title">${b.teamName} <span class="badge ${cls}">${b.status.toUpperCase()}</span></span>
      <span class="lr-sub">${b.name} · ${new Date(b.settledAt || b.placedAt).toLocaleString()}</span>
    </div>
    <div class="lr-right"><span class="lr-title ${b.status === "won" ? "up" : b.status === "lost" ? "down" : "muted"}">${label}</span></div>
  </div>`;
}
function txnRow(tx) {
  return `<div class="list-row">
    <div class="lr-main"><span class="lr-sub">${tx.text}</span></div>
    <div class="lr-right"><span class="lr-sub">${new Date(tx.t).toLocaleString()}</span></div>
  </div>`;
}

// ---------------------------------------------------------------------------
// Health / status
// ---------------------------------------------------------------------------
async function checkHealth() {
  try {
    const data = await api("/api/health");
    const okCount = data.providers.filter((p) => p.ok).length;
    const dot = $("#statusDot");
    const text = $("#statusText");
    if (okCount === data.providers.length) {
      dot.className = "status-dot ok";
      text.textContent = "live data connected";
    } else if (okCount > 0) {
      dot.className = "status-dot warn";
      text.textContent = `${okCount}/${data.providers.length} providers live`;
    } else {
      dot.className = "status-dot bad";
      text.textContent = "data providers unreachable";
    }
    dot.title = data.providers.map((p) => `${p.name}: ${p.ok ? "OK" : "DOWN"}`).join("\n");
  } catch (e) {
    $("#statusDot").className = "status-dot bad";
    $("#statusText").textContent = "backend offline";
  }
}

// ---------------------------------------------------------------------------
// Orchestration
// ---------------------------------------------------------------------------
function afterDataUpdate() {
  snapshotHistory();
  saveState();
  renderHeader();
  renderDashboard();
}
function renderAll() {
  renderHeader();
  renderDashboard();
  renderActivity();
}

function switchTab(name) {
  document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.dataset.tab === name));
  document.querySelectorAll(".panel").forEach((p) => p.classList.toggle("active", p.id === "tab-" + name));
  if (name === "stocks") refreshStocks();
  if (name === "crypto") refreshCrypto();
  if (name === "sports") refreshSports();
  if (name === "activity") renderActivity();
  if (name === "dashboard") renderDashboard();
}

function init() {
  // tabs
  $("#tabs").addEventListener("click", (e) => {
    const btn = e.target.closest(".tab");
    if (btn) switchTab(btn.dataset.tab);
  });
  $("#refreshStocks").addEventListener("click", refreshStocks);
  $("#refreshCrypto").addEventListener("click", refreshCrypto);
  $("#refreshSports").addEventListener("click", refreshSports);
  $("#leagueSelect").addEventListener("change", refreshSports);
  $("#resetGame").addEventListener("click", () => {
    if (confirm("Reset the game? This wipes your cash, holdings and bets.")) {
      state = freshState();
      saveState();
      prices && Object.keys(prices).forEach((k) => delete prices[k]);
      renderAll();
      toast("Game reset — you're back to " + money(STARTING_CASH), "ok");
    }
  });
  $("#modalBackdrop").addEventListener("click", (e) => {
    if (e.target === $("#modalBackdrop")) closeModal();
  });
  setupStockSearch();
  setupLeagues();

  renderAll();
  checkHealth();

  // initial data loads
  refreshStocks();
  refreshCrypto().then(() => {
    // stash pretty crypto symbols for held positions
    api("/api/crypto/markets?per_page=100").then((d) => stashCryptoSymbols(d.coins)).catch(() => {});
  });
  settleBets().then(renderAll);

  // periodic refresh of held/watchlist prices + bet settlement
  setInterval(() => {
    checkHealth();
    const activeTab = document.querySelector(".panel.active")?.id;
    if (activeTab === "tab-stocks") refreshStocks();
    else {
      // keep held prices fresh in the background for net-worth accuracy
      refreshHeldPrices();
    }
    if (activeTab === "tab-crypto") refreshCrypto();
    settleBets().then(() => { renderHeader(); renderDashboard(); });
  }, 45000);
}

// Refresh only prices for held assets (background, cheap).
async function refreshHeldPrices() {
  const stockSyms = Object.values(state.positions).filter((p) => p.type === "stock").map((p) => p.symbol);
  const cryptoIds = Object.values(state.positions).filter((p) => p.type === "crypto").map((p) => p.id);
  try {
    if (stockSyms.length) {
      const d = await api(`/api/stocks/quote?symbols=${stockSyms.join(",")}`);
      d.quotes.forEach((q) => (prices["stock:" + q.symbol] = { ...(prices["stock:" + q.symbol] || {}), price: q.price }));
    }
    if (cryptoIds.length) {
      const d = await api(`/api/crypto/markets?per_page=100`);
      d.coins.forEach((c) => { if (prices["crypto:" + c.id]) prices["crypto:" + c.id].price = c.price; });
    }
    afterDataUpdate();
  } catch (e) { /* ignore background errors */ }
}

document.addEventListener("DOMContentLoaded", init);
