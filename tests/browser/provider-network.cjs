/**
 * Loaded into the app under test with NODE_OPTIONS=--require (tests/browser/providers.ts). Every encrypted connection
 * the app opens goes to the local stand-in providers instead of the internet, whatever host it names, so a test runs
 * the app's own outbound code and can never reach a real provider. The app itself has no switch for this.
 */
const tls = require("node:tls");
const net = require("node:net");
const { syncBuiltinESMExports } = require("node:module");

const port = Number(process.env.OV_TEST_PROVIDER_PORT);
if (port) {
  tls.connect = (...args) => {
    const socket = net.connect({ port, host: "127.0.0.1" });
    socket.alpnProtocol = "http/1.1";
    socket.encrypted = true;
    socket.authorized = true;
    const done = args.find((a) => typeof a === "function");
    socket.once("connect", () => socket.emit("secureConnect"));
    if (done) socket.once("secureConnect", done);
    return socket;
  };
  syncBuiltinESMExports();
}
