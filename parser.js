// parser.js
// Turns a free-text request ("Starbelly tonight at 7:30 for 4") into a
// structured booking object using Claude. Claude resolves relative dates
// ("tonight", "Friday") against the current date in your timezone.

import Anthropic from "@anthropic-ai/sdk";

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

// Your home base — used to disambiguate restaurant search.
const DEFAULT_CITY = process.env.DEFAULT_CITY || "Calgary, AB";
const TIMEZONE = process.env.TIMEZONE || "America/Edmonton";

/**
 * @param {string} text  raw message from Telegram
 * @returns {Promise<{restaurant:string, city:string, date:string, time:string, partySize:number}|{error:string}>}
 */
export async function parseRequest(text) {
  const now = new Date().toLocaleString("en-CA", { timeZone: TIMEZONE });

  const system = `You convert restaurant reservation requests into JSON.
The current local date/time is: ${now} (timezone ${TIMEZONE}).
Default city if none is given: ${DEFAULT_CITY}.

Return ONLY a JSON object, no prose, no markdown fences, with these keys:
  restaurant: string        // restaurant name as the user gave it
  city:       string        // city/area for the search; default to the city above
  date:       string        // absolute date as YYYY-MM-DD, resolved from words like "tonight"/"Friday"
  time:       string        // 24-hour HH:MM
  partySize:  number        // integer number of people

If the message is missing the restaurant, time, or party size and you cannot
reasonably infer it, instead return: {"error":"<short explanation of what's missing>"}.`;

  const resp = await anthropic.messages.create({
    model: "claude-sonnet-4-20250514",
    max_tokens: 300,
    system,
    messages: [{ role: "user", content: text }],
  });

  const raw = resp.content
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("")
    .replace(/```json|```/g, "")
    .trim();

  try {
    return JSON.parse(raw);
  } catch {
    return { error: `Couldn't understand that. I parsed: ${raw}` };
  }
}
