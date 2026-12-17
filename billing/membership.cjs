const { randomUUID } = require("node:crypto");
const { stripe, db, plans, root, read, live } = require("./config.cjs");
const {
  prices,
  portal,
  live: catalogLive,
} = JSON.parse(read(root + "/catalog.json"));
if (live !== catalogLive) throw Error("Wrong price catalog");
const home = "https://kogasa.tf/donate";
const now = () => Math.floor(Date.now() / 1000);
const valid = (id) => typeof id === "string" && /^7656119\d{10}$/.test(id);
function check(v) {
  if (!v) throw Error("Invalid billing state");
}
async function locked(steam, fn) {
  check(valid(steam));
  const conn = await db.getConnection();
  const q = async (sql, ...args) => (await conn.execute(sql, args))[0];
  const name = "kg:" + steam;
  try {
    check((await q("SELECT GET_LOCK(?,5) ok", name))[0].ok === 1);
    return await fn(q);
  } finally {
    try {
      await q("SELECT RELEASE_LOCK(?)", name);
      conn.release();
    } catch {
      conn.destroy();
    }
  }
}
async function checkout(q, m, o) {
  const { sku, id } = o;
  const monthly = plans[sku][2];
  const metadata = { kg_order: id };
  const session = await stripe.checkout.sessions.create(
    {
      customer: m.customer,
      mode: monthly ? "subscription" : "payment",
      allowed_payment_method_types: ["card"],
      line_items: [{ price: prices[sku], quantity: 1 }],
      success_url: home + "?checkout=complete",
      cancel_url: home,
      metadata,
      ...(monthly
        ? { subscription_data: { metadata } }
        : { payment_intent_data: { metadata } }),
    },
    { idempotencyKey: "kg:" + id },
  );
  check(session.livemode === live && session.customer === m.customer);
  await q(
    "UPDATE kg_orders SET session_id=?, state='open' WHERE id=?",
    session.id,
    id,
  );
  return session;
}
async function reward(q, steam, id, gems, firstInvoice = false) {
  await q(
    "INSERT INTO kg_rewards(steam,source_id,gems,first_invoice) VALUES(?,?,?,?) ON DUPLICATE KEY UPDATE source_id=source_id",
    steam,
    id,
    gems,
    firstInvoice,
  );
}
// Read settled invoices independently of event ordering and the current subscription
// status. A recovered renewal can arrive after another period has already begun.
async function invoiceRewards(q, m, o) {
  const amount = plans[o.sku][1];
  for await (const inv of stripe.invoices.list({
    customer: m.customer,
    subscription: o.subscription_id,
    status: "paid",
    limit: 100,
  })) {
    if (
      inv.livemode !== live ||
      inv.customer !== m.customer ||
      inv.parent?.subscription_details?.subscription !== o.subscription_id ||
      !["subscription_create", "subscription_cycle"].includes(
        inv.billing_reason,
      ) ||
      inv.amount_paid !== amount ||
      inv.currency !== "usd" ||
      inv.lines.has_more ||
      inv.lines.data.length !== 1
    )
      continue;
    const line = inv.lines.data[0];
    if (
      line.quantity !== 1 ||
      line.pricing?.price_details?.price !== prices[o.sku] ||
      line.parent?.subscription_item_details?.proration !== false
    )
      continue;
    if ((await q("SELECT id FROM kg_rewards WHERE source_id=?", inv.id)).length)
      continue;
    const payments = await stripe.invoicePayments.list({
      invoice: inv.id,
      status: "paid",
      expand: ["data.payment.payment_intent.latest_charge"],
    });
    const [p] = payments.data;
    const pi = p?.payment?.payment_intent;
    if (
      payments.data.length === 1 &&
      p.amount_paid === amount &&
      pi?.status === "succeeded" &&
      pi.customer === m.customer &&
      pi.currency === "usd" &&
      pi.amount_received === amount &&
      pi.latest_charge?.paid &&
      !pi.latest_charge.amount_refunded &&
      !pi.latest_charge.disputed
    )
      await reward(q, m.steam, inv.id, amount, inv.billing_reason === "subscription_create");
  }
}
async function refresh(q, m) {
  const orders = await q(
    "SELECT * FROM kg_orders WHERE steam=? AND state IN ('creating','open','tracking') ORDER BY created",
    m.steam,
  );
  let tier = null,
    status = "none",
    until = 0,
    ending = false,
    pending = null;
  for (const o of orders) {
    const [, amount, monthly] = plans[o.sku];
    if (!o.session_id) {
      if (now() - o.created > 82800) {
        console.error("Review unresolved session");
        if (monthly) pending = { blocked: true };
        continue;
      }
      o.session_id = (await checkout(q, m, o)).id;
    }
    if (!o.subscription_id) {
      const s = await stripe.checkout.sessions.retrieve(o.session_id, {
        expand: ["line_items", "payment_intent.latest_charge"],
      });
      check(
        s.livemode === live &&
          s.customer === m.customer &&
          s.metadata.kg_order === o.id,
      );
      if (s.status === "expired") {
        await q("UPDATE kg_orders SET state='expired' WHERE id=?", o.id);
        continue;
      }
      if (s.status === "open") {
        if (monthly) pending = { sku: o.sku, url: s.url, id: s.id };
        continue;
      }
      check(
        s.status === "complete" &&
          s.currency === "usd" &&
          s.amount_total === amount &&
          s.line_items.data.length === 1 &&
          s.line_items.data[0].price.id === prices[o.sku] &&
          s.line_items.data[0].quantity === 1,
      );
      if (!monthly) {
        const pi = s.payment_intent;
        if (s.payment_status !== "paid") continue;
        check(
          s.mode === "payment" &&
            pi.status === "succeeded" &&
            pi.customer === m.customer &&
            pi.amount_received === amount &&
            pi.currency === "usd" &&
            pi.metadata.kg_order === o.id,
        );
        if (!pi.latest_charge.amount_refunded && !pi.latest_charge.disputed)
          await reward(q, m.steam, pi.id, amount);
        await q("UPDATE kg_orders SET state='closed' WHERE id=?", o.id);
        continue;
      }
      check(s.mode === "subscription" && s.subscription);
      o.subscription_id = s.subscription;
      await q(
        "UPDATE kg_orders SET state='tracking',subscription_id=? WHERE id=?",
        s.subscription,
        o.id,
      );
    }
    const sub = await stripe.subscriptions.retrieve(o.subscription_id, {
      expand: ["latest_invoice"],
    });
    check(
      sub.livemode === live &&
        sub.customer === m.customer &&
        sub.metadata.kg_order === o.id,
    );
    await invoiceRewards(q, m, o);
    if (["canceled", "incomplete_expired"].includes(sub.status)) {
      await q("UPDATE kg_orders SET state='closed' WHERE id=?", o.id);
      continue;
    }
    const [item] = sub.items.data;
    check(
      !tier &&
        sub.items.data.length === 1 &&
        item.quantity === 1 &&
        item.price.id === prices[o.sku],
    );
    tier = o.sku;
    status = sub.status;
    ending = !!(sub.cancel_at_period_end || sub.cancel_at);
    until = Math.min(
      item.current_period_end,
      sub.cancel_at || item.current_period_end,
    );
    if (status === "active" && sub.latest_invoice?.status !== "paid")
      status = "payment_pending";
  }
  await q(
    "UPDATE kg_members SET tier=?,status=?,until_ts=?,ending=?,refreshed=? WHERE steam=?",
    tier,
    status,
    until,
    ending,
    now(),
    m.steam,
  );
  return { tier, status, until, ending, pending };
}
async function run(steam, op, sku, actor) {
  return locked(steam, async (q) => {
    if (op === "buy") {
      const [recent] = await q(
        "SELECT COUNT(*) n FROM kg_orders WHERE steam=? AND created>UNIX_TIMESTAMP()-3600",
        steam,
      );
      check(recent.n < 15);
      check(typeof sku === "string" && Object.hasOwn(plans, sku));
      check(sku !== "loodie" && sku !== "daniel");
      await q(
        "INSERT INTO kg_members(steam) VALUES(?) ON DUPLICATE KEY UPDATE steam=steam",
        steam,
      );
    }
    const [m] = await q("SELECT * FROM kg_members WHERE steam=?", steam);
    if (op === "view") {
      const rewards = await q(
        "SELECT gems,mail_id IS NOT NULL AS sent FROM kg_rewards WHERE steam=? ORDER BY id DESC LIMIT 10",
        steam,
      );
      return {
        live,
        tier: m?.tier ?? null,
        status: m?.status || "none",
        until: m?.until_ts || 0,
        ending: !!m?.ending,
        suspended: !!m?.suspended,
        portal: !!m?.customer,
        rewards,
        plans,
      };
    }
    check(m);
    if (["suspend", "restore", "refresh"].includes(op)) {
      check(
        valid(actor) &&
          read(root + "/admins")
            .split(/\s+/)
            .includes(actor),
      );
      await q(
        "INSERT INTO kg_actions(actor,steam,action,created) VALUES(?,?,?,?)",
        actor,
        steam,
        op,
        now(),
      );
      if (op !== "refresh")
        await q(
          "UPDATE kg_members SET suspended=? WHERE steam=?",
          op === "suspend",
          steam,
        );
      else await refresh(q, m);
      return { ok: true };
    }
    if (op === "portal" || op === "cancel") {
      check(m.customer);
      const options = {
        customer: m.customer,
        configuration: portal,
        return_url: home,
      };
      if (op === "cancel") {
        const [order] = await q(
          "SELECT subscription_id FROM kg_orders WHERE steam=? AND state='tracking'",
          steam,
        );
        check(order?.subscription_id);
        options.flow_data = {
          type: "subscription_cancel",
          subscription_cancel: { subscription: order.subscription_id },
          after_completion: {
            type: "redirect",
            redirect: { return_url: home + "?checkout=complete" },
          },
        };
      }
      return { url: (await stripe.billingPortal.sessions.create(options)).url };
    }
    if (op === "sync") {
      await refresh(q, m);
      return { ok: true };
    }
    check(op === "buy" && !m.suspended);
    if (!m.customer) {
      m.customer = (
        await stripe.customers.create(
          {},
          {
            idempotencyKey:
              (live ? "account:" : "sandbox-web-v1:") +
              require("node:crypto")
                .createHash("sha256")
                .update(steam)
                .digest("hex"),
          },
        )
      ).id;
      await q(
        "UPDATE kg_members SET customer=? WHERE steam=?",
        m.customer,
        steam,
      );
    }
    const { tier, pending } = await refresh(q, m);
    if (plans[sku][2]) {
      check(!tier);
      if (pending) {
        check(!pending.blocked);
        if (pending.sku === sku) return { url: pending.url };
        await stripe.checkout.sessions.expire(pending.id);
        await refresh(q, m);
      }
    }
    const [open] = await q(
      "SELECT session_id FROM kg_orders WHERE steam=? AND sku=? AND state='open'",
      steam,
      sku,
    );
    if (open)
      return {
        url: (await stripe.checkout.sessions.retrieve(open.session_id)).url,
      };
    const id = randomUUID();
    await q(
      "INSERT INTO kg_orders(id,steam,sku,created) VALUES(?,?,?,?)",
      id,
      steam,
      sku,
      now(),
    );
    return { url: (await checkout(q, m, { id, sku })).url };
  });
}
async function webhook(raw, sig, secret) {
  const e = stripe.webhooks.constructEvent(raw, sig, secret);
  check(e.livemode === live);
  if (
    !/^(checkout\.session|customer\.subscription|invoice|payment_intent|charge)\./.test(
      e.type,
    )
  )
    return;
  const customer = e.data.object.customer;
  if (typeof customer !== "string") return;
  await db.execute(
    "INSERT INTO kg_events(id,steam) SELECT ?,steam FROM kg_members WHERE customer=? ON DUPLICATE KEY UPDATE id=id",
    [e.id, customer],
  );
}
async function tick() {
  const [jobs] = await db.query(
    "SELECT steam FROM kg_members WHERE refreshed<UNIX_TIMESTAMP()-900 OR steam IN (SELECT steam FROM kg_events WHERE done=0) ORDER BY refreshed LIMIT 100",
  );
  for (const { steam } of jobs) {
    try {
      const [events] = await db.execute(
        "SELECT id FROM kg_events WHERE steam=? AND done=0",
        [steam],
      );
      await run(steam, "sync");
      if (events.length)
        await db.query("UPDATE kg_events SET done=1 WHERE id IN (?)", [
          events.map((e) => e.id),
        ]);
    } catch {
      console.error("Membership reconciliation deferred");
    }
  }
}
module.exports = { run, webhook, tick, refresh, locked };
