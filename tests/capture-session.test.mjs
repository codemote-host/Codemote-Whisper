import assert from "node:assert/strict";
import { normalizeWebSocketEndpoint } from "../capture-session.mjs";

assert.equal(
  normalizeWebSocketEndpoint("http://106.52.79.183:8000/"),
  "ws://106.52.79.183:8000/asr"
);
assert.equal(
  normalizeWebSocketEndpoint("https://example.com/"),
  "wss://example.com/asr"
);
assert.equal(
  normalizeWebSocketEndpoint("106.52.79.183:8000"),
  "ws://106.52.79.183:8000/asr"
);
assert.equal(
  normalizeWebSocketEndpoint("ws://example.com:9000/custom"),
  "ws://example.com:9000/custom"
);
assert.equal(
  normalizeWebSocketEndpoint(""),
  "ws://127.0.0.1:8000/asr"
);
assert.throws(
  () => normalizeWebSocketEndpoint("ftp://example.com/file"),
  /仅支持/
);

console.log("capture-session tests passed");
