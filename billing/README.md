# Steam memberships

Phoenix uses the existing Steam session validator and browser CSRF pipeline. The
private Node worker is the sole Stripe API client. Keep its socket private.
Stripe CLI forwarding only goes to the raw signature endpoint. Never forward
directly to the worker or expose its member API over TCP.

## Sandbox

Use a private directory at ~/stripe-work with a disposable, socket-only MariaDB
instance (sql.sock, database billing_test, current Unix user). The server and
test runner use the sandbox secret in ~/stripe_key.txt. Set files to 0600 and
directories to 0700. Keep secrets outside Git. In billing run npm ci --ignore-scripts
then node setup.cjs. Write the Stripe CLI listen signing secret to the private
file webhook in the work directory and put a synthetic admin SteamID64 in admins.
Run node server.cjs or use the example user service. Set KG_BILLING_SOCKET in the
test Phoenix process to the absolute path of members.sock in the work directory.
Forward stripe listen to the local test endpoint /donate/stripe. Use only test
payment methods and synthetic accounts.

Run npm test and node cycle.cjs in billing. The clock test exercises a missed
payment and recovery, period-end cancellation and final termination. From the
site root run MIX_ENV=test mix run --no-start test/membership_sandbox.exs.
Complete all five hosted sessions in the sandbox. In Kogasatopia run
python3 tools/tests/test_membership_delivery.py after those rewards exist.
This uses temporary tables. Test real redemption separately on a disposable
game server with an isolated copy of the server_mail database. The live
plugin intentionally ignores the sandbox queue.

## Activation checklist

* Review the Stripe public business name, support details, statement descriptor,
  account branding, receipts, invoice PDFs, refund policy, applicable tax settings
  and mandatory disclosures. Do not put personal information in Stripe product
  descriptions. Verify the customer-facing surfaces with the account owner.
* Use a separate private KG_LIVE_DIR and live Webhook endpoint at
  https://kogasa.tf/donate/stripe. Subscribe to checkout.session.completed,
  checkout.session.expired, checkout.session.async_payment_succeeded,
  checkout.session.async_payment_failed, customer.subscription.created,
  customer.subscription.updated, customer.subscription.deleted,
  invoice.paid, invoice.payment_failed and invoice.payment_action_required.
  Enable Stripe Billing recovery emails and retry settings. Use the endpoint's
  own webhook signing secret in webhook. Never use the CLI secret for live events.
* Provision database.json with socketPath, database, user and password for the
  same MariaDB schema as server_mail. Have a DBA apply schema.sql and limit the
  worker to its kg_ tables. Use a separate grants policy for the game plugin
  (read membership, environment and reward records, update mail_id only).
  Put authorized SteamID64s one per line in admins. Never copy sandbox records.
* Only after approval, supply the private stripe_key and activation file containing
  enable-kogasa-live and set KG_BILLING_MODE=live for setup and the worker. Run
  node setup.cjs to create live prices and portal configuration. Use the correct
  worker WorkingDirectory and KG_LIVE_DIR in the service. Keep all secret values
  out of unit files. Point Phoenix KG_BILLING_SOCKET at the live members.sock.
  Install membership.smx (1.1 or later) alongside server_mail and points_store
  with the matching votemenu, permamute, nativevotes_mapchooser and
  nativevotes_rockthevote builds on each game server between maps. Build
  all four with Kogasatopia's scripting/include/membership_votes.inc.
  The game polls live memberships every 20 seconds. Loodie and Daniel grant
  subscriber1 (2×) and Nigel & Onyx grants subscriber2 (3×) for votes only.
  Use the higher of the manual and subscriber weights. Blacklists take priority.
  Sandbox purchases and one-time payments grant no vote weight.
  Deploy Phoenix only when its matching worker is ready.
* Monitor kg_events.done, kg_members.refreshed, pending kg_rewards.mail_id and
  Stripe delivery failures. The worker polls every ten seconds, checks accounts
  after 15 minutes and serializes changes per Steam account. Reconcile failed
  creating orders older than 23 hours manually using the order UUID in Stripe.
  Avoid resetting reward IDs. Repeated sends use the same mail idempotency key.
  Refunds and disputes after fulfillment require manual review. Never silently
  debit a player's balance. Admin suspension hides tier access and prevents new
  checkout. Existing obligations and billing continue until canceled in Stripe.
* To pause new sales disable checkout routes, keeping webhook processing,
  Portal access and reconciliation running for existing subscribers.
