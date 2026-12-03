// controllers/authController.js
// Login / register / me. Register needs an administrator's token (see routes/auth.js).

const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const ApiError = require('../utils/ApiError');
const catchAsync = require('../utils/catchAsync');
const addAuditLog = require('../utils/auditLogger');
const { AUTH_COOKIE_NAME, revokeToken } = require('../middleware/auth');

function cookieOptions() {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
  };
}

function signToken(user) {
  return jwt.sign(
    {
      userId: user.userId,
      role: user.role,
      name: user.name,
      jti: crypto.randomBytes(12).toString('hex'),
    },
    process.env.JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRES_IN || '24h' }
  );
}

function toSafeUser(user) {
  const u = user.toSafeJSON ? user.toSafeJSON() : user;
  return {
    userId: u.userId,
    username: u.username,
    name: u.name,
    email: u.email,
    role: u.role,
    department: u.department,
    patientId: u.patientId || '',
    isActive: u.isActive,
    createdAt: u.createdAt,
  };
}

exports.login = catchAsync(async (req, res, next) => {
  const { username, password } = req.body || {};
  if (typeof username !== 'string' || !username.trim() || typeof password !== 'string' || !password) {
    return next(ApiError.badRequest('Please provide username and password.'));
  }

  const login = username.trim().toLowerCase();
  const user = await User.findOne({
    $or: [
      { username: login },
      { username: login === 'nurse' ? 'tech' : login },
      { email: login.includes('@') ? login : `${login}@radassist.demo` },
    ],
  });
  if (!user) return next(ApiError.unauthorized('Invalid credentials.'));

  const ok = await user.comparePassword(password);
  if (!ok) return next(ApiError.unauthorized('Invalid credentials.'));

  if (user.isActive === false) {
    return next(ApiError.forbidden('Account is deactivated. Contact an administrator.'));
  }

  const token = signToken(user);
  await addAuditLog(user.userId, 'LOGIN', `User ${user.name} (${user.role}) logged in`);

  res.cookie(AUTH_COOKIE_NAME, token, { ...cookieOptions(), maxAge: 24 * 60 * 60 * 1000 });
  res.json({ success: true, token, user: toSafeUser(user) });
});

exports.register = catchAsync(async (req, res, next) => {
  const { username, password, name, email, role, department } = req.body || {};
  if (typeof username !== 'string' || !username.trim()
    || typeof password !== 'string' || !password
    || typeof name !== 'string' || !name.trim()
    || typeof email !== 'string' || !email.trim()) {
    return next(ApiError.badRequest('username, password, name and email are required.'));
  }
  // Admin-only account creation for clinical roles. Admins cannot be created here.
  const allowed = ['technician', 'radiologist', 'doctor'];
  const finalRole = allowed.includes(role) ? role : 'technician';
  const userId = `${finalRole.toUpperCase()}-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

  try {
    const user = await User.create({
      userId,
      username: username.trim().toLowerCase(),
      password,
      name: name.trim(),
      email: email.trim().toLowerCase(),
      role: finalRole,
      department: typeof department === 'string' && department.trim() ? department.trim() : 'Radiology',
    });
    const token = signToken(user);
    await addAuditLog(req.user?.userId || user.userId, 'REGISTER', `Created ${finalRole} account: ${user.name} (${user.userId})`);
    res.status(201).json({ success: true, token, user: toSafeUser(user) });
  } catch (err) {
    if (err.code === 11000) {
      return next(ApiError.badRequest('Username or email already taken.'));
    }
    next(err);
  }
});

exports.me = catchAsync(async (req, res) => {
  res.json({ success: true, user: toSafeUser(req.user) });
});

exports.logout = catchAsync(async (req, res) => {
  revokeToken(req.authToken, req.authDecoded);
  res.clearCookie(AUTH_COOKIE_NAME, cookieOptions());
  await addAuditLog(req.user.userId, 'LOGOUT', `User ${req.user.name} logged out`);
  res.json({ success: true });
});
