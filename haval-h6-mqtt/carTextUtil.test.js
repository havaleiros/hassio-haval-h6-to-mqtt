const test = require("node:test");
const assert = require("node:assert");
const { getVehicleStatusHardAnalysis } = require("./carTextUtil");

// Restante (km) informado no aviso de revisao, ou null quando nao ha aviso.
const serviceWarning = (km) => {
  const status = { vidro_dianteiro_esquerdo: { value: "0", state_closed: "0" }, quilometragem_total: { value: km } };
  const match = /SERVICE_WITH_TOLERANCE@(.+)/.exec(getVehicleStatusHardAnalysis(JSON.stringify(status)));
  return match ? match[1] : null;
};

test("veiculo novo nao recebe aviso de revisao (#30)", () => {
  for (const km of ["0", "1", "205", "999", "1000", "10999"]) assert.strictEqual(serviceWarning(km), null, `${km} km`);
});

test("aviso de revisao de 1.000 km antes ate 1.000 km depois de cada 12.000 km", () => {
  const expected = { 11000: "2000", 11999: "1001", 12000: "1000", 12300: "700", 12999: "1", 13000: null, 22999: null, 23000: "2000", 24000: "1000", 24999: "1", 25000: null, 44488: null, 47000: "2000", 48000: "1000" };
  for (const [km, remaining] of Object.entries(expected)) assert.strictEqual(serviceWarning(km), remaining, `${km} km`);
});
