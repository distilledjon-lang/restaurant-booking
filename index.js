// index.js
// Telegram front end. Text it like: "Starbelly tonight at 7:30 for 4"
// It parses with Claude, books on OpenTable, and replies with the result
// (plus a screenshot). If OpenTable asks for an SMS code, the bot texts you
// for it and waits — your next message is treated as the code.

import "dotenv/config";
import TelegramBot from "node-telegram-bot-api";
import { parseRequest } from "./parser.js";
import { book } from "./booker.js";

const TOKEN = process.env.TELEGRAM_BOT_TOKEN;
// Optional: lock the bot to your own chat so nobody else can drive it.
const ALLOWED = (process.env.ALLOWED_CHAT_IDS || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

// How long to wait for you to relay an SMS code before giving up.
const CODE_TIMEOUT_MS = Number(process.env.CODE_TIMEOUT_MS || 180000); // 3 min

const bot = new TelegramBot(TOKEN, { polling: true });

// chatId -> { resolve, timer } when a booking is waiting for an SMS code.
const pendingCode = new Map();

bot.on("message", async (msg) => {
  const chatId = String(msg.chat.id);
  const text = (msg.text || "").trim();

  if (ALLOWED.length && !ALLOWED.includes(chatId)) {
    return bot.sendMessage(chatId, `Not authorized. Your chat id is ${chatId}.`);
  }

  // If we're waiting on a verification code for this chat, this message IS it.
  if (pendingCode.has(chatId)) {
    const { resolve, timer } = pendingCode.get(chatId);
    clearTimeout(timer);
    pendingCode.delete(chatId);
    const code = (text.match(/\d{4,8}/) || [text])[0]; // pull the digits
    await bot.sendMessage(chatId, `Got it — entering ${code}…`);
    resolve(code);
    return;
  }

  if (!text || text.startsWith("/start")) {
    return bot.sendMessage(
      chatId,
      "Send me a reservation like:\n" +
        "\u201cStarbelly tonight at 7:30 for 4\u201d\n" +
        "\u201cMajor Tom Friday 8pm, 2 people\u201d\n\n" +
        "If OpenTable texts you a code, just reply here with the code."
    );
  }

  await bot.sendMessage(chatId, "On it \u2014 parsing your request\u2026");

  const req = await parseRequest(text);
  if (req.error) {
    return bot.sendMessage(chatId, `\u26a0\ufe0f ${req.error}`);
  }

  await bot.sendMessage(
    chatId,
    `Booking ${req.restaurant} (${req.city}) \u2014 ${req.partySize} people, ${req.date} around ${req.time}\u2026`
  );

  // Called by the booker when OpenTable shows the SMS-code screen.
  const onNeedCode = () =>
    new Promise((resolve) => {
      bot.sendMessage(
        chatId,
        "\ud83d\udcf1 OpenTable sent a verification code to your phone. Reply with the code."
      );
      const timer = setTimeout(() => {
        pendingCode.delete(chatId);
        resolve(null); // timed out
      }, CODE_TIMEOUT_MS);
      pendingCode.set(chatId, { resolve, timer });
    });

  const result = await book(req, { onNeedCode });

  await bot.sendMessage(chatId, `${result.ok ? "\u2705" : "\u274c"} ${result.message}`);
  if (result.screenshot) {
    await bot.sendPhoto(chatId, Buffer.from(result.screenshot, "base64"), {
      caption: result.slot ? `Slot: ${result.slot}` : undefined,
    });
  }
});

bot.on("polling_error", (e) => console.error("polling_error:", e.message));
console.log("OpenTable agent running. Waiting for Telegram messages\u2026");
