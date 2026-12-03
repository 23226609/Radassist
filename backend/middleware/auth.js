// middleware/auth.js
// JWT verification + role-based authorization.

const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const ApiError = require('../utils/ApiError');
const User = require('../models/User');
const { normalizeRole, isPatient } = require('../utils/roles');

const AUTH_COOKIE_NAME = 'radassist_token';
// Tracks logged-out JWTs until their natural expiration so a revoked token cannot be replayed.
const revokedTokens = new Map();
const MAX_REVOKED_ENTRIES = 10_000;

function tokenKey(token, decoded) {
  if (decoded?.jti) return `jti:${decoded.jti}`;
  return `sha:${crypto.createHash('sha256').update(String(token || '')).digest('hex')}`;
}

function pruneRevoked(now = Date.now()) {
  if (revokedTokens.size <= MAX_REVOKED_ENTRIES / 2) return;
  for (const [k, expMs] of revokedTokens) {
    if (expMs <= now) revokedTokens.delete(k);
  }
  while (revokedTokens.size > MAX_REVOKED_ENTRIES) {
    revokedTokens.delete(revokedTokens.keys().next().value);
  }
}

function revokeToken(token, decoded) {
  if (!token) return;
  const expMs = decoded?.exp ? Number(decoded.exp) * 1000 : Date.now() + 24 * 60 * 60 * 1000;
  revokedTokens.set(tokenKey(token, decoded), expMs);
  pruneRevoked();
}

function isTokenRevoked(token, decoded) {
  const key = tokenKey(token, decoded);
  const expMs = revokedTokens.get(key);
  if (!expMs) return false;
  if (expMs <= Date.now()) {
    revokedTokens.delete(key);
    return false;
  }
  return true;
}

function readCookie(req, name) {
  const raw = String(req?.headers?.cookie || '');
  if (!raw) return '';
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    if (part.slice(0, idx).trim() === name) {
      try { return decodeURIComponent(part.slice(idx + 1).trim()); }
      catch { return part.slice(idx + 1).trim(); }
    }
  }
  return '';
}

const authenticate = async (req, res, next) => {
  try {
    let token;
    const authHeader = String(req.headers.authorization || '');
    const bearerMatch = /^Bearer\s+(\S+)$/i.exec(authHeader);
    if (bearerMatch) {
      token = bearerMatch[1];
    } else {
      token = readCookie(req, AUTH_COOKIE_NAME);
    }
    if (!token) {
      return next(ApiError.unauthorized('Please log in to continue.'));
    }

    const decoded = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });
    if (isTokenRevoked(token, decoded)) {
      return next(ApiError.unauthorized('Session expired. Please log in again.'));
    }
    const user = await User.findOne({ userId: decoded.userId });
    if (!user) {
      return next(ApiError.unauthorized('Session expired. Please log in again.'));
    }
    if (user.isActive === false) {
      return next(ApiError.forbidden('Account is deactivated.'));
    }
    req.user = user;
    req.authToken = token;
    req.authDecoded = decoded;
    next();
  } catch (err) {
    if (err.name === 'TokenExpiredError') {
      return next(ApiError.unauthorized('Session expired. Please log in again.'));
    }
    if (err.name === 'JsonWebTokenError' || err.name === 'NotBeforeError') {
      return next(ApiError.unauthorized('Invalid session. Please log in again.'));
    }
    next(err);
  }
};

const authorize = (...roles) => (req, res, next) => {
  if (!req.user) return next(ApiError.unauthorized('Not authenticated'));
  const role = normalizeRole(req.user.role);
  if (!roles.includes(role)) {
    return next(ApiError.forbidden('You do not have permission to perform this action.'));
  }
  next();
};

// A patient account can read. It cannot do anything else, anywhere. Routes a patient may never use call
// denyPatient; the case routes call patientReadsOwnOnly, which lets a patient through only to the case list
// and to one case (the controller then limits both to that patient's own endorsed cases).
const denyPatient = (req, res, next) => {
  if (isPatient(req.user)) return next(ApiError.forbidden('Patient accounts can only read their own reports.'));
  next();
};

const patientReadsOwnOnly = (req, res, next) => {
  if (!isPatient(req.user)) return next();
  const pathLower = String(req.path || '').toLowerCase();
  const readsList = req.method === 'GET' && pathLower === '/';
  const readsOne = req.method === 'GET' && /^\/[^/]+$/.test(pathLower) && pathLower !== '/availability';
  if (readsList || readsOne) return next();
  return next(ApiError.forbidden('Patient accounts can only read their own reports.'));
};

module.exports = {
  authenticate,
  authorize,
  denyPatient,
  patientReadsOwnOnly,
  AUTH_COOKIE_NAME,
  revokeToken,
  isTokenRevoked,
};
