process.umask(0o077);
process.on("uncaughtException", () => {
  console.error("Billing stopped");
  process.exit(1);
});
const { read, root, live } = require("./config.cjs");
const { run, tick, webhook } = require("./membership.cjs");
const fs = require("node:fs");
const secret = read(root + "/webhook");
if (!/^whsec_\w+$/.test(secret)) throw Error("Missing webhook secret");
const socket = root + "/members.sock";
const server = require("node:http").createServer(async (req, res) => {
  const reply = (status, obj = {}) => {
    res.writeHead(status, {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    });
    res.end(JSON.stringify(obj));
  };
  try {
    if (req.method !== "POST") return reply(405);
    let size = 0,
      parts = [];
    for await (const part of req) {
      size += part.length;
      if (size > 512000) return reply(413);
      parts.push(part);
    }
    const body = Buffer.concat(parts);
    if (req.url === "/hook") {
      await webhook(body, req.headers["stripe-signature"], secret);
      return reply(200);
    }
    if (req.url !== "/member") return reply(404);
    const { steam, op, sku, actor } = JSON.parse(body);
    const result = await run(steam, op, sku, actor);
    if (op === "view")
      result.admin =
        fs.existsSync(root + "/admins") &&
        read(root + "/admins")
          .split(/\s+/)
          .includes(steam);
    reply(200, result);
  } catch (e) {
    reply(e.type === "StripeSignatureVerificationError" ? 400 : 503);
  }
});
async function start() {
  const [[env]] = await require("./config.cjs").db.query(
    "SELECT mode_name FROM kg_environment WHERE singleton=1",
  );
  if (env.mode_name !== (live ? "live" : "test"))
    throw Error("Unsafe database");
  if (fs.existsSync(socket)) {
    if (!fs.lstatSync(socket).isSocket()) throw Error("Invalid socket");
    await new Promise((resolve, reject) => {
      const probe = require("node:net").connect(socket);
      probe.once("connect", () => {
        probe.end();
        reject(Error("Already running"));
      });
      probe.once("error", (err) => {
        if (err.code !== "ECONNREFUSED") return reject(err);
        fs.unlinkSync(socket);
        resolve();
      });
    });
  }
  server.listen(socket);
  poll();
}
async function poll() {
  try {
    await tick();
  } catch {
    console.error("Unable to reconcile");
  }
  setTimeout(poll, 10000);
}
start();
