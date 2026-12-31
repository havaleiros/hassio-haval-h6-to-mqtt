const storage = require("./storage");
const validationSchema = require('./schema')
const { LogType, printLog } = require('./utils');
const carConnector = require("./carConnector");
const acSettings = require("./acSettings");
const { GwmMqttManager } = require("./gwmMqttClient");
const { TelemetryController } = require("./telemetryPipeline");
const { sensorTopics, attributeTopics } = require("./map");
const { mqttModule, EntityType, ActionableAndLink } = require('./mqtt');
const { checkConnection, register, remove, sendDeviceTrackerUpdate, sendMessage, sendMqtt } = mqttModule;
const slugify = require("slugify");

const CHARGE_STATE_CODE = "2041142";
const CHARGE_CONTROL_CODE = "2042082";
// A GWM pode enviar o controle de carga ligado com o carro só aguardando; vale o Estado da Carga.
const withRealChargeControl = (items) => {
  const chargeState = items.find(({ code }) => String(code) === CHARGE_STATE_CODE);
  const others = items.filter(({ code }) => String(code) !== CHARGE_CONTROL_CODE);
  if (!chargeState) return others;
  const charging = String(chargeState.value) === sensorTopics[CHARGE_STATE_CODE].state_charging;
  return [...others, { code: CHARGE_CONTROL_CODE, value: charging ? "1" : "0" }];
};

require("dotenv").config();
const { REFRESH_TIME, DEVICE_TRACKER_ENABLED, VIN, GWM_MQTT_ENABLED } = process.env;
const isGwmMqttEnabled = String(GWM_MQTT_ENABLED || "false").trim().toLowerCase() === "true";

if (REFRESH_TIME < 5) {
  printLog(LogType.ERROR, "The param `refresh_time` cannot be lower than 5.");
  return;
}

const attachVehicleTimestamps = (attributes, data) => {
  if (data) {
    if (data.acquisitionTime) {
      const acqMs = Number(data.acquisitionTime);
      if (Number.isFinite(acqMs) && acqMs > 0) {
        attributes['gps_acquisition_time'] = new Date(acqMs).toISOString();
        attributes['gps_acquisition_epoch_ms'] = acqMs;
      }
    }
    if (data.updateTime) {
      const updMs = Number(data.updateTime);
      if (Number.isFinite(updMs) && updMs > 0) {
        attributes['cloud_update_time'] = new Date(updMs).toISOString();
        attributes['cloud_update_epoch_ms'] = updMs;
      }
    }
  }
  return attributes;
};

const getCarList = async () => {
  try {
    const res = await carConnector.carData.getCarList();
    if (res && res.data && Array.isArray(res.data.data)) {
      return res.data.data;
    }
    return [];
  } catch (e) {
    printLog(LogType.ERROR, "***Error retrieving car data: ", e.message);
    return [];
  }
}

const GetCarLastStatus = async (vin) => {
  try {
    return await carConnector.carData.getCarInfo(vin.toUpperCase());
  } catch (e) {
    printLog(LogType.ERROR, "***Error retrieving car info: ", e.message);
  }
};

storage.setItem('Startup', "true");
printLog(LogType.STARTUP, "***STARTUP PROCESS INITIATED***");
printLog(LogType.STARTUP, "Flight check:");
const fs = require("fs");
if (!fs.existsSync("./certs/gwm_general.cer")) printLog(LogType.ERROR, "¡¡¡GWM general certicate not found!!!");
if (!fs.existsSync("./certs/gwm_general.key")) printLog(LogType.ERROR, "¡¡¡GWM general certificate key not found!!!");
if (!fs.existsSync("./certs/gwm_root.cer")) printLog(LogType.ERROR, "¡¡¡GWM root certificate not found!!!");

let mqttValidated = false;
const runStartup = async () => {
  if (!mqttValidated) {
    await validationSchema.validate(process.env);
    printLog(LogType.STARTUP, "  MQTT parameters validated");
    await checkConnection();
    mqttValidated = true;
  }
  printLog(LogType.STARTUP, "  Retrieving car list");
  const carList = await getCarList();
  if (!carList || carList.length === 0) {
    printLog(LogType.ERROR, "  Car list unavailable (awaiting authentication/OTP or API error). Will retry on next cycle.");
    return false;
  }
  printLog(LogType.STARTUP, "  Validating security PIN status");
  await carConnector.checkPinStatus();
  const data = carList;
  if (carList.length > 0) {

      printLog(LogType.STARTUP, "  Registering car list");
      const vinArray = carList.map(car => car.vin);
      storage.setItem('vinList', vinArray);

      if (data.length > 0) {
        const _code = "gwmbrasil_veiculos_registrados";
        const _name = "Veículos registrados no My GWM";
        const topic = `homeassistant/select/${_code.toLowerCase()}/state`;
        register(entityType = EntityType.SELECT,
          vin = VIN,
          code = _code,
          entity_name = _name,
          unit = null,
          device_class = null,
          icon = "mdi:car-2-plus",
          actionable = null,
          initial_value = vinArray,
          state_class = null);

        sendMqtt(topic, String(VIN).toUpperCase(), { retain: true }); //Set the default VIN
      }

      printLog(LogType.STARTUP, "  Retrieving car data");
      let anyCarReady = false;
      for (const key of Object.keys(carList)) {
        printLog(LogType.STARTUP, `  Registering car: ${carList[key].vin}`);

        var _vin = carList[key].vin;

        printLog(LogType.STARTUP, "    Removing deprecated entities");
        Object.keys(sensorTopics).forEach((code) => {
          var { entity_type, actionable } = sensorTopics[code];

          remove(entity_type, "haval", _vin, code);
          remove(entity_type, "haval", _vin, null);
          remove(entity_type, "haval", _vin, "None");
          remove(EntityType.DEVICE_TRACKER, "haval", _vin, null);
          remove(EntityType.IMAGE, "haval", _vin, "image");
          remove(EntityType.SENSOR, "haval", _vin, "hyEngSts");
          if (actionable && actionable.action) {
            remove(actionable.entity_type, "haval", _vin, `${code}_${actionable.action}`);
            remove(actionable.entity_type, "haval", _vin, `${code.toLowerCase()}_${actionable.action.toLowerCase()}`);
            remove(EntityType.SWITCH, "haval", _vin, `${code.toLowerCase()}_${actionable.action.toLowerCase()}`);
          }
        });

        const staticEntities = {
          image: { entity_type: EntityType.SENSOR, },
          model: { entity_type: EntityType.SENSOR, },
          color: { entity_type: EntityType.SENSOR, },
          tankCapacity: { entity_type: EntityType.SENSOR, },
        }
        Object.keys(staticEntities).forEach((code) => {
          var { entity_type } = staticEntities[code];

          remove(entity_type, "haval", _vin, code);
          remove(EntityType.IMAGE, "haval", _vin, code);
        });

        if (carList[key].staticImageUrl) {
          printLog(LogType.STARTUP, "    Registering static entities");

          const powerType = String(carList[key].powerType || "").trim();
          const seriesName = String(carList[key].appShowSeriesName || "").trim();
          const modelValue = powerType === ""
            ? seriesName
            : seriesName.toLowerCase().includes(powerType.toLowerCase())
              ? seriesName
              : `${seriesName} ${powerType}`;

          const staticEntities = {
            image: {
              description: "Imagem do veículo",
              entity_type: EntityType.SENSOR,
              value: `${carList[key].staticImageUrl || ""}`,
              icon: "mdi:image",
            },
            model: {
              description: "Modelo do veículo",
              entity_type: EntityType.SENSOR,
              value: modelValue,
              icon: "mdi:car-estate",
            },
            color: {
              description: "Cor do veículo",
              entity_type: EntityType.SENSOR,
              value: `${carList[key].color || ""}`,
              icon: "mdi:palette",
            },
            tankCapacity: {
              description: "Capacidade do tanque",
              entity_type: EntityType.SENSOR,
              value: `${String(carList[key].tankCapacity || "")}`,
              icon: "mdi:gas-station",
            },
            engineType: {
              description: "Tipo de motor",
              entity_type: EntityType.SENSOR,
              value: `${carList[key].engineType || ""}`,
              icon: "mdi:engine",
            },
          }

          Object.keys(staticEntities).forEach((code) => {
            var { description, entity_type, value, icon } = staticEntities[code];

            register(entityType = entity_type,
              vin = _vin,
              code = code,
              entity_name = description,
              unit = null,
              device_class = null,
              icon = icon,
              actionable = null,
              initial_value = null,
              state_class = null);

            sendMessage(_vin, code, value);
          });

          storage.setItem('imsi-' + _vin, carList[key].imsi);
          storage.setItem('model-' + _vin, `${modelValue} - ${carList[key].color}`);
        }

        printLog(LogType.STARTUP, "    Retrieving car status");
        // The first read after login often times out; try once more right away.
        const data = (await GetCarLastStatus(_vin)) || (await GetCarLastStatus(_vin));

        if (data && data.items) {
          telemetry.seedStatus(_vin, data);
          printLog(LogType.STARTUP, "    Registering entities");
          //---------------------
          Object.keys(sensorTopics).forEach((code) => {
            var { description, unit, device_class, entity_type, icon, actionable, state_class } = sensorTopics[code];

            register(entityType = EntityType[entity_type.toUpperCase()],
              vin = _vin,
              code = code,
              entity_name = description,
              unit = unit,
              device_class = device_class,
              icon = icon,
              actionable = actionable,
              initial_value = null,
              state_class = state_class);
          });

          withRealChargeControl(data.items).forEach(({ code, value }) => {
            if (sensorTopics.hasOwnProperty(code)) {
              var entity_value = value;
              if (sensorTopics[code].formula && !isNaN(entity_value)) entity_value = eval(sensorTopics[code].formula.replace("value", value));
              sendMessage(_vin, code, entity_value);
            }
          });
          //---------------------
          const engineStatus = {
            code: "hyEngSts",
            description: "Estado do Motor",
            entity_type: EntityType.SENSOR,
            value: `${data.hyEngSts ? data.hyEngSts : '0'}`,
            icon: "mdi:engine",
            actionable: [
              {
                action: "engineOn",
                description: "Ligar o motor",
                entity_type: "button",
                icon: "mdi:engine",
                link_type: "press"
              },
              {
                action: "engineOff",
                description: "Desligar o motor",
                entity_type: "button",
                icon: "mdi:engine-outline",
                link_type: "press"
              }
            ]
          };

          register(entityType = EntityType[engineStatus.entity_type.toUpperCase()],
            vin = _vin,
            code = engineStatus.code,
            entity_name = engineStatus.description,
            unit = null,
            device_class = null,
            icon = engineStatus.icon,
            actionable = engineStatus.actionable,
            initial_value = null,
            state_class = null);

          if (data.hasOwnProperty(engineStatus.code)) {
            sendMessage(_vin, engineStatus.code, engineStatus.value);
          }
          //---------------------
          const isDeviceTrackerEnabled = Boolean(DEVICE_TRACKER_ENABLED === 'true');
          if (isDeviceTrackerEnabled) {
            printLog(LogType.STARTUP, "    Registering device tracker");

            register(EntityType.DEVICE_TRACKER,
              vin = _vin,
              code = "DeviceTracker",
              entity_name = storage.getItem('model-' + _vin));

            let attributes = {};
            attributes['imsi'] = storage.getItem('imsi-' + _vin);
            attributes['icon'] = "mdi:car-electric-outline";
            attachVehicleTimestamps(attributes, data);

            sendDeviceTrackerUpdate(_vin, String(data.latitude), String(data.longitude), attributes);
            //---------------------
            printLog(LogType.STARTUP, "    Registering address entity");
            register(entityType = EntityType.SENSOR,
              vin = _vin,
              code = 'endereco_atual',
              entity_name = 'Endereço Atual',
              unit = null,
              device_class = null,
              icon = 'mdi:map-marker',
              actionable = null,
              initial_value = null,
              state_class = null);

            printLog(LogType.STARTUP, "    Registering GPS acquisition timestamp entity");
            register(entityType = EntityType.SENSOR,
              vin = _vin,
              code = 'horario_aquisicao_gps',
              entity_name = 'Horário de Aquisição GPS',
              unit = null,
              device_class = 'timestamp',
              icon = 'mdi:clock-check-outline',
              actionable = null,
              initial_value = null,
              state_class = null);

            if (data.hasOwnProperty("latitude")) {
              let endereco = await carConnector.carTextUtil.getformattedAddress(String(data.latitude), String(data.longitude));
              if (endereco) {
                sendMessage(_vin, "endereco_atual", endereco);
                telemetry.recordGeocode(_vin, data.latitude, data.longitude);
              }
            }

            if (data && data.acquisitionTime) {
              const acqMs = Number(data.acquisitionTime);
              if (Number.isFinite(acqMs) && acqMs > 0) {
                sendMessage(_vin, "horario_aquisicao_gps", new Date(acqMs).toISOString());
              }
            }
          }
          else {
            remove(EntityType.DEVICE_TRACKER, "gwmbrasil", _vin, "DeviceTracker");
            remove(EntityType.SENSOR, "gwmbrasil", _vin, "endereco_atual");
            remove(EntityType.SENSOR, "gwmbrasil", _vin, "horario_aquisicao_gps");
          }
          //---------------------
          printLog(LogType.STARTUP, "    Registering telemetry mode diagnostic entity");
          register(EntityType.SENSOR,
            _vin,
            'modo_de_telemetria',
            'Modo de Telemetria',
            null,
            "None",
            'mdi:transit-connection-variant',
            null,
            null,
            null,
            'diagnostic');
          sendMessage(_vin, "modo_de_telemetria", "http");
          //---------------------
          printLog(LogType.STARTUP, "    Registering status message entity");
          register(entityType = EntityType.SENSOR,
            vin = _vin,
            code = 'status_message',
            entity_name = 'Status Message',
            unit = null,
            device_class = null,
            icon = 'mdi:message-text',
            actionable = null,
            initial_value = null,
            state_class = null);

          const carStatus = await carConnector.carData.getStatus(vin, data);
          let message = carConnector.carTextUtil.getVehicleStatusHardAnalysis(JSON.stringify(carStatus));
          if (message) {
            const formattedMessage = message.replace(/(\r\n|\n|\r)/g, " | ");
            sendMessage(vin, "status_message", formattedMessage);
          }

          acSettings.start(_vin);
          anyCarReady = true;
        }
        else {
          printLog(LogType.ERROR, "   ¡¡¡No data found. Check your configuration!!!");
        }
      }

      if (!anyCarReady) {
        printLog(LogType.ERROR, "  No car status available. Will retry on next cycle.");
        return false;
      }

      // Once, after all cars: execute() subscribes to the topics of every registered car.
      printLog(LogType.STARTUP, "  Activating actionables and linked entities");
      ActionableAndLink.execute();
    }
  return true;
};

const applyVehicleStatus = async (vin, data, source = "http") => {
  if (!data || !data.items) {
    printLog(LogType.ERROR, "***Failed to update status");
    return;
  }

  let attributes = {};
  printLog(LogType.INFO, source === "mqtt" ? "Updating status (GWM MQTT)" : "Updating status");

  withRealChargeControl(data.items).forEach(({ code, value }) => {
    var entity_value = value;
    if (sensorTopics.hasOwnProperty(code)) {
      if (sensorTopics[code].formula && !isNaN(entity_value)) entity_value = eval(sensorTopics[code].formula.replace("value", value));
      sendMessage(vin, code, entity_value);
    }

    if (attributeTopics.hasOwnProperty(code)) {
      attributes[slugify(attributeTopics[code].description.toLowerCase(), "_")] = String(value);
    }
  });

  const isDeviceTrackerEnabled = Boolean(DEVICE_TRACKER_ENABLED === 'true');
  const hasCoords = data.latitude !== undefined && data.latitude !== null && data.longitude !== undefined && data.longitude !== null;
  if (isDeviceTrackerEnabled) {
    if (hasCoords) {
      attributes['imsi'] = storage.getItem('imsi-' + vin);
      attributes['icon'] = "mdi:car-electric-outline";
      attachVehicleTimestamps(attributes, data);

      sendDeviceTrackerUpdate(vin, String(data.latitude), String(data.longitude), attributes);

      if (telemetry.shouldGeocode(vin, data.latitude, data.longitude)) {
        let endereco = await carConnector.carTextUtil.getformattedAddress(String(data.latitude), String(data.longitude));
        if (endereco) {
          sendMessage(vin, "endereco_atual", endereco);
          telemetry.recordGeocode(vin, data.latitude, data.longitude);
        }
      }
    }

    if (data && data.acquisitionTime) {
      const acqMs = Number(data.acquisitionTime);
      if (Number.isFinite(acqMs) && acqMs > 0) {
        sendMessage(vin, "horario_aquisicao_gps", new Date(acqMs).toISOString());
      }
    }
  }

  if (data.hasOwnProperty("hyEngSts")) {
    sendMessage(vin, "hyEngSts", data.hyEngSts);
  }

  const carStatus = await carConnector.carData.getStatus(vin, data);
  let message = carConnector.carTextUtil.getVehicleStatusHardAnalysis(JSON.stringify(carStatus));
  if (message) {
    const formattedMessage = message.replace(/(\r\n|\n|\r)/g, " | ");
    sendMessage(vin, "status_message", formattedMessage);
  }
};

const FAST_REFRESH_INTERVAL_SEC = 5;
const FAST_REFRESH_DURATION_MINUTES = 1;
const MIN_REFRESH_TIME_SEC = 5;
const MAX_TOKEN_TIMER_MS = 12 * 60 * 60 * 1000;
const TOKEN_REFRESH_MARGIN_MS = 5 * 60 * 1000;
const TOKEN_REFRESH_RETRY_ON_ERROR_MS = 5 * 60 * 1000;

let fastRefreshUntil = 0;
let refreshTimer = null;
let tokenRefreshTimer = null;

const telemetry = new TelemetryController({
  applyStatus: applyVehicleStatus,
  onPostCommandPublish: () => {
    if (fastRefreshUntil > Date.now()) {
      fastRefreshUntil = 0;
      scheduleNextUpdate();
    }
  },
  onError: (err) => {
    printLog(LogType.ERROR, `Erro ao aplicar telemetria MQTT: ${err && err.message ? err.message : err}`);
  },
});

const gwmMqttManager = new GwmMqttManager({
  getSession: carConnector.getSessionSnapshot,
  getTlsCredentials: carConnector.getVehicleTlsCredentials,
  onMessage: (vin, data) => {
    const result = telemetry.handleMqttPublish(vin, data);
    if (result.accepted) {
      scheduleNextUpdate();
    }
  },
  onModeChange: (vin, mode) => {
    sendMessage(vin, "modo_de_telemetria", mode);
    scheduleNextUpdate();
  },
});

const scheduleTokenRefresh = (overrideDelayMs = null) => {
  if (!isGwmMqttEnabled) return;
  if (tokenRefreshTimer) {
    clearTimeout(tokenRefreshTimer);
    tokenRefreshTimer = null;
  }
  const expMs = carConnector.getAccessTokenExpiryMs();
  if (!expMs) return;

  const targetDelay = expMs - TOKEN_REFRESH_MARGIN_MS - Date.now();
  const delayMs = overrideDelayMs !== null
    ? overrideDelayMs
    : Math.min(MAX_TOKEN_TIMER_MS, Math.max(30 * 1000, targetDelay));

  tokenRefreshTimer = setTimeout(async () => {
    tokenRefreshTimer = null;
    try {
      const refreshed = await carConnector.ensureFreshSession();
      if (refreshed) {
        printLog(LogType.INFO, "Sessao GWM renovada preventivamente antes da expiracao do accessToken.");
      }
      scheduleTokenRefresh();
    } catch (e) {
      printLog(LogType.WARNING, `Renovacao preventiva de accessToken adiada: ${e.message || e}`);
      scheduleTokenRefresh(TOKEN_REFRESH_RETRY_ON_ERROR_MS);
    }
  }, delayMs);
};

const startRealtimeServices = () => {
  scheduleTokenRefresh();
  if (!isGwmMqttEnabled) return;
  const vinList = storage.getItem('vinList') ? storage.getItem('vinList').split(',').filter(Boolean) : [];
  if (vinList.length > 0) {
    gwmMqttManager.start(vinList);
  }
};

carConnector.onSessionUpdated(() => {
  scheduleTokenRefresh();
  if (isGwmMqttEnabled) {
    gwmMqttManager.reconnectWithNewToken();
  }
});

carConnector.onSessionCleared(() => {
  if (isGwmMqttEnabled) {
    gwmMqttManager.disconnectAll("sessao limpa");
  }
});

let startupCompleted = false;
let startupPromise = runStartup()
  .then((ok) => {
    if (ok) {
      startupCompleted = true;
      printLog(LogType.STARTUP, "***STARTUP PROCESS FINISHED***");
      storage.setItem('Startup', "false");
      startRealtimeServices();
    }
  })
  .catch((e) => {
    printLog(LogType.ERROR, '***Error on startup process: ', e.message);
    process.exit(0);
  });

const updateState = async () => {
  if (startupPromise) {
    await startupPromise;
    startupPromise = null;
  }
  if (!startupCompleted) {
    try {
      const ok = await runStartup();
      if (ok) {
        startupCompleted = true;
        printLog(LogType.STARTUP, "***STARTUP PROCESS FINISHED***");
        storage.setItem('Startup', "false");
        startRealtimeServices();
      }
    } catch (e) {
      printLog(LogType.ERROR, '***Error on startup retry: ', e.message || e);
    }
    return;
  }

  const vinList = storage.getItem('vinList') ? storage.getItem('vinList').split(',').filter(Boolean) : [];
  const isFastRefresh = Date.now() < fastRefreshUntil;

  for (const vin of vinList) {
    const mqttActive = isGwmMqttEnabled && gwmMqttManager.isConnected(vin);
    if (telemetry.shouldSkipHttpPoll(vin, mqttActive, isFastRefresh)) {
      continue;
    }

    try {
      const data = await GetCarLastStatus(vin);
      if (data && data.items) {
        await telemetry.handleHttpStatus(vin, data);
      } else {
        printLog(LogType.ERROR, "***Failed to update status");
      }
    } catch (e) {
      printLog(LogType.ERROR, `***Error updating information: ${e.message}`);
      process.exit(0);
    }
  }
};

const getRefreshIntervalMs = () => {
  const isFastRefresh = Date.now() < fastRefreshUntil;
  if (isFastRefresh) {
    return FAST_REFRESH_INTERVAL_SEC * 1000;
  }
  const defaultIntervalMs = Math.max(MIN_REFRESH_TIME_SEC, Number(REFRESH_TIME) || MIN_REFRESH_TIME_SEC) * 1000;
  if (!isGwmMqttEnabled || !startupCompleted) {
    return defaultIntervalMs;
  }

  const vinList = storage.getItem('vinList') ? storage.getItem('vinList').split(',').filter(Boolean) : [];
  if (vinList.length === 0) {
    return defaultIntervalMs;
  }

  const allConnected = vinList.every((vin) => gwmMqttManager.isConnected(vin));
  if (!allConnected) {
    return defaultIntervalMs;
  }

  const minSilenceMs = Math.min(...vinList.map((vin) => telemetry.getRemainingSilenceMs(vin)));
  return minSilenceMs > 0 ? Math.max(1000, minSilenceMs) : defaultIntervalMs;
};

const scheduleNextUpdate = () => {
  if (refreshTimer) clearTimeout(refreshTimer);

  const delay = getRefreshIntervalMs();
  refreshTimer = setTimeout(async () => {
    await updateState();
    scheduleNextUpdate();
  }, delay);
};

const triggerFastRefresh = () => {
  printLog(LogType.INFO, `Action executed: Temporarily setting refresh interval to ${FAST_REFRESH_INTERVAL_SEC} seconds for 1 minute.`);
  telemetry.markRemoteCommand();
  fastRefreshUntil = Date.now() + FAST_REFRESH_DURATION_MINUTES * 60 * 1000;
  scheduleNextUpdate();
};

ActionableAndLink.onActionExecuted(() => {
  triggerFastRefresh();
});

scheduleNextUpdate();