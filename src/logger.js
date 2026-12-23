'use strict';

function stamp() {
  const d = new Date();
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${mi}:${ss}`;
}

function fmtTag(tag) {
  return `[${String(tag || 'ZUKO').toUpperCase()}]`.padEnd(10, ' ');
}

function logInfo(tag, msg) {
  console.log(`${stamp()} ${fmtTag(tag)} ${msg}`);
}

function logWarn(tag, msg) {
  console.warn(`${stamp()} ${fmtTag(tag)} WARN: ${msg}`);
}

function logError(tag, msg, err = null) {
  const detail = err ? ` — ${err.stack || err.message || err}` : '';
  console.error(`${stamp()} ${fmtTag(tag)} ERROR: ${msg}${detail}`);
}

module.exports = {
  logInfo,
  logWarn,
  logError,
};
