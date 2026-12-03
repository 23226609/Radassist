// server.js
const express = require('express');
const { corsMiddleware } = require('./config/cors');
const helmet = require('helmet');
const morgan = require('morgan');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });

const connectDB = require('./config/db');
const errorHandler = require('./middleware/errorHandler');
const ApiError = require('./utils/ApiError');
const { syncNotifyReady } = require('./utils/agentTools');
const { startDigestScheduler } = require('./utils/notificationCentre');

const authRoutes = require('./routes/auth');
const userRoutes = require('./routes/users');
const caseRoutes = require('./routes/cases');
const patientRoutes = require('./routes/patients');
const imageRoutes = require('./routes/images');
const auditRoutes = require('./routes/auditLogs');
const statsRoutes = require('./routes/stats');

const app = express();

// Trust the first reverse proxy in production (Azure App Service, Nginx, Cloudflare, Render)
// so req.ip (rate limiting) and req.secure (Secure cookies) reflect the real client request.
const trustProxyRaw = process.env.TRUST_PROXY;
if (trustProxyRaw !== undefined && String(trustProxyRaw).trim() !== '') {
  const num = Number(trustProxyRaw);
  app.set(
    'trust proxy',
    Number.isFinite(num) ? num : trustProxyRaw === 'true' ? 1 : trustProxyRaw === 'false' ? false : trustProxyRaw
  );
} else if (process.env.NODE_ENV === 'production') {
  app.set('trust proxy', 1);
}

// ---------------------------------------------------------------------------
// Middleware
// ---------------------------------------------------------------------------

// Authenticated API JSON must not be cached. Express ETag + browser If-None-Match
// was returning 304 with an empty body, which the SPA treated as missing data.
app.set('etag', false);
app.use('/api', (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

app.use(helmet({
  crossOriginResourcePolicy: { policy: 'cross-origin' },
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", 'data:', 'blob:'],
      fontSrc: ["'self'", 'data:'],
      connectSrc: ["'self'"],
      frameSrc: ["'self'", 'blob:'],
      objectSrc: ["'none'"],
    },
  },
}));

// CORS: only the origins in ALLOWED_ORIGINS (local dev servers by default).
app.use(corsMiddleware());

// Body parsers
app.use(express.json({ limit: '5mb' }));
app.use(express.urlencoded({ extended: true, limit: '5mb' }));

// Lightweight in-memory rate limiter (skipped in test runs).
function rateLimit({ windowMs, max, keyPrefix }) {
  const hits = new Map();
  return (req, res, next) => {
    if (process.env.NODE_ENV === 'test') return next();
    const now = Date.now();
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const key = `${keyPrefix}:${ip}`;
    const entry = hits.get(key);
    if (!entry || now >= entry.resetAt) {
      hits.set(key, { count: 1, resetAt: now + windowMs });
      if (hits.size > 2000) {
        for (const [k, v] of hits) if (now >= v.resetAt) hits.delete(k);
      }
      return next();
    }
    entry.count += 1;
    if (entry.count > max) {
      res.set('Retry-After', String(Math.ceil((entry.resetAt - now) / 1000)));
      return next(new ApiError(429, 'Too many requests. Please try again shortly.'));
    }
    return next();
  };
}

// Logging
if (process.env.NODE_ENV === 'development') {
  app.use(morgan('dev'));
} else if (process.env.NODE_ENV !== 'test') {
  app.use(morgan('combined'));
}

// Routes
app.get('/api/health', async (req, res) => {
  const mongoose = require('mongoose');
  const mongoState = mongoose.connection.readyState === 1 ? 'up' : 'down';
  const ok = mongoState === 'up';
  res.status(ok ? 200 : 503).json({ success: ok, mongo: mongoState, timestamp: new Date().toISOString() });
});

app.use('/api/auth/login', rateLimit({ windowMs: 15 * 60 * 1000, max: 30, keyPrefix: 'login' }));
app.use('/api/share', rateLimit({ windowMs: 60 * 1000, max: 60, keyPrefix: 'share' }));

app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/cases', caseRoutes);
app.use('/api/patients', patientRoutes);
app.use('/api/images', imageRoutes);
app.use('/api/share', require('./routes/share'));
app.use('/api/audit-logs', auditRoutes);
app.use('/api/stats', statsRoutes);
app.use('/api/appointments', require('./routes/appointments'));
app.use('/api/notifications', require('./routes/notifications'));

// Optional single-service production mode: set SERVE_FRONTEND=true after running
// `npm run build` so Express serves the built Vite SPA alongside /api on one origin.
if (process.env.SERVE_FRONTEND === 'true') {
  const fs = require('fs');
  const distDir = path.resolve(__dirname, '..', 'dist');
  const indexHtml = path.join(distDir, 'index.html');
  if (fs.existsSync(indexHtml)) {
    app.use('/assets', express.static(path.join(distDir, 'assets'), {
      immutable: true,
      maxAge: '365d',
    }));
    app.use(express.static(distDir, {
      index: false,
      setHeaders: (res) => res.set('Cache-Control', 'no-cache'),
    }));
    app.get('*', (req, res, next) => {
      if (req.path === '/api' || req.path.startsWith('/api/')) return next();
      res.set('Cache-Control', 'no-cache');
      return res.sendFile(indexHtml);
    });
  } else {
    console.warn(`[server] SERVE_FRONTEND=true but ${indexHtml} was not found. Run \`npm run build\` first.`);
  }
}

// 404
app.use('*', (req, res, next) => next(ApiError.notFound(`Route ${req.originalUrl} not found`)));

// Centralized error handler
app.use(errorHandler);

// ---------------------------------------------------------------------------
// Boot — connect to MongoDB first, THEN start listening, so /api/health is
// honest from the very first request and we don't race against the driver.
// ---------------------------------------------------------------------------
async function start() {
  const jwtSecret = String(process.env.JWT_SECRET || '').trim();
  if (!jwtSecret || jwtSecret === 'CHANGE_ME' || jwtSecret.length < 16) {
    console.error('Refusing to start: JWT_SECRET must be set to a random value (at least 16 characters) in backend/.env.');
    process.exit(1);
  }

  try {
    await connectDB();
  } catch (err) {
    // connectDB() already exits the process on hard failure. This is a
    // belt-and-suspenders guard in case that contract ever changes.
    console.error('Refusing to start without database:', err.message);
    process.exit(1);
  }

  // Record when the email service became ready, so notify never sends a catch-up
  // email for a report endorsed before that. A failure here only keeps notify off.
  try {
    const readyAt = await syncNotifyReady();
    console.log(readyAt ? `Notification email ready since ${readyAt.toISOString()}` : 'Notification email is not set up (ACS_CONNECTION_STRING).');
  } catch (err) {
    console.error('Could not record when notification email became ready:', err.message);
  }

  // Once a minute, send a role's digest if that clock time has passed and there is something new.
  const digestTimer = startDigestScheduler();

  const PORT = process.env.PORT || 5002;
  const server = app.listen(PORT, () => {
    console.log(`RadAssist backend running on http://localhost:${PORT}`);
  });

  const shutdown = (sig) => {
    console.log(`[server] ${sig} received, shutting down gracefully...`);
    if (digestTimer) clearInterval(digestTimer);
    server.close(() => {
      const mongoose = require('mongoose');
      mongoose.disconnect().finally(() => process.exit(0));
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));

  return server;
}

module.exports = app;
module.exports.start = start;

if (require.main === module) {
  start();
}
