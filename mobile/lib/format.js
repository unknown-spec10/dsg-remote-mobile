// Pure formatting helpers shared by the SPA renderers. No DOM, no state.

export function timeAgo(ts) {
  var t = Number(ts) || 0;
  if (!t) return 'just now';
  var diff = Date.now() - t;
  if (diff < 45000) return 'just now';
  var min = Math.round(diff / 60000);
  if (min < 60) return min + 'm ago';
  var hr = Math.round(min / 60);
  if (hr < 24) return hr + 'h ago';
  var day = Math.round(hr / 24);
  if (day < 7) return day + 'd ago';
  try {
    return new Date(t).toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric'
    });
  } catch (err) {
    return '';
  }
}

export function fmtClock(ts) {
  var d = new Date(Number(ts) || Date.now());
  try {
    return d.toLocaleTimeString(undefined, {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    });
  } catch (err) {
    return '';
  }
}

export function fmtMsgTime(ts) {
  var t = Number(ts) || 0;
  if (!t) return '';
  try {
    return new Date(t).toLocaleTimeString(undefined, {
      hour: '2-digit',
      minute: '2-digit'
    });
  } catch (err) {
    return '';
  }
}

export function isoTime(ts) {
  var t = Number(ts) || 0;
  if (!t) return '';
  try {
    return new Date(t).toISOString();
  } catch (err) {
    return '';
  }
}

export function formatDuration(ms) {
  if (typeof ms !== 'number' || !isFinite(ms)) return '';
  if (ms < 1000) return Math.max(1, Math.round(ms)) + 'ms';
  if (ms < 60000) return (ms / 1000).toFixed(ms < 10000 ? 1 : 0) + 's';
  var mins = Math.floor(ms / 60000);
  var secs = Math.round((ms % 60000) / 1000);
  return mins + 'm ' + secs + 's';
}

export function formatElapsed(ms) {
  if (!ms || ms < 1000) return '0s';
  var secs = Math.floor(ms / 1000);
  if (secs < 60) return secs + 's';
  var mins = Math.floor(secs / 60);
  if (mins < 60) return mins + 'm ' + (secs % 60) + 's';
  var hrs = Math.floor(mins / 60);
  return hrs + 'h ' + (mins % 60) + 'm';
}

export function formatCountdown(ms) {
  var total = Math.max(0, Math.ceil(ms / 1000));
  var mins = Math.floor(total / 60);
  var secs = total % 60;
  return mins + ':' + (secs < 10 ? '0' : '') + secs;
}

export function formatDetail(detail) {
  if (detail === null || detail === undefined || detail === '') return '';
  if (typeof detail === 'string') return detail;
  try {
    return JSON.stringify(detail, null, 2);
  } catch (err) {
    return String(detail);
  }
}
