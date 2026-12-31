const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.STORAGE_PATH = fs.mkdtempSync(path.join(os.tmpdir(), "gwm-test-"));
process.env.LOG_LEVEL = "DEBUG";
const { LogType, printLog, maskSensitive, encodeForLog } = require("./utils");

const VIN = "LGWTESTE000000001";
const EMAIL = "fulano.teste@example.com";
const leaks = (text) => text.toLowerCase().includes(VIN.toLowerCase()) || text.includes(EMAIL);

test("o registro nunca mostra e-mail nem chassi completos", (t) => {
  const lines = [];
  for (const m of ["info", "error", "warn", "debug"]) t.mock.method(console, m, (...a) => lines.push(a.join(" ")));
  printLog(LogType.INFO, `carro ${VIN}, conta ${EMAIL}, topico gwmbrasil_${VIN.toLowerCase()}/state`);
  printLog(LogType.ERROR, "falha", new Error(`GET /status?vin=${VIN}`));
  printLog(LogType.WARNING, "dados", { vin: VIN, account: EMAIL });
  printLog(LogType.DEBUG, "texto", VIN);
  assert.strictEqual(lines.length, 4);
  assert.ok(!lines.some(leaks), lines.join("\n"));
  assert.match(lines[0], /carro LGWT\.\.\.01, conta fu\*\*\*@example\.com, topico gwmbrasil_lgwt\.\.\.01\/state/);
  assert.ok(!leaks(Buffer.from(encodeForLog({ vin: VIN, account: EMAIL }), "base64").toString()));
});

test("mascarar nao altera o restante da mensagem", () => {
  for (const s of ["2026-12-30 22:28:18", "code=308002 (PIN)", "mqtt://homeassistant.local:1883", "0a1b2c3d4e5f60718293a4b5c6d7e8f91234", "23 °C, 10 min"]) assert.strictEqual(maskSensitive(s), s);
});
