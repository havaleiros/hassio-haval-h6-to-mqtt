const DEFAULT_PUBLISH_THROTTLE_MS = 5000;
const DEFAULT_GEOCODE_THROTTLE_MS = 60000;
const DEFAULT_RECONCILE_INTERVAL_MS = 4 * 60 * 60 * 1000;
const DEFAULT_RECONCILE_JITTER_RATIO = 0.15;

const DISCRETE_TOP_LEVEL_FIELDS = ["hyEngSts"];

const DISCRETE_ITEM_CODES = new Set([
  // Carga / tomada
  "2041142", // Estado da Carga
  "2013023", // Agendamento de Carga
  "2042082", // Estado do Controle de Carga
  // Teto solar e vidros
  "2210005", // Posicao do Teto Solar
  "2210001", // Vidro Dianteiro Esquerdo
  "2210002", // Vidro Dianteiro Direito
  "2210003", // Vidro Traseiro Esquerdo
  "2210004", // Vidro Traseiro Direito
  // Climatizacao, purificador, desembacadores e aquecimentos
  "2202001", // Estado do Ar Condicionado
  "2202099", // Estado do Purificador de Ar
  "2078020", // Filtragem do Ar do Cockpit
  "2222001", // Estado do Desembacador Dianteiro
  "2210032", // Estado do Desembacador Traseiro
  "2060016", // Aquecimento do volante
  "2220001", // Aquecimento do banco do motorista
  "2220002", // Aquecimento do banco do passageiro
  "2012687", // Aquecimento da cabine
  // Travas, portas e porta-malas
  "2208001", // Estado da Trava
  "2206001", // Porta-Malas
  "2206002", // Porta Dianteira Esquerda
  "2206003", // Porta Traseira Esquerda
  "2206004", // Porta Dianteira Direita
  "2206005", // Porta Traseira Direita
]);

function extractDiscreteState(data) {
  const snapshot = {};
  if (!data || typeof data !== "object") return snapshot;
  for (const field of DISCRETE_TOP_LEVEL_FIELDS) {
    if (data[field] !== undefined && data[field] !== null) {
      snapshot[field] = String(data[field]);
    }
  }
  if (Array.isArray(data.items)) {
    for (const item of data.items) {
      if (!item || item.code === undefined || item.code === null) continue;
      const code = String(item.code);
      if (DISCRETE_ITEM_CODES.has(code) && item.value !== undefined && item.value !== null) {
        snapshot[code] = String(item.value);
      }
    }
  }
  return snapshot;
}

/**
 * Controla ordenacao por acquisitionTime, trailing throttle de 5 s em rajadas MQTT
 * (com bypass imediato em mudancas de estados discretos), throttle de geocodificacao
 * reversa (Nominatim >= 60 s) e reconciliacao HTTP esparsa (4 h +/- 15% jitter).
 */
class TelemetryController {
  constructor(options = {}) {
    this.publishThrottleMs = options.publishThrottleMs !== undefined ? options.publishThrottleMs : DEFAULT_PUBLISH_THROTTLE_MS;
    this.geocodeThrottleMs = options.geocodeThrottleMs !== undefined ? options.geocodeThrottleMs : DEFAULT_GEOCODE_THROTTLE_MS;
    this.reconcileIntervalMs = options.reconcileIntervalMs !== undefined ? options.reconcileIntervalMs : DEFAULT_RECONCILE_INTERVAL_MS;
    this.reconcileJitterRatio = options.reconcileJitterRatio !== undefined ? options.reconcileJitterRatio : DEFAULT_RECONCILE_JITTER_RATIO;
    this.now = options.now || (() => Date.now());
    this.random = options.random || (() => Math.random());
    this.applyStatus = options.applyStatus;
    this.onPostCommandPublish = options.onPostCommandPublish || (() => {});
    this.onError = options.onError || (() => {});
    this.stateByVin = new Map();
  }

  _computeNextReconcileIntervalMs() {
    if (!Number.isFinite(this.reconcileJitterRatio) || this.reconcileJitterRatio <= 0) {
      return this.reconcileIntervalMs;
    }
    const r = Math.min(1, Math.max(0, Number(this.random())));
    const offset = (r * 2 - 1) * this.reconcileJitterRatio;
    return Math.max(1000, Math.round(this.reconcileIntervalMs * (1 + offset)));
  }

  _getState(vin) {
    const key = String(vin || "").trim().toUpperCase();
    if (!this.stateByVin.has(key)) {
      this.stateByVin.set(key, {
        lastAppliedAcqMs: 0,
        lastRemoteCmdMs: 0,
        lastMqttAppliedAt: 0,
        lastMqttReceivedAt: 0,
        lastHttpReconciledAt: 0,
        nextReconcileIntervalMs: this._computeNextReconcileIntervalMs(),
        pendingData: null,
        throttleTimer: null,
        lastGeocodeAt: 0,
        lastGeocodeLat: null,
        lastGeocodeLon: null,
        lastUpdateTime: null,
        lastAppliedDiscreteState: {},
      });
    }
    return this.stateByVin.get(key);
  }

  markRemoteCommand(vin = null) {
    const ts = this.now();
    if (vin) {
      this._getState(vin).lastRemoteCmdMs = ts;
      return;
    }
    for (const st of this.stateByVin.values()) {
      st.lastRemoteCmdMs = ts;
    }
  }

  normalizeData(vin, data) {
    const st = this._getState(vin);
    const cloned = { ...data };
    if (cloned.updateTime !== undefined && cloned.updateTime !== null) {
      st.lastUpdateTime = cloned.updateTime;
    } else if (st.lastUpdateTime !== null) {
      cloned.updateTime = st.lastUpdateTime;
    }
    return cloned;
  }

  shouldGeocode(vin, lat, lon) {
    if (lat === undefined || lat === null || lon === undefined || lon === null) return false;
    const latStr = String(lat);
    const lonStr = String(lon);
    if (!latStr || !lonStr || latStr === "undefined" || lonStr === "undefined") return false;

    const st = this._getState(vin);
    const nowMs = this.now();
    if (st.lastGeocodeAt === 0) return true;
    const moved = latStr !== st.lastGeocodeLat || lonStr !== st.lastGeocodeLon;
    return moved && (nowMs - st.lastGeocodeAt >= this.geocodeThrottleMs);
  }

  recordGeocode(vin, lat, lon) {
    const st = this._getState(vin);
    st.lastGeocodeAt = this.now();
    st.lastGeocodeLat = String(lat);
    st.lastGeocodeLon = String(lon);
  }

  shouldSkipHttpPoll(vin, isMqttConnected, isFastRefreshActive) {
    if (!isMqttConnected || isFastRefreshActive) return false;
    const st = this._getState(vin);
    const lastActivity = Math.max(st.lastMqttReceivedAt, st.lastHttpReconciledAt);
    if (lastActivity === 0) return false;
    return (this.now() - lastActivity) < st.nextReconcileIntervalMs;
  }

  getRemainingSilenceMs(vin) {
    const st = this._getState(vin);
    const lastActivity = Math.max(st.lastMqttReceivedAt, st.lastHttpReconciledAt);
    // 0 = reconciliacao vencida (ex.: HTTP falhou); o chamador volta a usar refresh_time.
    if (lastActivity === 0) return 0;
    return Math.max(0, st.nextReconcileIntervalMs - (this.now() - lastActivity));
  }

  seedStatus(vin, data) {
    if (!data || typeof data !== "object") return;
    const st = this._getState(vin);
    st.lastHttpReconciledAt = this.now();
    st.nextReconcileIntervalMs = this._computeNextReconcileIntervalMs();
    const acqMs = Number(data.acquisitionTime || 0);
    if (Number.isFinite(acqMs) && acqMs > st.lastAppliedAcqMs) {
      st.lastAppliedAcqMs = acqMs;
    }
    if (data.updateTime !== undefined && data.updateTime !== null) {
      st.lastUpdateTime = data.updateTime;
    }
    this._recordDiscreteState(st, data);
  }

  handleHttpStatus(vin, data) {
    const st = this._getState(vin);
    st.lastHttpReconciledAt = this.now();
    st.nextReconcileIntervalMs = this._computeNextReconcileIntervalMs();
    const acqMs = Number(data && data.acquisitionTime ? data.acquisitionTime : 0);
    if (Number.isFinite(acqMs) && acqMs > st.lastAppliedAcqMs) {
      st.lastAppliedAcqMs = acqMs;
    }
    this._recordDiscreteState(st, data);
    return this.applyStatus(vin, this.normalizeData(vin, data), "http");
  }

  _hasDiscreteStateChange(st, data) {
    const next = extractDiscreteState(data);
    const prev = st.lastAppliedDiscreteState;
    for (const [key, value] of Object.entries(next)) {
      if (Object.prototype.hasOwnProperty.call(prev, key) && prev[key] !== value) {
        return true;
      }
    }
    return false;
  }

  _recordDiscreteState(st, data) {
    Object.assign(st.lastAppliedDiscreteState, extractDiscreteState(data));
  }

  handleMqttPublish(vin, data) {
    const st = this._getState(vin);
    const nowMs = this.now();
    const acqMs = Number(data && data.acquisitionTime ? data.acquisitionTime : 0);

    if (Number.isFinite(acqMs) && acqMs > 0) {
      if (acqMs < st.lastAppliedAcqMs) {
        return { accepted: false, reason: "stale_acquisition_time" };
      }
      if (st.lastRemoteCmdMs > 0 && acqMs < st.lastRemoteCmdMs) {
        return { accepted: false, reason: "before_remote_command" };
      }
    }

    st.lastMqttReceivedAt = nowMs;
    st.nextReconcileIntervalMs = this._computeNextReconcileIntervalMs();
    if (st.lastRemoteCmdMs > 0 && Number.isFinite(acqMs) && acqMs >= st.lastRemoteCmdMs) {
      this.onPostCommandPublish(vin, acqMs);
    }

    const elapsed = nowMs - st.lastMqttAppliedAt;
    const discreteChanged = st.lastMqttAppliedAt > 0 && this._hasDiscreteStateChange(st, data);
    if (st.lastMqttAppliedAt === 0 || elapsed >= this.publishThrottleMs || discreteChanged) {
      if (st.throttleTimer) {
        clearTimeout(st.throttleTimer);
        st.throttleTimer = null;
      }
      st.pendingData = null;
      this._commitMqttData(vin, st, data);
      return { accepted: true, throttled: false, bypassedThrottle: discreteChanged };
    }

    st.pendingData = data;
    if (!st.throttleTimer) {
      const waitMs = Math.max(1, this.publishThrottleMs - elapsed);
      st.throttleTimer = setTimeout(() => {
        st.throttleTimer = null;
        if (st.pendingData) {
          const latest = st.pendingData;
          st.pendingData = null;
          // Um HTTP mais novo ou um comando remoto pode ter chegado durante a espera.
          const latestAcqMs = Number(latest.acquisitionTime || 0);
          if (latestAcqMs > 0 && latestAcqMs < Math.max(st.lastAppliedAcqMs, st.lastRemoteCmdMs)) return;
          this._commitMqttData(vin, st, latest);
        }
      }, waitMs);
    }
    return { accepted: true, throttled: true };
  }

  _commitMqttData(vin, st, data) {
    const acqMs = Number(data && data.acquisitionTime ? data.acquisitionTime : 0);
    if (Number.isFinite(acqMs) && acqMs > st.lastAppliedAcqMs) {
      st.lastAppliedAcqMs = acqMs;
    }
    this._recordDiscreteState(st, data);
    st.lastMqttAppliedAt = this.now();
    Promise.resolve(this.applyStatus(vin, this.normalizeData(vin, data), "mqtt")).catch((err) => {
      try { this.onError(err, vin); } catch (_) {}
    });
  }

  dispose() {
    for (const st of this.stateByVin.values()) {
      if (st.throttleTimer) {
        clearTimeout(st.throttleTimer);
        st.throttleTimer = null;
      }
    }
  }
}

module.exports = {
  TelemetryController,
  DEFAULT_PUBLISH_THROTTLE_MS,
  DEFAULT_GEOCODE_THROTTLE_MS,
  DEFAULT_RECONCILE_INTERVAL_MS,
  DEFAULT_RECONCILE_JITTER_RATIO,
  DISCRETE_TOP_LEVEL_FIELDS,
  DISCRETE_ITEM_CODES,
};
