# 📈 Invest-Live

A paper-trading / investment **simulator** where every price and outcome is
**real and live**. Start with **$100,000 in virtual cash** and:

- **Trade real stocks & ETFs** at live market prices (Apple, NVIDIA, SPY, …).
- **Trade real cryptocurrencies** at live prices (Bitcoin, Ethereum, and the top coins by market cap).
- **Bet on real sports games** (NBA, NFL, MLB, NHL, Premier League, WNBA, CFB) using real moneyline odds. Bets **settle automatically from the real final scores**.

No real money is ever involved. Your portfolio (cash, holdings, bets, history)
is saved locally in your browser — there is no account and no server-side player data.

---

## Where the data comes from (all real, all reputable)

| Asset class | Provider | Endpoint |
|-------------|----------|----------|
| Stocks & ETFs | **Yahoo Finance** (with **Stooq** as fallback) | live price, day change, exchange, history |
| Crypto | **CoinGecko** | live price, 24h change, market cap |
| Sports | **ESPN** | real fixtures, live scores, final results, betting odds |

The backend (`server.js`) is a thin, **stateless** proxy in front of these
providers. It exists only to avoid browser CORS restrictions and to cache
responses briefly so we stay within each provider's rate limits. It never
stores any player data.

---

## Running it

```bash
npm install
npm start
# open http://localhost:3000
```

That's it — no API keys required. All three providers used here expose free,
public, keyless endpoints.

> **Note on network access:** the app needs outbound internet to reach
> `query1.finance.yahoo.com`, `api.coingecko.com`, and `site.api.espn.com`.
> The status dot in the top-right shows whether each provider is reachable
> (green = all live, amber = some, red = none). If you run it inside a
> restricted/corporate network or a sandbox that blocks those hosts, prices
> and games won't load until those hosts are allowed — the app itself keeps
> working and degrades gracefully with a clear message.

---

## How the game works

- **Buying** deducts USD from your cash and adds to a position at the live price
  (average cost is tracked). **Selling** credits proceeds back to cash at the
  current live price.
- **Net worth** = cash + market value of holdings + stake in open bets, and is
  charted over time as you play.
- **Sports bets** use real moneyline odds from ESPN:
  - American odds `+150` on a $100 stake returns **$250** ($150 profit).
  - American odds `-200` on a $100 stake returns **$150** ($50 profit).
  - If odds are unavailable for a game, it's treated as even money (1:1).
  - When the real game finishes, the bet settles automatically: a win credits
    your payout, a loss forfeits the stake, and a draw/tie is refunded (push).
- **Reset** (Activity tab) wipes your progress back to the starting $100,000.

---

## Project layout

```
server.js          Express backend: live-data proxy + caching + /api/health
public/
  index.html       Single-page app shell
  styles.css       Dark finance-dashboard theme
  app.js           Game logic (portfolio, trading, betting, settlement)
```

### API endpoints (backend)

| Endpoint | Purpose |
|----------|---------|
| `GET /api/stocks/quote?symbols=AAPL,MSFT` | live equity/ETF quotes |
| `GET /api/stocks/history?symbol=AAPL&range=1mo` | price history |
| `GET /api/stocks/search?q=apple` | ticker search |
| `GET /api/crypto/markets` | top coins by market cap |
| `GET /api/crypto/history?id=bitcoin&days=30` | coin price history |
| `GET /api/sports/leagues` | supported leagues |
| `GET /api/sports/scoreboard?league=nba` | today's games + odds |
| `GET /api/sports/event?league=nba&id=<id>` | single event (for settlement) |
| `GET /api/health` | reports upstream provider reachability |

---

## Disclaimer

This is an educational simulator for entertainment only. It is **not** financial
or betting advice, and it does not involve real money or real wagering. Market
and odds data are provided by third parties and may be delayed or incomplete.
