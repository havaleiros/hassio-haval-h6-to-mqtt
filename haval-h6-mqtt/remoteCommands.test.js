const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { EventEmitter } = require("events");

const VIN = "LGWTESTE000000001";
const OTHER_VIN = "LGWTESTE000000002";
process.env.STORAGE_PATH = fs.mkdtempSync(path.join(os.tmpdir(), "gwm-test-"));
Object.assign(process.env, { PIN: "123456", USERNAME: "t@example.com", PASSWORD: "x", VIN });

// API GWM e broker simulados: nada sai para a rede.
const sent = [];
let acOn = "0";
let purifierOn = "0";
let lock = "0";
let reply = { code: "000000", description: "SUCCESS" };
const jwt = () => `h.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 86400 })).toString("base64url")}.s`;
const mock = (name, exports) => {
  const id = require.resolve(name);
  require.cache[id] = { id, filename: id, loaded: true, exports };
};
mock("axios", async ({ url, data }) => {
  const ok = (d) => ({ status: 200, data: { code: "000000", description: "SUCCESS", data: d } });
  if (/loginWithPassword|refreshToken/.test(url)) return ok({ accessToken: jwt(), refreshToken: "r", gwId: "1" });
  if (/getLastStatus/.test(url)) return ok({ items: [{ code: "2202001", value: acOn }, { code: "2202099", value: purifierOn }, { code: "2208001", value: lock }] });
  if (/sendCmd/.test(url)) {
    sent.push((typeof data === "string" ? JSON.parse(data) : data).instructions);
    return { status: 200, data: reply };
  }
  return ok([{ remoteType: "0x04", resultCode: "6" }]);
});
const clients = [];
mock("mqtt", {
  connect() {
    const c = new EventEmitter();
    c.published = [];
    c.publish = (topic, payload) => c.published.push([topic, payload]);
    c.subscribe = () => {};
    clients.push(c);
    return c;
  },
});

const acSettings = require("./acSettings");
const { carUtil, Actions } = require("./carConnector");
const setSlider = (client, vin, key, value) => client.emit("message", `gwmbrasil_${vin.toLowerCase()}/${key}/set`, Buffer.from(value));

test("sliders sao independentes por veiculo e recusam valores fora da faixa", () => {
  acSettings.start(VIN);
  acSettings.start(OTHER_VIN);
  setSlider(clients[0], VIN, "ac_temperature", "20");
  setSlider(clients[0], VIN, "ac_duration_minutes", "12");
  for (const invalid of ["16", "32", "abc", ""]) setSlider(clients[0], VIN, "ac_temperature", invalid);
  assert.deepStrictEqual(acSettings.get(VIN), { temperature: "20", duration: "12", purifier: false });
  assert.deepStrictEqual(acSettings.get(OTHER_VIN), { temperature: "18", duration: "15", purifier: false });
});

test("A/C envia os valores configurados", async () => {
  sent.length = 0;
  acOn = "0";
  assert.strictEqual((await carUtil.airConditioner(Actions.AirCon.TURN_ON, VIN)).result, true);
  acOn = "1";
  assert.strictEqual((await carUtil.airConditioner(Actions.AirCon.TURN_ON, VIN)).result, false);
  assert.strictEqual((await carUtil.airConditioner(Actions.AirCon.TURN_OFF, VIN)).result, true);
  assert.deepStrictEqual(sent, [
    { "0x04": { airConditioner: { operationTime: "12", switchOrder: "1", temperature: "20" } } },
    { "0x04": { airConditioner: { operationTime: "0", switchOrder: "2", temperature: "20" } } },
  ]);
});

test("com o switch ligado, o mesmo controle liga e desliga o purificador", async () => {
  const availability = () => clients[0].published.filter(([t]) => t.endsWith("ac_temperature/availability")).at(-1)[1];
  sent.length = 0;
  acOn = "0";
  setSlider(clients[0], VIN, "purifier_mode", "ON");
  setSlider(clients[0], VIN, "purifier_mode", "talvez");
  assert.strictEqual(availability(), "offline");
  assert.strictEqual(acSettings.get(OTHER_VIN).purifier, false);
  lock = "1";
  assert.strictEqual((await carUtil.airConditioner(Actions.AirCon.TURN_ON, VIN)).result, false);
  lock = "0";
  assert.strictEqual((await carUtil.airConditioner(Actions.AirCon.TURN_ON, VIN)).result, true);
  acOn = purifierOn = "1"; // o veículo informa os dois ligados
  assert.strictEqual((await carUtil.airConditioner(Actions.AirCon.TURN_ON, VIN)).result, false);
  setSlider(clients[0], VIN, "purifier_mode", "OFF"); // o desligar segue o que está em uso, não o switch
  assert.strictEqual(availability(), "online");
  assert.strictEqual((await carUtil.airConditioner(Actions.AirCon.TURN_OFF, VIN)).result, true);
  acOn = purifierOn = "0";
  assert.deepStrictEqual(sent, [
    { "0x0C": { operationTime: "12", switchOrder: "1" } },
    { "0x0C": { operationTime: "0", switchOrder: "2" } },
  ]);
});

test("recusa da GWM vira falha, com orientacao quando o problema e o PIN", async () => {
  for (const [code, text] of [["308013", /Cadastre um PIN/], ["308002", /PIN\) incorreta/], ["308011", /PIN\) incorreta/], ["999999", /./]]) {
    reply = { code, description: "x" };
    const r = await carUtil.airPurifier(true, VIN);
    assert.strictEqual(r.result, false, code);
    assert.strictEqual(r.error, true, code);
    assert.match(r.message, text);
  }
});
