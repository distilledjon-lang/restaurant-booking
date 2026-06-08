// save-session.js
// Run ONCE on your own machine:  npm run save-session
// Opens a real browser window, you log into OpenTable by hand (do the SMS
// verification once), then press Enter here. Your cookies are written to
// session.json, which booker.js reuses so bookings don't re-verify.
//
// Commit session.json as an encrypted secret or set it via Railway variables
// — do NOT push it to a public repo (it's in .gitignore).

import fs from "fs";
import readline from "readline";
import puppeteer from "puppeteer-extra";
import StealthPlugin from "puppeteer-extra-plugin-stealth";

puppeteer.use(StealthPlugin());

const wait = () =>
  new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question("\nLog in fully in the browser window, then press Enter here… ", () => {
      rl.close();
      resolve();
    });
  });

(async () => {
  const browser = await puppeteer.launch({
    headless: false, // visible so you can log in
    args: ["--window-size=1280,900"],
  });
  const page = await browser.newPage();
  await page.goto("https://www.opentable.com/", { waitUntil: "networkidle2" });
  console.log("Browser open. Sign in to OpenTable (complete any SMS step).");

  await wait();

  const cookies = await page.cookies();
  fs.writeFileSync("./session.json", JSON.stringify({ cookies }, null, 2));
  console.log(`Saved ${cookies.length} cookies to session.json`);
  await browser.close();
})();
