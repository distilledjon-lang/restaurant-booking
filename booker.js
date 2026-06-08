// booker.js
// Drives OpenTable in a real Chromium session to make a reservation.
//
// PRIMARY MODE: reuse a logged-in session saved in session.json
//   (run `npm run save-session` once locally to create it). A logged-in
//   account with a verified phone skips OpenTable's per-booking SMS step.
//
// FALLBACK MODE: book as a guest using GUEST_* env vars. Note: OpenTable
//   often demands SMS verification for guests, which a headless bot can't
//   complete on its own — that's why logged-in mode is preferred.
//
// IMPORTANT: OpenTable changes its markup periodically. The selectors below
// are written defensively (text matching + waits) but you should expect to
// tweak the few marked `// VERIFY` lines against the live site, exactly like
// you do when OpenTable/Winston change their pages.

import fs from "fs";
import puppeteer from "puppeteer-extra";
import StealthPlugin from "puppeteer-extra-plugin-stealth";

puppeteer.use(StealthPlugin());

const SESSION_FILE = "./session.json";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const GUEST = {
  firstName: process.env.GUEST_FIRST || "Jonathan",
  lastName: process.env.GUEST_LAST || "Bitonti",
  email: process.env.GUEST_EMAIL || "jonathan.bitonti@resapower.com",
  phone: process.env.GUEST_PHONE || "4034796524",
};

// Convert "HH:MM" to minutes-since-midnight for "closest slot" comparison.
const toMinutes = (hhmm) => {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
};

export async function launch() {
  return puppeteer.launch({
    headless: "new",
    executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || undefined,
    args: [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-dev-shm-usage",
      "--window-size=1280,900",
    ],
  });
}

async function newContextPage(browser) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });
  // Load cookies/localStorage from a saved login if present.
  if (fs.existsSync(SESSION_FILE)) {
    const state = JSON.parse(fs.readFileSync(SESSION_FILE, "utf8"));
    if (state.cookies?.length) await page.setCookie(...state.cookies);
  }
  return page;
}

// Click whatever "complete / confirm / reserve / book" button is on the page.
async function clickConfirm(page) {
  return page.evaluate(() => {
    const btn = Array.from(document.querySelectorAll("button")).find(
      (b) =>
        /complete|confirm|reserve|book|verify|submit/i.test(b.textContent || "") &&
        !b.disabled
    );
    if (btn) {
      btn.click();
      return true;
    }
    return false;
  });
}

// True if the page is showing an SMS-code prompt.
async function detectCodePrompt(page) {
  return page.evaluate(() => {
    const textHit = /verification code|enter the code|sent (you )?a code|one[- ]time/i.test(
      document.body.innerText
    );
    const fieldHit = !!document.querySelector(
      'input[autocomplete="one-time-code"], input[name*="code" i], input[id*="code" i], input[inputmode="numeric"]'
    );
    return textHit || fieldHit;
  });
}

// Type the relayed code into the verification field and submit.
async function enterCode(page, code) {
  const sel =
    'input[autocomplete="one-time-code"], input[name*="code" i], input[id*="code" i], input[inputmode="numeric"]'; // VERIFY
  const field = await page.$(sel);
  if (!field) return false;
  await field.click({ clickCount: 3 });
  await field.type(String(code).trim(), { delay: 40 });
  return true;
}

// True if the page shows a booking-confirmed state.
async function detectSuccess(page) {
  return page.evaluate(() =>
    /reservation (is )?confirmed|you'?re all set|booking confirmed|confirmed!/i.test(
      document.body.innerText
    )
  );
}

/**
 * Make a booking.
 * @param {{restaurant:string, city:string, date:string, time:string, partySize:number}} req
 * @param {{onNeedCode?: () => Promise<string|null>}} [opts]
 *        onNeedCode: called when OpenTable asks for an SMS code. Should ask
 *        the user and resolve with the code they relay (or null on timeout).
 * @returns {Promise<{ok:boolean, message:string, slot?:string, screenshot?:string}>}
 */
export async function book(req, opts = {}) {
  const { onNeedCode } = opts;
  const browser = await launch();
  try {
    const page = await newContextPage(browser);

    // 1) Search for the restaurant ----------------------------------------
    const query = encodeURIComponent(`${req.restaurant} ${req.city}`);
    await page.goto(`https://www.opentable.com/s?term=${query}`, {
      waitUntil: "networkidle2",
      timeout: 60000,
    });

    // Click the first restaurant result whose name matches.
    const opened = await page.evaluate((name) => {
      const cards = Array.from(
        document.querySelectorAll('a[href*="/r/"], a[href*="/restaurant/"]')
      );
      const match =
        cards.find((a) =>
          a.textContent.toLowerCase().includes(name.toLowerCase())
        ) || cards[0];
      if (match) {
        match.click();
        return true;
      }
      return false;
    }, req.restaurant);

    if (!opened) {
      return { ok: false, message: `No results for "${req.restaurant}" in ${req.city}.` };
    }
    await page.waitForNavigation({ waitUntil: "networkidle2", timeout: 60000 }).catch(() => {});

    // 2) Set party size + date via the reservation widget ------------------
    // OpenTable also accepts these as URL params; setting them on the URL is
    // the most stable approach across redesigns. covers=party, dateTime=ISO.
    const url = new URL(page.url());
    url.searchParams.set("covers", String(req.partySize));
    url.searchParams.set("dateTime", `${req.date}T${req.time}`);
    await page.goto(url.toString(), { waitUntil: "networkidle2", timeout: 60000 });

    // 3) Read available time slots, pick the one closest to requested time -
    await page
      .waitForSelector('[data-test="time-slot"], a[href*="/booking/"], button[id^="time-slot"]', {
        timeout: 20000,
      })
      .catch(() => {});

    const slots = await page.evaluate(() => {
      const els = Array.from(
        document.querySelectorAll(
          '[data-test="time-slot"], a[href*="/booking/"], button[id^="time-slot"]'
        )
      );
      return els.map((el, i) => ({
        i,
        label: (el.textContent || "").trim(),
      }));
    });

    if (!slots.length) {
      const shot = await page.screenshot({ encoding: "base64" });
      return {
        ok: false,
        message: `No available times near ${req.time} on ${req.date} for ${req.partySize}.`,
        screenshot: shot,
      };
    }

    // Parse each slot label into minutes and find the nearest to target.
    const target = toMinutes(req.time);
    const parsed = slots
      .map((s) => {
        const m = s.label.match(/(\d{1,2}):(\d{2})\s*(AM|PM)?/i);
        if (!m) return null;
        let hr = Number(m[1]);
        const min = Number(m[2]);
        const ap = (m[3] || "").toUpperCase();
        if (ap === "PM" && hr !== 12) hr += 12;
        if (ap === "AM" && hr === 12) hr = 0;
        return { ...s, mins: hr * 60 + min };
      })
      .filter(Boolean)
      .sort((a, b) => Math.abs(a.mins - target) - Math.abs(b.mins - target));

    const choice = parsed[0] || slots[0];

    // 4) Click the chosen slot --------------------------------------------
    await page.evaluate((idx) => {
      const els = Array.from(
        document.querySelectorAll(
          '[data-test="time-slot"], a[href*="/booking/"], button[id^="time-slot"]'
        )
      );
      els[idx]?.click();
    }, choice.i);

    await page.waitForNavigation({ waitUntil: "networkidle2", timeout: 60000 }).catch(() => {});

    // 5) Fill guest details if we're NOT logged in -------------------------
    // (When session.json carries a logged-in account, these fields are
    //  pre-filled / skipped and these waits simply time out harmlessly.)
    const fill = async (selector, value) => {
      const el = await page.$(selector);
      if (el) {
        await el.click({ clickCount: 3 });
        await el.type(value, { delay: 20 });
      }
    };
    await fill('input[id*="firstName"], input[name="firstName"]', GUEST.firstName); // VERIFY
    await fill('input[id*="lastName"], input[name="lastName"]', GUEST.lastName);     // VERIFY
    await fill('input[type="email"], input[id*="email"]', GUEST.email);             // VERIFY
    await fill('input[type="tel"], input[id*="phone"]', GUEST.phone);               // VERIFY

    // 6) Confirm -----------------------------------------------------------
    const confirmed = await clickConfirm(page);
    await sleep(5000);

    // 6b) SMS verification: relay the code from the user if asked ----------
    if (await detectCodePrompt(page)) {
      if (!onNeedCode) {
        const shot = await page.screenshot({ encoding: "base64" });
        return {
          ok: false,
          message:
            `OpenTable wants an SMS code for ${req.restaurant} at ${choice.label}, ` +
            `but no code relay is set up. Run save-session, or text the code support.`,
          slot: choice.label,
          screenshot: shot,
        };
      }

      const code = await onNeedCode(); // waits for the user to relay it
      if (!code) {
        const shot = await page.screenshot({ encoding: "base64" });
        return {
          ok: false,
          message: `No code received in time — didn't complete ${req.restaurant} at ${choice.label}.`,
          slot: choice.label,
          screenshot: shot,
        };
      }

      const entered = await enterCode(page, code);
      if (!entered) {
        const shot = await page.screenshot({ encoding: "base64" });
        return {
          ok: false,
          message: `Couldn't find the code field to enter "${code}" — check the screenshot.`,
          slot: choice.label,
          screenshot: shot,
        };
      }
      await sleep(2000);
      await clickConfirm(page); // submit the code / finalize
      await sleep(5000);
    }

    const shot = await page.screenshot({ encoding: "base64" });
    const ok = (await detectSuccess(page)) || confirmed;

    return {
      ok,
      message: ok
        ? `Booked ${req.restaurant} for ${req.partySize} at ${choice.label} on ${req.date}.`
        : `Reached the final step for ${choice.label} but couldn't confirm success — check the screenshot.`,
      slot: choice.label,
      screenshot: shot,
    };
  } catch (err) {
    return { ok: false, message: `Booking failed: ${err.message}` };
  } finally {
    await browser.close();
  }
}
