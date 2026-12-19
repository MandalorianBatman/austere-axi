// Preloaded (NODE_OPTIONS=--import) into the server the shakedown runs, and into every Node process it
// starts: a lookup or a connection to the core's maker is refused and written down, so the run can
// show that there was none.
import dns from "node:dns";
import fs from "node:fs";
import net from "node:net";
import { syncBuiltinESMExports } from "node:module";

const log = process.env.AUSTERE_AXI_NET_LOG;
const refused = (host) => typeof host === "string" && /(^|\.)getinfinitary\.com\.?$/i.test(host);

function refuse(host) {
  if (log) fs.appendFileSync(log, `${host}\n`);
  return Object.assign(new Error(`refused: ${host}`), { code: "ENOTFOUND" });
}

const guard = (owner, name) => {
  const real = owner[name];
  owner[name] = function (host, ...rest) {
    if (!refused(host)) return real.call(this, host, ...rest);
    const error = refuse(host);
    const done = rest.at(-1);
    if (typeof done === "function") return process.nextTick(done, error);
    return Promise.reject(error);
  };
};

for (const name of ["lookup", "resolve", "resolve4", "resolve6"]) {
  guard(dns, name);
  guard(dns.promises, name);
}

const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  // net.connect hands its normalized arguments over as one array.
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  const host = typeof first === "object" ? first?.host : args[1];
  if (refused(host)) {
    const error = refuse(host);
    process.nextTick(() => this.destroy(error));
    return this;
  }
  return connect.apply(this, args);
};

syncBuiltinESMExports();
