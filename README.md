# OpenTable Reservation Agent

Text a Telegram bot a plain-English reservation request and it books an
OpenTable table for you.

> "Starbelly tonight at 7:30 for 4" → ✅ Booked Starbelly for 4 at 7:30 PM.

Same stack as the Winston tee-time agent: **Node.js + Puppeteer + Telegram**,
deployable on **Railway via GitHub**. Claude (Sonnet) does the
natural-language parsing — it resolves "tonight" / "Friday 8pm" into real dates.

## How it works

```
Telegram message ──▶ parser.js (Claude → JSON) ──▶ booker.js (Puppeteer → OpenTable) ──▶ reply + screenshot
```

## Setup

1. `npm install`
2. Copy `.env.example` to `.env` and fill in:
   - `TELEGRAM_BOT_TOKEN` — from @BotFather
   - `ANTHROPIC_API_KEY` — your Claude API key
   - `ALLOWED_CHAT_IDS` — optional; your chat id so only you can use it
3. **Capture a login session (strongly recommended):**
   ```
   npm run save-session
   ```
   A browser opens — log into OpenTable, complete the one-time SMS
   verification, press Enter. This writes `session.json`, which the bot
   reuses so it never hits SMS verification again.
4. `npm start`, then text your bot.

## Deploy on Railway

1. Push to a **private** GitHub repo (`session.json` and `.env` are
   git-ignored — keep them out of the repo).
2. New Railway project → deploy from the repo. The included `Dockerfile`
   installs system Chromium and points Puppeteer at it.
3. Add the `.env` values as Railway variables.
4. For `session.json` on Railway: paste its contents into a Railway variable
   and write it to disk on boot, or mount it as a secret file. (Cookies
   expire eventually — re-run `save-session` and update it when bookings
   start failing auth.)

## Honest limitations

- **OpenTable's ToS prohibits automated booking.** Running this risks your
  account; that's a decision only you can make. Keep request volume low and
  human-paced.
- **Bot detection.** The stealth plugin helps but isn't bulletproof; expect
  the occasional CAPTCHA or block. If it gets aggressive, a residential
  proxy in `launch()` args is the usual next step.
- **Guest mode hits SMS verification.** The bot now handles this: when
  OpenTable asks for a code, it texts you on Telegram, waits up to
  `CODE_TIMEOUT_MS` (default 3 min), and enters whatever code you reply with.
  A saved `session.json` still avoids the step entirely, so it's faster — but
  the relay means guest bookings can complete too.
- **Selectors drift.** OpenTable re-skins its pages. The lines marked
  `// VERIFY` in `booker.js` are the ones most likely to need a quick update
  against the live DOM — same maintenance rhythm as your golf bot.

## Files

| File | Purpose |
|------|---------|
| `index.js` | Telegram bot + orchestration |
| `parser.js` | Claude turns text → `{restaurant, city, date, time, partySize}` |
| `booker.js` | Puppeteer drives the OpenTable booking flow |
| `save-session.js` | One-time login capture → `session.json` |
| `Dockerfile` | Chromium + app for Railway |
