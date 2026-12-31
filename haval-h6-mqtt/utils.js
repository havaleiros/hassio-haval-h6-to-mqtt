const util = require("util");
const storage = require("./storage");

function getCurrentDateTime() {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  const hours = String(now.getHours()).padStart(2, '0');
  const minutes = String(now.getMinutes()).padStart(2, '0');
  const seconds = String(now.getSeconds()).padStart(2, '0');

  return `${year}-${month}-${day} ${hours}:${minutes}:${seconds}`;
};

function formatMessage(template, variables) {
  return template.replace(/{{(.*?)}}/g, (_, key) => variables[key.trim()] || '');
}

function isTokenExpired(token, marginSeconds = 300) {
  if (!token || typeof token !== "string") return true;
  try {
    const parts = token.split(".");
    if (parts.length < 2) return true;
    const payloadBase64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const decodedJson = Buffer.from(payloadBase64, "base64").toString("utf8");
    const decoded = JSON.parse(decodedJson);
    const { exp } = decoded;
    if (typeof exp !== "number" || !Number.isFinite(exp)) return true;
    return Date.now() >= (exp - marginSeconds) * 1000;
  } catch (e) {
    return true;
  }
}

const LogType = {
  STARTUP: "startup",
  INFO: "info",
  ERROR: "error",
  WARNING: "warning",
  DEBUG: "debug",
  CRITICAL: "critical",
  FATAL: "fatal",
};

// O registro costuma ser colado em issues públicas: e-mail e chassi nunca saem completos.
function maskSensitive(text) {
  return String(text)
    .replace(/([\w.%+-]{1,2})[\w.%+-]*@([\w-]+(?:\.[\w-]+)+)/g, "$1***@$2")
    .replace(/(?<![A-Z0-9])([A-HJ-NPR-Z0-9]{4})[A-HJ-NPR-Z0-9]{9}\d{2}(\d{2})(?![A-Z0-9])/gi, "$1...$2");
}

// Conteúdo de diagnóstico (DEBUG) em base64, já mascarado: depois de codificado, printLog não o reconheceria.
const encodeForLog = (data) => Buffer.from(maskSensitive(JSON.stringify(data))).toString("base64");

function printLog(logType, message, ...optionalParams) {
  message = maskSensitive(message);
  optionalParams = optionalParams.map((p) => maskSensitive(typeof p === "string" ? p : util.inspect(p)));
  const envLogLevel = process.env.LOG_LEVEL || "INFO";

  if (envLogLevel === "INFO" && logType === LogType.DEBUG) return;
  if (envLogLevel === "ERROR" && ![LogType.ERROR, LogType.CRITICAL, LogType.FATAL, LogType.STARTUP].includes(logType)) return;

  if (logType && logType === LogType.STARTUP) logType = LogType.INFO;

  if (logType && logType === LogType.ERROR) {
    let errorControl = parseInt(storage.getItem("errorControl") || "0", 10);
    let lastError1 = storage.getItem("lastError1") || "";
    let lastError2 = storage.getItem("lastError2") || "";
    let lastError3 = storage.getItem("lastError3") || "";

    if ([lastError1, lastError2, lastError3].includes(message)) {
      errorControl++;
      storage.setItem("errorControl", errorControl);
      if (errorControl > 3) {

        let errorSequence = parseInt(storage.getItem("ErrorSequence") || "0", 10);
        if (errorSequence === 0) {
          storage.setItem("ErrorSequence", "1");
          console.error(getCurrentDateTime() + " | !!! Sequential errors. Holding back messages. Please review the messages and restart the integration if required !!!", ...optionalParams);
        }
        else {
          errorSequence++;
          storage.setItem("ErrorSequence", errorSequence);
        }

        return;
      }
    } else {
      errorControl = 1;
      storage.setItem("errorControl", errorControl);
      if (lastError2 === "" && lastError1 !== "") {
        storage.setItem("lastError2", message);
      }
      else if (lastError3 === "" && lastError1 !== "") {
        storage.setItem("lastError3", message);
      }
      else {
        storage.setItem("lastError1", message);
        storage.removeItem("lastError2");
        storage.removeItem("lastError3");
      }
    }
  }
  else {
    storage.removeItem("errorControl");
    storage.removeItem("ErrorSequence");
    storage.removeItem("lastError1");
    storage.removeItem("lastError2");
    storage.removeItem("lastError3");
  }

  var _message = " | " + message;
  switch (logType) {
    case "info":
      console.info(getCurrentDateTime() + _message, ...optionalParams);
      break;
    case "error":
      console.error(getCurrentDateTime() + _message, ...optionalParams);
      break;
    case "warning":
      console.warn(getCurrentDateTime() + _message, ...optionalParams);
      break;
    case "debug":
      console.debug(getCurrentDateTime() + _message, ...optionalParams);
      break;
    case "critical":
      console.critical(getCurrentDateTime() + _message, ...optionalParams);
      break;
    case "fatal":
      console.fatal(getCurrentDateTime() + _message, ...optionalParams);
      break;
  }
};

module.exports = { isTokenExpired, getCurrentDateTime, LogType, printLog, formatMessage, maskSensitive, encodeForLog };