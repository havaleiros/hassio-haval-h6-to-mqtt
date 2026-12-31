// A/C temperature, A/C and purifier duration (number) and purifier mode (switch) as Home Assistant entities (MQTT discovery).
// With purifier mode on, the A/C button starts the purifier, whose command takes no temperature.
// Values live in retained MQTT state topics, so they survive add-on/HA restarts; the add-on options
// (AC_TEMPERATURE / AC_DURATION_MINUTES) are only the initial values when nothing is retained yet.
// State is tracked per VIN so multi-vehicle accounts have independent slider values.
const mqtt = require("mqtt");
const { LogType, printLog } = require("./utils");

const SETTINGS = {
  ac_temperature: { name: "Temperatura do A/C", min: 17, max: 31, unit: "°C", icon: "mdi:thermometer", env: "AC_TEMPERATURE", def: 18 },
  ac_duration_minutes: { name: "Duração do A/C e do purificador", min: 5, max: 30, unit: "min", icon: "mdi:timer-outline", env: "AC_DURATION_MINUTES", def: 15 },
};
const PURIFIER_MODE = "purifier_mode";

// Integer within the setting's range, else null.
const parse = (value, s) => {
  if (value === undefined || value === null || String(value).trim() === "") return null;
  const n = Math.round(Number(value));
  return Number.isFinite(n) && n >= s.min && n <= s.max ? n : null;
};

const defaults = { [PURIFIER_MODE]: "OFF" };
for (const [key, s] of Object.entries(SETTINGS)) defaults[key] = parse(process.env[s.env], s) ?? s.def;

const valuesByVin = new Map();
const startedVins = new Set();

const normalizeVin = (vin) => (vin ? String(vin).trim().toLowerCase() : "");

const getBucket = (vin) => {
  const key = normalizeVin(vin);
  if (!key) {
    const first = valuesByVin.values().next();
    return first.done ? defaults : first.value;
  }
  if (!valuesByVin.has(key)) {
    valuesByVin.set(key, { ...defaults });
  }
  return valuesByVin.get(key);
};

const get = (vin) => {
  const b = getBucket(vin);
  return {
    temperature: String(b.ac_temperature),
    duration: String(b.ac_duration_minutes),
    purifier: b[PURIFIER_MODE] === "ON",
  };
};

function start(vin) {
  const v = normalizeVin(vin);
  if (!v || startedVins.has(v)) return;
  startedVins.add(v);

  const values = getBucket(v);
  const vinUpper = v.toUpperCase();
  const { MQTT_HOST, MQTT_PASS, MQTT_USER } = process.env;
  const stateTopic = (key) => `gwmbrasil_${v}/${key}/state`;
  const setTopic = (key) => `gwmbrasil_${v}/${key}/set`;
  const temperatureAvailability = `gwmbrasil_${v}/ac_temperature/availability`;
  const allKeys = [...Object.keys(SETTINGS), PURIFIER_MODE];
  const restored = new Set();
  let initialised = false;

  const client = mqtt.connect(MQTT_HOST, { username: MQTT_USER, password: MQTT_PASS });

  const publishAvailability = () => client.publish(temperatureAvailability, values[PURIFIER_MODE] === "ON" ? "offline" : "online", { retain: true });

  client.on("connect", () => {
    const device = { identifiers: [vinUpper], name: vinUpper, model: "BR", manufacturer: "GWM" };
    const topics = [];
    for (const [key, s] of Object.entries(SETTINGS)) {
      const config = {
        unique_id: `gwmbrasil_${v}_${key}`,
        default_entity_id: `number.gwmbrasil_${v}_${key}`,
        name: s.name,
        icon: s.icon,
        unit_of_measurement: s.unit,
        min: s.min,
        max: s.max,
        step: 1,
        mode: "slider",
        state_topic: stateTopic(key),
        command_topic: setTopic(key),
        device,
      };
      if (key === "ac_temperature") config.availability_topic = temperatureAvailability;
      client.publish(`homeassistant/number/gwmbrasil_${v}_${key}/config`, JSON.stringify(config), { retain: true });
      topics.push(stateTopic(key), setTopic(key));
    }
    client.publish(`homeassistant/switch/gwmbrasil_${v}_${PURIFIER_MODE}/config`, JSON.stringify({
      unique_id: `gwmbrasil_${v}_${PURIFIER_MODE}`,
      default_entity_id: `switch.gwmbrasil_${v}_${PURIFIER_MODE}`,
      name: "Usar purificador de ar",
      icon: "mdi:air-purifier",
      state_topic: stateTopic(PURIFIER_MODE),
      command_topic: setTopic(PURIFIER_MODE),
      device,
    }), { retain: true });
    topics.push(stateTopic(PURIFIER_MODE), setTopic(PURIFIER_MODE));

    client.subscribe(topics, (err) => {
      if (err) return printLog(LogType.ERROR, `***Error subscribing to A/C settings topics [${vinUpper}]: ${err.message}`);
      if (initialised) return;
      initialised = true;
      // Retained values arrive right after the subscription is acknowledged; give them a few seconds,
      // then publish the option value for any setting that has none yet.
      setTimeout(() => {
        for (const key of allKeys) {
          if (!restored.has(key)) client.publish(stateTopic(key), String(values[key]), { retain: true });
        }
        publishAvailability();
        printLog(LogType.STARTUP, `    A/C settings in use [${vinUpper}]: ${values.ac_temperature} °C, ${values.ac_duration_minutes} min, purifier mode ${values[PURIFIER_MODE]} (restored from MQTT: ${[...restored].join(", ") || "none"})`);
      }, 5000);
    });
  });

  client.on("message", (topic, message) => {
    for (const key of allKeys) {
      const s = SETTINGS[key];
      const isState = topic === stateTopic(key);
      if (!isState && topic !== setTopic(key)) continue;
      const text = message.toString();
      const n = s ? parse(text, s) : ["ON", "OFF"].includes(text) ? text : null;
      if (n === null) {
        printLog(LogType.ERROR, `***Ignoring invalid ${key} value [${vinUpper}] "${text}" (allowed ${s ? `${s.min}-${s.max}` : "ON/OFF"})`);
        return;
      }
      values[key] = n;
      if (key === PURIFIER_MODE) publishAvailability();
      if (isState) restored.add(key);
      else {
        client.publish(stateTopic(key), String(n), { retain: true });
        printLog(LogType.INFO, `A/C setting [${vinUpper}] ${key} set to ${n}`);
      }
      return;
    }
  });

  client.on("error", (e) => printLog(LogType.ERROR, `***Error on MQTT [acSettings:${vinUpper}] connection: ${e.message}`));
}

module.exports = { start, get, parse, SETTINGS };
