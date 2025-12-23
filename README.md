# PolyScan - Polymarket Scanner

A real-time Polymarket monitoring service that sends Telegram alerts for significant market events.

## Features

- **Price Jump Detection** - Alerts when YES price moves ≥7% absolute or ≥35% relative
- **Stale Market Detection** - Alerts when active markets haven't updated in 30+ minutes
- **YES+NO Inconsistency** - Alerts when YES + NO prices don't sum to ~100% (arbitrage opportunities)
- **Volume Spike Detection** - Alerts on $10k+ volume spikes with minimal price movement

## Quick Start

1. **Install dependencies**
   ```bash
   npm install
   ```

2. **Configure environment**
   ```bash
   cp .env.example .env
   # Edit .env with your Telegram bot token and chat ID
   ```

3. **Run in development**
   ```bash
   npm run dev
   ```

4. **Build and run in production**
   ```bash
   npm run build
   npm start
   ```

## Configuration

| Variable | Default | Description |
|----------|---------|-------------|
| `TELEGRAM_BOT_TOKEN` | *required* | Your Telegram bot token from @BotFather |
| `TELEGRAM_CHAT_ID` | *required* | Chat ID to send alerts to |
| `POLL_INTERVAL_MS` | 15000 | How often to poll Polymarket (ms) |
| `PRICE_JUMP_ABS` | 0.07 | Absolute price change threshold (7%) |
| `PRICE_JUMP_PCT` | 0.35 | Relative price change threshold (35%) |
| `STALE_MS` | 1800000 | Stale market threshold (30 min) |
| `YESNO_GAP` | 0.03 | YES+NO sum deviation threshold (3%) |
| `VOL_SPIKE` | 10000 | Volume spike threshold ($10k) |
| `VOL_SPIKE_PRICE_MAX_MOVE` | 0.01 | Max price move for volume spike (1%) |
| `ALERT_COOLDOWN_MS` | 1800000 | Per-market alert cooldown (30 min) |
| `MAX_ALERTS_PER_MIN` | 20 | Global rate limit |
| `PERSIST_STATE` | false | Save state to disk for restart recovery |
| `STATE_PATH` | ./data/last_state.json | Path to state file (absolute recommended) |
| `HISTORY_SIZE` | 20 | Snapshots to keep per market |

**Note:** Config values are strictly validated. Use integers for `*_MS` values (no suffixes like `15s`).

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
│  Polymarket │────▶│  PolyScan Loop   │────▶│  Telegram   │
│     API     │     │                  │     │     Bot     │
└─────────────┘     └──────────────────┘     └─────────────┘
                           │
              ┌────────────┼────────────┐
              ▼            ▼            ▼
        ┌──────────┐ ┌──────────┐ ┌──────────┐
        │  State   │ │  Rules   │ │  Dedupe  │
        │ Manager  │ │ Engine   │ │ + Rate   │
        └──────────┘ └──────────┘ └──────────┘
```

## License

MIT

