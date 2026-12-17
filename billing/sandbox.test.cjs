if (process.env.KG_BILLING_MODE === "live") throw Error("Sandbox only");
const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const { stripe, db, root, read } = require("./config.cjs");
const { run, webhook, tick } = require("./membership.cjs");
const { randomUUID } = require("node:crypto");
const steam = "7656119" + Math.floor(Date.now() / 1000);
const secret = read(root + "/webhook");
const rows = async (sql, ...args) => (await db.execute(sql, args))[0];
after(() => db.end());
test("invalid inputs and unauthorized admin", async () => {
  await assert.rejects(run(steam, "buy", "__proto__"));
  await assert.rejects(run("bad", "buy", "large"));
  await assert.rejects(run(steam, "portal"));
});
test("parallel checkout, change tier, portal, expired order, admin", async () => {
  const [x, y] = await Promise.all([
    run(steam, "buy", "daniel10"),
    run(steam, "buy", "daniel10"),
  ]);
  assert.equal(x.url === y.url, true);
  const z = await run(steam, "buy", "nigel");
  assert.notEqual(z.url === y.url, true);
  assert.ok(
    (await run(steam, "portal")).url.startsWith("https://billing.stripe.com/"),
  );
  const sessions = await rows(
    "SELECT session_id,state FROM kg_orders WHERE steam=?",
    steam,
  );
  assert.equal(sessions.length, 2);
  for (const s of sessions)
    if (s.state === "open") await stripe.checkout.sessions.expire(s.session_id);
  await run(steam, "sync");
  assert.equal(
    (
      await rows(
        "SELECT * FROM kg_orders WHERE steam=? AND state='expired'",
        steam,
      )
    ).length,
    2,
  );
  await assert.rejects(run(steam, "suspend", null, steam));
  const admin = read(root + "/admins").split(/\s+/)[0];
  await run(steam, "suspend", null, admin);
  assert.ok((await run(steam, "view")).suspended);
  await assert.rejects(run(steam, "buy", "small"));
  await run(steam, "restore", null, admin);
  assert.equal((await run(steam, "view")).suspended, false);
});
test("signed retries, wrong mode, tampering, stale timestamp, unknown customer", async () => {
  const [{ customer }] = await rows(
    "SELECT customer FROM kg_members WHERE steam=?",
    steam,
  );
  const id = "evt_" + randomUUID();
  const data = {
    id,
    type: "invoice.payment_failed",
    livemode: false,
    data: { object: { customer } },
  };
  const send = async (event, age = 0, tamper = false) => {
    const payload = JSON.stringify(event);
    const sig = stripe.webhooks.generateTestHeaderString({
      payload,
      secret,
      timestamp: Math.floor(Date.now() / 1000) - age,
    });
    await webhook(Buffer.from(payload + (tamper ? " " : "")), sig, secret);
  };
  await assert.rejects(send(data, 400));
  await assert.rejects(send(data, 0, true));
  await assert.rejects(send({ ...data, livemode: true }));
  await send({ ...data, data: { object: { customer: "cus_unassociated" } } });
  assert.equal(
    (await rows("SELECT * FROM kg_events WHERE id=?", id)).length,
    0,
  );
  await Promise.all([send(data), send(data)]);
  await tick();
  const events = await rows("SELECT done FROM kg_events WHERE id=?", id);
  assert.equal(events.length, 1);
  assert.equal(events[0].done, 1);
});
