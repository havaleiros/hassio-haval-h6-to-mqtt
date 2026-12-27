const mqtt = require("mqtt");
const { LogType, printLog } = require("./utils");

const DEFAULT_BROKER_URL = "mqtts://br-emq-app-mtls.gwmcloud.com:8885";
const DEFAULT_SERVER_NAME = "br-emq-app-mtls.gwmcloud.com";
const GWM_MQTT_CVER = "1.4.4";
const DEFAULT_BACKOFF_MS = [5000, 10000, 20000, 40000, 80000, 128000];
const DEFAULT_AUTH_PAUSE_MS = 5 * 60 * 1000;
const AUTH_ERROR_CODES = new Set([4, 5]);

function maskValue(value) {
  if (!value) return "<empty>";
  const str = String(value);
  if (str.length <= 6) return "***";
  return `${str.slice(0, 4)}...${str.slice(-2)}`;
}

function buildMqttPassword(accessToken) {
  return JSON.stringify({
    rs: "2",
    brand: "6",
    terminal: "GW_APP_GWM",
    language: "pt_BR",
    country: "BR",
    cVer: GWM_MQTT_CVER,
    accessToken,
  });
}

function isAuthFailureError(err) {
  if (!err) return false;
  if (AUTH_ERROR_CODES.has(Number(err.code))) return true;
  const msg = String(err.message || "");
  return /Bad username or password|Not authorized|return code [45]\b/i.test(msg);
}

/**
 * Gerencia conexoes MQTT 3.1.1 mTLS (somente leitura) com o broker EMQX da GWM.
 * Mantem no maximo 1 conexao ativa por VIN.
 */
class GwmMqttManager {
  constructor(options = {}) {
    this.brokerUrl = options.brokerUrl || DEFAULT_BROKER_URL;
    this.serverName = options.serverName || DEFAULT_SERVER_NAME;
    this.qos = options.qos !== undefined ? options.qos : 2;
    this.keepalive = options.keepalive || 20;
    this.connectTimeout = options.connectTimeout || 30000;
    this.backoffScheduleMs = options.backoffScheduleMs || DEFAULT_BACKOFF_MS;
    this.authPauseMs = options.authPauseMs || DEFAULT_AUTH_PAUSE_MS;
    this.rejectUnauthorized = options.rejectUnauthorized !== undefined ? options.rejectUnauthorized : true;
    this.ca = options.ca || null;
    this.getSession = options.getSession;
    this.getTlsCredentials = options.getTlsCredentials;
    this.onMessage = options.onMessage || (() => {});
    this.onModeChange = options.onModeChange || (() => {});
    this.mqttConnect = options.mqttConnect || mqtt.connect;
    this.logger = options.logger || printLog;

    this.entries = new Map();
    this.stopped = false;
  }

  start(vinList = []) {
    this.stopped = false;
    const normalized = vinList
      .map((v) => String(v || "").trim().toUpperCase())
      .filter(Boolean);

    for (const vin of normalized) {
      if (!this.entries.has(vin)) {
        this.entries.set(vin, {
          vin,
          client: null,
          state: "disconnected",
          mode: "http",
          backoffIdx: 0,
          reconnectTimer: null,
          authPausedUntil: 0,
          lastTokenUsed: "",
        });
      }
      this._connectVin(vin);
    }
  }

  isConnected(vin) {
    const entry = this.entries.get(String(vin || "").trim().toUpperCase());
    return Boolean(entry && entry.state === "connected");
  }

  getMode(vin) {
    const entry = this.entries.get(String(vin || "").trim().toUpperCase());
    return entry ? entry.mode : "http";
  }

  reconnectWithNewToken() {
    if (this.stopped) return;
    for (const [vin, entry] of this.entries.entries()) {
      entry.authPausedUntil = 0;
      entry.backoffIdx = 0;
      this._clearTimer(entry);
      this._teardownClient(entry);
      this._setMode(entry, "http");
      this._connectVin(vin);
    }
  }

  disconnectAll(reason = "session cleared") {
    for (const entry of this.entries.values()) {
      this._clearTimer(entry);
      this._teardownClient(entry);
      entry.state = "disconnected";
      this._setMode(entry, "http");
    }
    this.logger(LogType.INFO, `GWM MQTT: conexoes encerradas (${reason}).`);
  }

  stop() {
    this.stopped = true;
    this.disconnectAll("shutdown");
  }

  _clearTimer(entry) {
    if (entry.reconnectTimer) {
      clearTimeout(entry.reconnectTimer);
      entry.reconnectTimer = null;
    }
  }

  _teardownClient(entry) {
    if (!entry.client) return;
    const oldClient = entry.client;
    entry.client = null;
    oldClient.removeAllListeners();
    oldClient.on("error", () => {});
    try {
      oldClient.end(true);
    } catch (_) {
      // ignore teardown errors
    }
  }

  _setMode(entry, nextMode) {
    if (entry.mode === nextMode) return;
    entry.mode = nextMode;
    try {
      this.onModeChange(entry.vin, nextMode);
    } catch (_) {
      // ignore listener errors
    }
  }

  _scheduleReconnect(entry, delayMs, reason) {
    if (this.stopped) return;
    this._clearTimer(entry);
    const delaySec = Math.max(1, Math.round(delayMs / 1000));
    this.logger(LogType.WARNING, `GWM MQTT [${maskValue(entry.vin)}]: ${reason}. Nova tentativa em ${delaySec}s (fallback HTTP ativo).`);
    entry.reconnectTimer = setTimeout(() => {
      entry.reconnectTimer = null;
      this._connectVin(entry.vin);
    }, delayMs);
  }

  _nextBackoffDelayMs(entry) {
    const idx = Math.min(entry.backoffIdx, this.backoffScheduleMs.length - 1);
    const base = this.backoffScheduleMs[idx];
    entry.backoffIdx = Math.min(entry.backoffIdx + 1, this.backoffScheduleMs.length - 1);
    const jitter = Math.round(base * (Math.random() * 0.2 - 0.1));
    return Math.max(1000, base + jitter);
  }

  _connectVin(vin) {
    if (this.stopped) return;
    const entry = this.entries.get(vin);
    if (!entry) return;

    this._clearTimer(entry);

    if (entry.authPausedUntil > Date.now()) {
      const remainingMs = entry.authPausedUntil - Date.now();
      this._scheduleReconnect(entry, remainingMs, "autenticacao MQTT em pausa");
      return;
    }

    const session = this.getSession ? this.getSession() : null;
    if (!session || !session.accessToken || !session.gwId || !session.deviceId) {
      this._setMode(entry, "http");
      this._scheduleReconnect(entry, this._nextBackoffDelayMs(entry), "sessao GWM incompleta para MQTT");
      return;
    }

    if (!/^[0-9a-f]{32}$/i.test(session.deviceId)) {
      this.logger(LogType.WARNING, `GWM MQTT [${maskValue(vin)}]: deviceId fora do formato 32 hex; mantendo modo HTTP.`);
      this._setMode(entry, "http");
      return;
    }

    const tlsCreds = this.getTlsCredentials ? this.getTlsCredentials() : null;
    if (!tlsCreds || !tlsCreds.cert || !tlsCreds.key) {
      this.logger(LogType.WARNING, `GWM MQTT [${maskValue(vin)}]: certificados mTLS indisponiveis; mantendo modo HTTP.`);
      this._setMode(entry, "http");
      return;
    }

    this._teardownClient(entry);
    entry.state = "connecting";
    entry.lastTokenUsed = session.accessToken;

    const topic = `app-push/dde-status-${vin}`;
    const connectOpts = {
      protocolVersion: 4,
      clean: true,
      keepalive: this.keepalive,
      connectTimeout: this.connectTimeout,
      reconnectPeriod: 0,
      clientId: `APP_${vin}_${session.deviceId}_BR`,
      username: `app_${session.gwId}`,
      password: buildMqttPassword(session.accessToken),
      cert: tlsCreds.cert,
      key: tlsCreds.key,
      servername: this.serverName,
      minVersion: "TLSv1.2",
      ciphers: "DEFAULT:@SECLEVEL=0",
      rejectUnauthorized: this.rejectUnauthorized,
    };
    if (this.ca) {
      connectOpts.ca = this.ca;
    }

    let client;
    try {
      client = this.mqttConnect(this.brokerUrl, connectOpts);
    } catch (err) {
      entry.state = "disconnected";
      this._setMode(entry, "http");
      this._scheduleReconnect(entry, this._nextBackoffDelayMs(entry), `falha ao iniciar cliente (${err.message})`);
      return;
    }

    entry.client = client;

    client.on("connect", () => {
      if (entry.client !== client || this.stopped) return;
      client.subscribe(topic, { qos: this.qos }, (subErr, granted) => {
        if (entry.client !== client || this.stopped) return;
        const firstGrant = Array.isArray(granted) && granted.length > 0 ? granted[0] : null;
        if (subErr || !firstGrant || firstGrant.qos === 128) {
          const detail = subErr ? subErr.message : `SUBACK rejeitado (qos=${firstGrant ? firstGrant.qos : "none"})`;
          entry.state = "disconnected";
          this._teardownClient(entry);
          this._setMode(entry, "http");
          this._scheduleReconnect(entry, this._nextBackoffDelayMs(entry), `falha na assinatura MQTT (${detail})`);
          return;
        }
        entry.state = "connected";
        entry.backoffIdx = 0;
        this.logger(LogType.INFO, `GWM MQTT [${maskValue(vin)}]: conectado e assinado (QoS ${firstGrant.qos}).`);
        this._setMode(entry, "mqtt");
      });
    });

    client.on("message", (msgTopic, payloadBuf) => {
      if (entry.client !== client || this.stopped) return;
      try {
        const parsed = JSON.parse(payloadBuf.toString("utf8"));
        if (!parsed || !parsed.data || !Array.isArray(parsed.data.items)) {
          this.logger(LogType.DEBUG, `GWM MQTT [${maskValue(vin)}]: payload ignorado sem data.items.`);
          return;
        }
        this.onMessage(vin, parsed.data, parsed);
      } catch (err) {
        this.logger(LogType.WARNING, `GWM MQTT [${maskValue(vin)}]: erro ao decodificar PUBLISH (${err.message}).`);
      }
    });

    client.on("error", (err) => {
      if (entry.client !== client || this.stopped) return;
      if (isAuthFailureError(err)) {
        entry.state = "auth_paused";
        entry.authPausedUntil = Date.now() + this.authPauseMs;
        this._teardownClient(entry);
        this._setMode(entry, "http");
        this._scheduleReconnect(entry, this.authPauseMs, `autenticacao recusada pelo broker (${err.message})`);
        return;
      }
      this.logger(LogType.WARNING, `GWM MQTT [${maskValue(vin)}]: erro de conexao (${err.message}).`);
    });

    client.on("close", () => {
      if (entry.client !== client || this.stopped) return;
      entry.client = null;
      if (entry.state === "auth_paused") return;
      entry.state = "disconnected";
      this._setMode(entry, "http");
      this._scheduleReconnect(entry, this._nextBackoffDelayMs(entry), "conexao encerrada pelo broker/rede");
    });
  }
}

module.exports = {
  GwmMqttManager,
  DEFAULT_BROKER_URL,
  DEFAULT_SERVER_NAME,
  GWM_MQTT_CVER,
  DEFAULT_BACKOFF_MS,
  DEFAULT_AUTH_PAUSE_MS,
  buildMqttPassword,
  isAuthFailureError,
};
