# PolyScan V2.1 - Polymarket Scanner

A real-time Polymarket monitoring service that sends Telegram alerts for significant market events. V2 adds **context-rich alerts**, **critical/digest classification**, and **investigation links**. V2.1 improves digest formatting with **aggregated rule lines** and **window metrics**.

## Features

### V1 Rules (Alert Triggers)
- **Price Jump Detection** - Alerts when YES price moves ≥7% absolute or ≥35% relative
- **Stale Market Detection** - Alerts when active markets haven't updated in 30+ minutes
- **YES+NO Inconsistency** - Alerts when YES + NO prices don't sum to ~100% (arbitrage opportunities)
- **Volume Spike Detection** - Alerts on $10k+ volume spikes with minimal price movement

### V2 Enhancements
- **Context Enrichment** - Each alert includes price trends, volume deltas, relative ranking
- **Critical vs Digest** - High-impact alerts sent immediately; low-urgency batched into 5-min digests
- **Investigation Links** - One-click links to Google News, X/Twitter, and web search
- **Event Shock Detection** - Multiple markets in same event triggering = critical

### V2.1 Digest Improvements
- **Rule Aggregation** - Multiple alerts for the same rule are collapsed into one line
- **Window Metrics** - Shows net price move and volume over the entire context window
- **Jump Count** - Displays number of significant price changes (`n=X`)
- **Per-Event Links** - Investigation links shown once per event group

## Quick Start

```bash
# Install dependencies
npm install

# Configure environment
cp .env.example .env
# Edit .env with your Telegram bot token and chat ID

# Run in development
npm run dev

# Build and run in production
npm run build && npm start
```

## Configuration

### Core Settings
| Variable | Default | Description |
|----------|---------|-------------|
| `TELEGRAM_BOT_TOKEN` | *required* | Your Telegram bot token from @BotFather |
| `TELEGRAM_CHAT_ID` | *required* | Chat ID(s) to send alerts to (comma-separated for multiple) |
| `POLL_INTERVAL_MS` | 15000 | How often to poll Polymarket (ms) |
| `HISTORY_SIZE` | 20 | Snapshots to keep per market |
| `ALERT_COOLDOWN_MS` | 1800000 | Per-market alert cooldown (30 min) |
| `MAX_ALERTS_PER_MIN` | 20 | Global rate limit |
| `PERSIST_STATE` | false | Save state to disk for restart recovery |
| `STATE_PATH` | ./data/last_state.json | Path to state file |

### V1 Rule Thresholds
| Variable | Default | Description |
|----------|---------|-------------|
| `PRICE_JUMP_ABS` | 0.07 | Absolute price change threshold (7%) |
| `PRICE_JUMP_PCT` | 0.35 | Relative price change threshold (35%) |
| `STALE_MS` | 1800000 | Stale market threshold (30 min) |
| `YESNO_GAP` | 0.03 | YES+NO sum deviation threshold (3%) |
| `VOL_SPIKE` | 10000 | Volume spike threshold ($10k) |
| `VOL_SPIKE_PRICE_MAX_MOVE` | 0.01 | Max price move for volume spike (1%) |

### V2 Settings
| Variable | Default | Description |
|----------|---------|-------------|
| `DIGEST_ENABLED` | true | Enable digest bundling |
| `DIGEST_WINDOW_MS` | 300000 | Digest window (5 min) |
| `DIGEST_MAX_ITEMS_PER_EVENT` | 5 | Max rule aggregates per event in digest |
| `DIGEST_MAX_EVENTS` | 10 | Max events in digest |
| `CRITICAL_ENABLED` | true | Enable critical alerts |
| `DIGEST_JUMP_EPS` | 0.005 | Min price change to count as a "jump" (0.5%) |

### V2 Critical Thresholds
| Variable | Default | Description |
|----------|---------|-------------|
| `CRIT_PRICE_JUMP_ABS` | 0.15 | C1: Huge jump threshold (15%) |
| `CRIT_JUMP_WITH_VOL_PRICE_ABS` | 0.07 | C2: Jump+volume price (7%) |
| `CRIT_JUMP_WITH_VOL_MIN_VOL` | 25000 | C2: Jump+volume min ($25k) |
| `CRIT_YESNO_GAP` | 0.08 | C3: Extreme gap (8%) |
| `CRIT_YESNO_MIN_TOTAL_VOL` | 5000 | C3: Min volume for gap ($5k) |
| `CRIT_EVENT_SHOCK_COUNT` | 2 | C4: Markets for event shock |
| `CRIT_SUSTAINED_MOVE_ABS_60S` | 0.10 | C5: Sustained move 60s (10%) |

**Note:** Config values are strictly validated. Use integers for `*_MS` values (no suffixes like `15s`).

## V2 Alert Flow

```
Poll → Rules → Dedup → Enrich → Classify → Route
                                    │
                    ┌───────────────┼───────────────┐
                    ▼                               ▼
              Critical                          Digest
           (send immediately)              (buffer 5 min)
                    │                               │
                    ▼                               ▼
              ┌─────────┐                    ┌─────────┐
              │ Context │                    │ Grouped │
              │ + Links │                    │ + Scored│
              └─────────┘                    └─────────┘
```

### Critical Alert Triggers
An alert is classified as **critical** if ANY of these conditions are met:
- **C1**: Price jump ≥15% in one poll
- **C2**: Price jump ≥7% AND volume increase ≥$25k
- **C3**: YES+NO gap ≥8% AND total volume ≥$5k
- **C4**: ≥2 markets in same event trigger alerts
- **C5**: Sustained price move ≥10% over 60 seconds

### Digest Format (V2.1)

Digest messages are grouped by event, with alerts aggregated by rule:

```
📋 Digest (5min window)
12 alerts across 3 events

Will Trump win 2024? (4 alerts)
  • 📈 Price Jump: YES 45→52 (+7.0pp/5m), vol +$15.2K, rank p=top5, n=2
  • 📊 Volume Spike: YES 51→52 (+1.0pp/5m), vol +$82.3K
  🔍 PM | News | X | Web

Bitcoin above $100k by EOY (3 alerts)
  • 📈 Price Jump: YES 23→28 (+5.0pp/3m), vol +$8.1K
  🔍 PM | News | X | Web
```

**Line format:** `{dir} {ruleName}: YES {start}→{end} ({deltaPp}pp/{windowMins}m), vol +${deltaVol}, rank p={priceRank} v={volRank}, n={count}`

- **dir**: Price direction emoji (📈/📉/➡️)
- **start/end**: Window start and end YES prices (%)
- **deltaPp**: Net price change in percentage points
- **windowMins**: Time span of the context window
- **vol**: Volume delta (shown only if positive)
- **rank**: Relative ranking vs other alerts (shown only if notable)
- **n**: Alert count or jump count (shown only if >1)

### Digest Scoring
Alerts in digest are ranked by score:
- +3: Price jump rule
- +2: Volume spike rule
- +2: YES+NO inconsistency
- +1: Top 5% volume delta
- +1: Multiple alerts for same rule (count bonus)

## Getting Telegram Credentials

1. Message [@BotFather](https://t.me/BotFather) on Telegram
2. Send `/newbot` and follow the prompts
3. Copy the bot token to `TELEGRAM_BOT_TOKEN`
4. Start a chat with your bot and send a message
5. Visit `https://api.telegram.org/bot<TOKEN>/getUpdates`
6. Find your `chat.id` and copy to `TELEGRAM_CHAT_ID`

## Architecture

```
┌─────────────┐     ┌──────────────────┐     ┌─────────────┐
│  Polymarket │────▶│  PolyScan V2.1   │────▶│  Telegram   │
│     API     │     │                  │     │     Bot     │
└─────────────┘     └──────────────────┘     └─────────────┘
                           │
         ┌─────────────────┼─────────────────┐
         ▼                 ▼                 ▼
   ┌──────────┐     ┌──────────┐     ┌──────────┐
   │  Rules   │     │ Enricher │     │  Router  │
   │ (V1)     │────▶│ (Context)│────▶│(Crit/Dig)│
   └──────────┘     └──────────┘     └──────────┘
```

## Project Structure

```
src/
├── index.ts              # Main V2 polling loop
├── config.ts             # Environment config
├── state.ts              # In-memory ring buffer state
├── persistence.ts        # Optional disk persistence
├── polymarket/
│   ├── client.ts         # Polymarket API client
│   └── types.ts          # MarketSnapshot types
├── rules/
│   ├── priceJump.ts      # Price jump detection
│   ├── staleMarket.ts    # Stale market detection
│   ├── yesNoInconsistency.ts  # Arb gap detection
│   ├── volumeSpike.ts    # Volume spike detection
│   └── index.ts          # Rule runner
├── enrich/
│   ├── types.ts          # EnrichedAlert, AlertContext, WindowContext
│   ├── context.ts        # Context + window metrics computation
│   ├── severity.ts       # Critical vs digest classification
│   ├── investigation.ts  # Investigation links
│   └── index.ts          # Enrichment pipeline
└── alerts/
    ├── telegram.ts       # Telegram sender + formatters
    ├── dedupe.ts         # Cooldown + rate limiting
    └── digest.ts         # Digest buffer + rule aggregation
```

## License

MIT
