const test = require("node:test");
const assert = require("node:assert");
const { TelemetryController } = require("./telemetryPipeline");

const VIN = "LGWTESTE000000001";
const status = (acquisitionTime) => ({ acquisitionTime, items: [] });

test("reconciliacao vencida nao espera outro intervalo de 4 h", () => {
  let now = 1000;
  const t = new TelemetryController({ now: () => now, reconcileJitterRatio: 0, applyStatus() {} });
  t.seedStatus(VIN, status(1));
  assert.strictEqual(t.getRemainingSilenceMs(VIN), 4 * 60 * 60 * 1000);
  now += 4 * 60 * 60 * 1000;
  assert.strictEqual(t.getRemainingSilenceMs(VIN), 0);
});

test("mensagem em espera nao sobrescreve HTTP mais novo", async () => {
  const applied = [];
  const t = new TelemetryController({ publishThrottleMs: 50, applyStatus: (_, d) => applied.push(d.acquisitionTime) });
  t.handleMqttPublish(VIN, status(1));
  t.handleMqttPublish(VIN, status(2));
  t.handleHttpStatus(VIN, status(3));
  await new Promise((r) => setTimeout(r, 100));
  assert.deepStrictEqual(applied, [1, 3]);
});
