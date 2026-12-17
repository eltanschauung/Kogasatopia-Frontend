const fs = require("node:fs");
const path = require("node:path");
const read = (file) => {
  const mode = fs.statSync(file).mode;
  if (mode & 0o077) throw Error("Private file permissions required");
  return fs.readFileSync(file, "utf8").trim();
};
const live = process.env.KG_BILLING_MODE === "live";
const root = live
  ? process.env.KG_LIVE_DIR
  : process.env.KG_BILLING_DIR || path.join(process.env.HOME, "stripe-work");
if (!root || fs.statSync(root).mode & 0o077)
  throw Error("Private directory required");
if (live && read(root + "/activation") !== "enable-kogasa-live")
  throw Error("Live billing disabled");
const key = live
  ? read(root + "/stripe_key")
  : read(process.env.KG_TEST_KEY_FILE || path.join(process.env.HOME, "stripe_key.txt")).match(
      /\bsk_test_[A-Za-z0-9_]+/,
    )[0];
if (!key.startsWith(live ? "sk_live_" : "sk_test_"))
  throw Error("Stripe mode mismatch");
const stripe = require("stripe")(key, { maxNetworkRetries: 2, timeout: 12000 });
const sql = live
  ? JSON.parse(read(root + "/database.json"))
  : {
      socketPath: path.join(root, "sql.sock"),
      user: process.env.USER,
      database: "billing_test",
    };
if (live && (!sql.socketPath || sql.database === "billing_test" || !sql.user))
  throw Error("Invalid mail database");
const db = require("mysql2/promise").createPool({
  socketPath: sql.socketPath,
  user: sql.user,
  password: sql.password,
  database: sql.database,
  connectionLimit: 5,
  queueLimit: 50,
});
const plans = {
  daniel10: ["The Daniel Plan", 1000, true],
  loodie20: ["The Loodie Patriot Plan", 2000, true],
  // Legacy SKUs remain available for outstanding sessions and invoice reconciliation.
  loodie: ["The Loodie Plan", 1000, true],
  daniel: ["The Daniel Plan", 2000, true],
  nigel: ["The Nigel & Onyx Plan", 4000, true],
  small: ["2,500 Gems", 2500, false],
  large: ["10,000 Gems", 10000, false],
};
module.exports = { stripe, db, plans, root, read, live };
