const { randomUUID } = require('crypto');

// Structured request logging: one JSON line per request, written when
// the response finishes. Every request also gets an id — an incoming
// X-Request-Id is honoured when it looks sane, otherwise one is
// generated — and the id is echoed in the X-Request-Id response header
// so a user report can be matched to the exact log line.
//
// The query string is never logged: OAuth callbacks and similar flows
// carry codes in the query, and those do not belong in log files.
// Request and response bodies are not logged either.
//
// Options:
//   logger  - receives the log entry object (default: JSON to stdout)
//   skip    - paths that get an id but no log line (default: /health,
//             so platform health checks do not flood the logs)
//   enabled - when false, ids are still assigned but nothing is logged

const VALID_REQUEST_ID = /^[A-Za-z0-9._-]{8,128}$/;

function requestLogger({ logger, skip = ['/health'], enabled = true } = {}) {
  const write = logger || ((entry) => console.log(JSON.stringify(entry)));
  const skipped = new Set(skip);

  return (req, res, next) => {
    const incoming = req.get ? req.get('x-request-id') : req.headers?.['x-request-id'];
    req.id = typeof incoming === 'string' && VALID_REQUEST_ID.test(incoming)
      ? incoming
      : randomUUID();
    res.set('X-Request-Id', req.id);

    if (!enabled) return next();

    const startedAt = process.hrtime.bigint();
    let logged = false;
    const log = (aborted) => {
      if (logged) return;
      logged = true;
      const path = req.path || String(req.originalUrl || req.url || '').split('?')[0];
      if (skipped.has(path)) return;
      const entry = {
        ts: new Date().toISOString(),
        request_id: req.id,
        method: req.method,
        path,
        status: res.statusCode,
        duration_ms: Math.round(Number(process.hrtime.bigint() - startedAt) / 1e6),
      };
      if (req.ip) entry.ip = req.ip;
      if (req.user?.id) entry.user_id = req.user.id;
      if (aborted) entry.aborted = true;
      write(entry);
    };

    res.on('finish', () => log(false));
    // Client went away before the response finished; still record it,
    // but the finish listener above must not log a second line.
    res.on('close', () => log(!res.writableEnded));
    return next();
  };
}

module.exports = requestLogger;
