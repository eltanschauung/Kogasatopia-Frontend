if (process.env.KG_BILLING_MODE === "live") throw Error("Sandbox only");
const { stripe, db, root, read } = require("./config.cjs");
const { run } = require("./membership.cjs");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
async function cycle() {
  const ts = Math.floor(Date.now() / 1000);
  const clock = await stripe.testHelpers.testClocks.create({ frozen_time: ts });
  const steam = "7656119" + String(ts);
  const id = randomUUID();
  const cus = await stripe.customers.create({
    test_clock: clock.id,
    payment_method: "pm_card_visa",
    invoice_settings: { default_payment_method: "pm_card_visa" },
  });
  const price = JSON.parse(read(root + "/catalog.json")).prices.loodie20;
  const sub = await stripe.subscriptions.create({
    customer: cus.id,
    items: [{ price }],
    metadata: { kg_order: id },
  });
  await db.execute("INSERT INTO kg_members(steam,customer) VALUES(?,?)", [
    steam,
    cus.id,
  ]);
  await db.execute(
    "INSERT INTO kg_orders(id,steam,sku,created,state,session_id,subscription_id) VALUES(?,?,'loodie20',?,'tracking',?,?)",
    [id, steam, ts, clock.id, sub.id],
  );
  async function verify(status, n) {
    await run(steam, "sync");
    const view = await run(steam, "view");
    console.log("Cycle", view.status);
    assert.equal(view.status, status);
    assert.equal(view.rewards.length, n);
    assert.ok(view.rewards.every((r) => r.gems === 2000));
  }
  await verify("active", 1);
  const fail = await stripe.paymentMethods.attach(
    "pm_card_chargeCustomerFail",
    { customer: cus.id },
  );
  await stripe.subscriptions.update(sub.id, {
    default_payment_method: fail.id,
  });
  await stripe.testHelpers.testClocks.advance(clock.id, {
    frozen_time: sub.items.data[0].current_period_end + 7200,
  });
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    if (
      (await stripe.testHelpers.testClocks.retrieve(clock.id)).status ===
      "ready"
    )
      break;
  }
  await verify("past_due", 1);
  const updated = await stripe.subscriptions.retrieve(sub.id);
  await stripe.invoices.pay(updated.latest_invoice, {
    payment_method: cus.invoice_settings.default_payment_method,
  });
  await verify("active", 2);
  await stripe.subscriptions.update(sub.id, { cancel_at_period_end: true });
  await run(steam, "sync");
  assert.equal((await run(steam, "view")).ending, true);
  await stripe.subscriptions.cancel(sub.id);
  await verify("none", 2);
  await stripe.testHelpers.testClocks.del(clock.id);
}
cycle()
  .catch((e) => {
    console.log(e.type, e.code, e.param);
    process.exitCode = 1;
  })
  .finally(() => db.end());
