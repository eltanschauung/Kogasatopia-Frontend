const { stripe, db, plans, root, read, live } = require("./config.cjs");
const fs = require("node:fs");
async function setup() {
  for (const sql of read(__dirname + "/schema.sql").split(";"))
    if (sql.trim()) await db.query(sql);
  const mode = live ? "live" : "test";
  await db.execute("INSERT IGNORE INTO kg_environment VALUES(1,?)", [mode]);
  if (
    (
      await db.query("SELECT mode_name FROM kg_environment WHERE singleton=1")
    )[0][0].mode_name !== mode
  )
    throw Error("Unsafe database");
  const prices = {};
  for (const [sku, [name, amount, monthly]] of Object.entries(plans)) {
    const lookup_key = "kogasa_v1_" + sku;
    let [p] = (await stripe.prices.list({ lookup_keys: [lookup_key] })).data;
    if (!p)
      p = await stripe.prices.create(
        {
          lookup_key,
          unit_amount: amount,
          currency: "usd",
          product_data: { name },
          ...(monthly ? { recurring: { interval: "month" } } : {}),
        },
        { idempotencyKey: lookup_key },
      );
    if (
      p.livemode !== live ||
      !p.active ||
      p.unit_amount !== amount ||
      p.currency !== "usd" ||
      (monthly
        ? p.recurring?.interval !== "month" || p.recurring.interval_count !== 1
        : p.recurring)
    )
      throw Error("price");
    prices[sku] = p.id;
  }
  const settings = {
    business_profile: { headline: "Manage your Kogasatopia membership" },
    features: {
      customer_update: { enabled: false },
      invoice_history: { enabled: false },
      payment_method_update: { enabled: true },
      subscription_cancel: { enabled: true, mode: "at_period_end" },
      subscription_update: { enabled: false },
    },
    metadata: { app: "kogasa_v1" },
  };
  const configs = await stripe.billingPortal.configurations.list({
    limit: 100,
  });
  const prev = configs.data.find((c) => c.metadata.app === "kogasa_v1");
  const portal = prev
    ? await stripe.billingPortal.configurations.update(prev.id, settings)
    : await stripe.billingPortal.configurations.create(settings);
  fs.writeFileSync(
    root + "/catalog.json",
    JSON.stringify({ prices, portal: portal.id, live }),
    { mode: 0o600 },
  );
  console.log("Stripe prices and portal ready");
}
setup()
  .catch((e) => {
    console.error(e.type, e.code, e.param);
    process.exitCode = 1;
  })
  .finally(() => db.end());
