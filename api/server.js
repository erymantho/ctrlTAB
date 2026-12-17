const express = require('express');
const path = require('path');
const fs = require('fs');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const crypto = require('crypto');
const { openDatabase } = require('./db');
const { BCRYPT_COST, KNOWN_DEFAULT_PASSWORDS, checkPasswordPolicy, generatePassword, isKnownDefaultPassword } = require('./passwords');

const app = express();
const PORT = 3000;
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data', 'ctrltab.db');
const DATA_DIR = path.dirname(DB_PATH);
const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
const TOKEN_LIFETIME = '7d';

fs.mkdirSync(UPLOADS_DIR, { recursive: true });

// ─── Secrets ──────────────────────────────────────────────────────
// Reads NAME_FILE (Docker secrets) or NAME. Empty means unset.
function readEnvOrFile(name) {
  const file = process.env[`${name}_FILE`];
  if (file) return fs.readFileSync(file, 'utf8').trim();
  const value = process.env[name];
  return typeof value === 'string' ? value.trim() : '';
}

// Secrets that are published in this repository or its docs. Anyone can sign tokens with them.
const PUBLIC_SECRETS = new Set([
  'please-change-this-secret',
  'dev-secret-change-in-production',
  'your-generated-secret',
  'changeme',
  'change-me',
  'secret',
]);
const MIN_SECRET_LENGTH = 32;

function secretProblem(secret) {
  if (PUBLIC_SECRETS.has(secret.toLowerCase())) return 'is a public default value';
  if (secret.length < MIN_SECRET_LENGTH) return `is shorter than ${MIN_SECRET_LENGTH} characters`;
  return null;
}

function writeSecretFile(file, value) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${value}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

// Order: JWT_SECRET_FILE or JWT_SECRET (when strong enough), then the copy in the data volume,
// then a newly generated secret. A good env value is adopted into the volume, so a later
// deploy that forgets the variable keeps the same secret and nobody gets logged out.
// The API never falls back to a value that is written down anywhere.
function loadJwtSecret() {
  const file = path.join(DATA_DIR, 'jwt-secret');
  const fromSecretFile = Boolean(process.env.JWT_SECRET_FILE);
  let source;
  let secret = readEnvOrFile('JWT_SECRET');

  if (secret) {
    const problem = secretProblem(secret);
    if (problem) {
      console.warn(`[auth] JWT_SECRET ${problem} and is ignored. Remove it; ctrlTAB keeps its own secret in the data volume.`);
      secret = '';
    } else if (fromSecretFile) {
      // A Docker secret stays where it is; copying it into the volume would defeat its purpose
      source = 'secret-file';
    } else {
      source = 'env';
      let stored = '';
      try { stored = fs.readFileSync(file, 'utf8').trim(); } catch (err) { if (err.code !== 'ENOENT') throw err; }
      if (stored !== secret) writeSecretFile(file, secret);
    }
  }

  if (!secret) {
    try {
      const stored = fs.readFileSync(file, 'utf8').trim();
      if (stored && !secretProblem(stored)) {
        secret = stored;
        source = 'file';
      }
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }

  if (!secret) {
    secret = crypto.randomBytes(32).toString('hex');
    writeSecretFile(file, secret);
    source = 'generated';
  }

  // The fingerprint makes a secret change (and the mass logout it causes) visible in the logs.
  const fingerprint = crypto.createHash('sha256').update(secret).digest('hex').slice(0, 8);
  console.log(`[auth] JWT secret source=${source} fingerprint=${fingerprint}`);
  return secret;
}

const JWT_SECRET = loadJwtSecret();

const upload = multer({
  storage: multer.diskStorage({
    destination: UPLOADS_DIR,
    filename: (req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase();
      cb(null, `${crypto.randomUUID()}${ext}`);
    }
  }),
  limits: { fileSize: 2 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const allowedExts = ['.png', '.svg', '.ico'];
    const allowedMimes = ['image/png', 'image/svg+xml', 'image/x-icon', 'image/vnd.microsoft.icon'];
    const ext = path.extname(file.originalname).toLowerCase();
    if (allowedExts.includes(ext) || allowedMimes.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error('INVALID_TYPE'));
    }
  }
});

const uploadJson = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (file.mimetype === 'application/json' || path.extname(file.originalname).toLowerCase() === '.json') {
      cb(null, true);
    } else {
      cb(new Error('INVALID_TYPE'));
    }
  }
});

const uploadHtml = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (['text/html', 'application/xhtml+xml'].includes(file.mimetype) || ['.html', '.htm'].includes(ext)) {
      cb(null, true);
    } else {
      cb(new Error('INVALID_TYPE'));
    }
  }
});

const uploadBg = multer({
  storage: multer.diskStorage({
    destination: UPLOADS_DIR,
    filename: (req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase();
      cb(null, `${crypto.randomUUID()}${ext}`);
    }
  }),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const allowedExts = ['.jpg', '.jpeg', '.png', '.bmp', '.gif'];
    const allowedMimes = ['image/jpeg', 'image/png', 'image/bmp', 'image/gif'];
    const ext = path.extname(file.originalname).toLowerCase();
    if (allowedExts.includes(ext) || allowedMimes.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error('INVALID_TYPE'));
    }
  }
});

// Middleware
app.disable('x-powered-by');
app.use(express.json({ limit: '100kb' }));
// API answers are per user: never let a browser or proxy cache them (uploads are excluded)
app.use('/api', (req, res, next) => {
  if (!req.path.startsWith('/uploads/')) res.set('Cache-Control', 'no-store');
  next();
});
app.use('/api/uploads', express.static(UPLOADS_DIR));

// ─── Database Setup ───────────────────────────────────────────────
const db = openDatabase(DB_PATH);

// ─── Request helpers ─────────────────────────────────────────────
// Express 4 does not catch rejected promises. Without this wrapper one bad request
// to an async route takes the whole process down.
const ah = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function sendError(res, status, code, message) {
  return res.status(status).json({ error: message, code });
}

function toPositiveInt(value) {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value > 0 ? value : null;
  if (typeof value === 'string' && /^[1-9]\d{0,15}$/.test(value)) {
    const n = Number(value);
    return Number.isSafeInteger(n) ? n : null;
  }
  return null;
}

// Generous limits: they only stop absurd input, and must not reject data that older versions accepted
const TEXT_MAX = 8192;
const NAME_MAX = 1024;
const isNonEmptyString = (value, max = TEXT_MAX) => typeof value === 'string' && value.trim() !== '' && value.length <= max;
const isOptionalString = (value, max = TEXT_MAX) => value === undefined || value === null || (typeof value === 'string' && value.length <= max);
const isOptionalInt = value => value === undefined || value === null || Number.isSafeInteger(value);
const isOptionalBool = value => value === undefined || typeof value === 'boolean';
const USERNAME_MAX = 64;

// ─── First start ──────────────────────────────────────────────────
// The env only provides the *initial* admin password. It is used once, when the users
// table is empty, and never written over an existing account afterwards.
function initialAdminPassword() {
  const value = readEnvOrFile('ADMIN_INITIAL_PASSWORD');
  if (value) return { value, name: 'ADMIN_INITIAL_PASSWORD' };
  // Older installs set ADMIN_PASSWORD; it is read the same way.
  return { value: readEnvOrFile('ADMIN_PASSWORD'), name: 'ADMIN_PASSWORD' };
}

function printOneTimePassword(title, username, password) {
  console.log([
    '',
    '================================================================',
    ` ctrlTAB: ${title}`,
    `   username:           ${username}`,
    `   ONE-TIME password:  ${password}`,
    ' Sign in with it; you will be asked to choose your own password.',
    '================================================================',
    '',
  ].join('\n'));
}

function createFirstAdmin() {
  const envPassword = initialAdminPassword();
  const username = readEnvOrFile('ADMIN_USERNAME') || 'admin';
  if (username.length > USERNAME_MAX) throw new Error(`ADMIN_USERNAME is longer than ${USERNAME_MAX} characters`);

  let password = envPassword.value;
  let generated = false;
  if (password && isKnownDefaultPassword(password)) {
    console.warn(`[auth] ${envPassword.name} is a public default value and is ignored.`);
    password = '';
  }
  if (!password) {
    password = generatePassword();
    generated = true;
  }

  const hash = bcrypt.hashSync(password, BCRYPT_COST);
  const created = db.transaction(() => {
    // Re-check inside the transaction: the recovery CLI may have created a user meanwhile
    if (db.prepare('SELECT COUNT(*) AS n FROM users').get().n > 0) return false;
    const result = db.prepare('INSERT INTO users (username, password_hash, is_admin, must_change_password) VALUES (?, ?, 1, 1)')
      .run(username, hash);
    // Assign any orphaned collections to the admin
    db.prepare('UPDATE collections SET user_id = ? WHERE user_id IS NULL').run(result.lastInsertRowid);
    return true;
  })();
  if (!created) return;

  if (generated) {
    printOneTimePassword('first start, admin account created', username, password);
  } else {
    console.log(`[auth] Admin "${username}" created with the password from ${envPassword.name}. A new password is required at first sign-in.`);
  }
}

// Runs once, at the first start of v1.1.1 on an existing database. Until v1.1.0 the env
// password was written over the admin account at every start, and the public default was
// admin123. A published password is replaced right away, because anyone could otherwise
// sign in with it first and take the account. An admin still on the env password must
// choose a new one at the next sign-in.
function secureLegacyAdminPasswords() {
  const envValues = [...new Set([readEnvOrFile('ADMIN_INITIAL_PASSWORD'), readEnvOrFile('ADMIN_PASSWORD')].filter(Boolean))];
  const admins = db.prepare('SELECT id, username, password_hash FROM users WHERE is_admin = 1').all();
  for (const admin of admins) {
    if (KNOWN_DEFAULT_PASSWORDS.some(pw => bcrypt.compareSync(pw, admin.password_hash))) {
      const oneTime = generatePassword();
      // Raising token_version also ends every session someone opened with the published password
      db.prepare('UPDATE users SET password_hash = ?, must_change_password = 1, token_version = token_version + 1 WHERE id = ?')
        .run(bcrypt.hashSync(oneTime, BCRYPT_COST), admin.id);
      printOneTimePassword(`admin "${admin.username}" used a published default password, which no longer works`, admin.username, oneTime);
    } else if (envValues.some(pw => bcrypt.compareSync(pw, admin.password_hash))) {
      db.prepare('UPDATE users SET must_change_password = 1 WHERE id = ?').run(admin.id);
      console.log(`[auth] Admin "${admin.username}" still uses the password from the environment. A new password is required at the next sign-in.`);
    }
  }
}

function bootstrap() {
  const userCount = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
  if (userCount === 0) {
    createFirstAdmin();
  } else {
    const envPassword = initialAdminPassword();
    if (envPassword.value) {
      console.log(`[auth] ${envPassword.name} is set but ignored: ${userCount} user(s) exist. It only applies to the very first start and can be removed.`);
    }
    if (db.pragma('user_version', { simple: true }) < 1) secureLegacyAdminPasswords();
  }
  // user_version 1: the one-time password check above has been done
  if (db.pragma('user_version', { simple: true }) < 1) db.pragma('user_version = 1');
}

bootstrap();

// Compared against for unknown usernames, so response time does not reveal which usernames exist
const DUMMY_HASH = bcrypt.hashSync(crypto.randomBytes(16).toString('hex'), BCRYPT_COST);

// ─── Auth Middleware ──────────────────────────────────────────────
// Error contract (the frontend relies on it):
//   401 + code  the session is dead; the client signs out
//   403 + code  signed in but not allowed (admin_required, password_change_required)
//   anything else is a normal error and never signs anyone out
function publicUser(user) {
  return {
    id: user.id,
    username: user.username,
    is_admin: Boolean(user.is_admin),
    must_change_password: Boolean(user.must_change_password),
  };
}

function issueToken(user) {
  return jwt.sign(
    { id: user.id, username: user.username, is_admin: Boolean(user.is_admin), tv: user.token_version },
    JWT_SECRET,
    { algorithm: 'HS256', expiresIn: TOKEN_LIFETIME }
  );
}

// Routes a user with must_change_password may still call
const PASSWORD_CHANGE_ROUTES = new Set(['/api/auth/verify', '/api/auth/change-password']);

function authenticateToken(req, res, next) {
  const match = /^Bearer\s+(\S+)$/i.exec(req.headers['authorization'] || '');
  if (!match) return sendError(res, 401, 'auth_required', 'Authentication required');

  let payload;
  try {
    payload = jwt.verify(match[1], JWT_SECRET, { algorithms: ['HS256'] });
  } catch (err) {
    if (err.name === 'TokenExpiredError') return sendError(res, 401, 'token_expired', 'Session expired');
    return sendError(res, 401, 'token_invalid', 'Invalid token');
  }

  // The database, not the token, decides who the user is and what they may do,
  // so a deleted or demoted user loses access immediately.
  const userId = toPositiveInt(payload && payload.id);
  const user = userId && db.prepare('SELECT id, username, is_admin, must_change_password, token_version FROM users WHERE id = ?').get(userId);
  if (!user) return sendError(res, 401, 'user_not_found', 'User no longer exists');
  if ((payload.tv ?? 0) !== user.token_version) return sendError(res, 401, 'token_revoked', 'Session ended, please sign in again');

  req.user = publicUser(user);
  if (req.user.must_change_password && !PASSWORD_CHANGE_ROUTES.has(req.path)) {
    return sendError(res, 403, 'password_change_required', 'Choose a new password first');
  }
  next();
}

function requireAdmin(req, res, next) {
  if (!req.user.is_admin) return sendError(res, 403, 'admin_required', 'Admin access required');
  next();
}

// Helper: check if user owns a collection
function ownsCollection(collectionId, userId) {
  return db.prepare('SELECT id FROM collections WHERE id = ? AND user_id = ?').get(collectionId, userId);
}

// Helper: check if user owns a section (via collection)
function ownsSection(sectionId, userId) {
  return db.prepare(`
    SELECT s.id FROM sections s
    JOIN collections c ON s.collection_id = c.id
    WHERE s.id = ? AND c.user_id = ?
  `).get(sectionId, userId);
}

// Helper: check if user owns a link (via section → collection)
function ownsLink(linkId, userId) {
  return db.prepare(`
    SELECT l.id FROM links l
    JOIN sections s ON l.section_id = s.id
    JOIN collections c ON s.collection_id = c.id
    WHERE l.id = ? AND c.user_id = ?
  `).get(linkId, userId);
}

// ─── Authentication ──────────────────────────────────────────────
app.post('/api/auth/login', ah(async (req, res) => {
  const { username, password } = req.body || {};
  if (!isNonEmptyString(username, 1024) || typeof password !== 'string' || password === '' || password.length > 1024) {
    return sendError(res, 400, 'credentials_required', 'Username and password are required');
  }

  const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
  const match = await bcrypt.compare(password, user ? user.password_hash : DUMMY_HASH);
  if (!user || !match) return sendError(res, 401, 'invalid_credentials', 'Invalid credentials');

  res.json({ token: issueToken(user), user: publicUser(user) });
}));

app.get('/api/auth/verify', authenticateToken, (req, res) => {
  res.json({ user: req.user });
});

app.post('/api/auth/change-password', authenticateToken, ah(async (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  if (typeof currentPassword !== 'string' || currentPassword === '' || currentPassword.length > 1024 || typeof newPassword !== 'string' || newPassword === '') {
    return sendError(res, 400, 'password_required', 'Current and new password are required');
  }
  const policy = checkPasswordPolicy(newPassword, req.user.username);
  if (policy) return sendError(res, 400, policy.code, policy.error);

  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  if (!await bcrypt.compare(currentPassword, user.password_hash)) {
    // 400, not 401: a typo must not sign the user out
    return sendError(res, 400, 'current_password_incorrect', 'Current password is incorrect');
  }
  if (await bcrypt.compare(newPassword, user.password_hash)) {
    return sendError(res, 400, 'password_reused', 'The new password must differ from the current one');
  }

  const hash = await bcrypt.hash(newPassword, BCRYPT_COST);
  // Raising token_version signs out every other device; this one gets a fresh token below
  db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0, token_version = token_version + 1 WHERE id = ?')
    .run(hash, user.id);
  const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
  res.json({ success: true, token: issueToken(updated), user: publicUser(updated) });
}));

// ─── User Preferences ────────────────────────────────────────────
app.get('/api/auth/preferences', authenticateToken, (req, res) => {
  const user = db.prepare('SELECT preferences FROM users WHERE id = ?').get(req.user.id);
  res.json(JSON.parse(user?.preferences || '{}'));
});

app.put('/api/auth/preferences', authenticateToken, (req, res) => {
  const { accentColor, backgroundImage, backgroundDim } = req.body;
  if (accentColor !== null && accentColor !== undefined) {
    if (!/^#[0-9a-fA-F]{6}$/.test(accentColor)) {
      return res.status(400).json({ error: 'Invalid accent color, expected #rrggbb' });
    }
  }
  const user = db.prepare('SELECT preferences FROM users WHERE id = ?').get(req.user.id);
  const prefs = JSON.parse(user?.preferences || '{}');
  if (accentColor) {
    prefs.accentColor = accentColor;
  } else if (accentColor === null) {
    delete prefs.accentColor;
  }
  if (backgroundImage) {
    prefs.backgroundImage = backgroundImage;
  } else if (backgroundImage === null) {
    delete prefs.backgroundImage;
  }
  if (backgroundDim !== undefined) {
    prefs.backgroundDim = backgroundDim !== false;
  }
  db.prepare('UPDATE users SET preferences = ? WHERE id = ?').run(JSON.stringify(prefs), req.user.id);
  res.json(prefs);
});

// ─── Admin: User Management ─────────────────────────────────────
const USER_COLUMNS = 'id, username, is_admin, must_change_password, created_at';

app.get('/api/admin/users', authenticateToken, requireAdmin, (req, res) => {
  const users = db.prepare(`SELECT ${USER_COLUMNS} FROM users ORDER BY created_at`).all();
  res.json(users);
});

app.post('/api/admin/users', authenticateToken, requireAdmin, ah(async (req, res) => {
  const { username, password, is_admin, must_change_password } = req.body || {};
  if (!isNonEmptyString(username, USERNAME_MAX)) return sendError(res, 400, 'invalid_username', `Username is required (max ${USERNAME_MAX} characters)`);
  if (!isOptionalBool(is_admin) || !isOptionalBool(must_change_password)) return sendError(res, 400, 'invalid_input', 'Invalid input');
  const policy = checkPasswordPolicy(password, username);
  if (policy) return sendError(res, 400, policy.code, policy.error);

  const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
  if (existing) return sendError(res, 409, 'username_taken', 'Username already exists');

  const hash = await bcrypt.hash(password, BCRYPT_COST);
  // The admin picks a temporary password; by default the user chooses their own at first sign-in
  const result = db.prepare('INSERT INTO users (username, password_hash, is_admin, must_change_password) VALUES (?, ?, ?, ?)')
    .run(username, hash, is_admin ? 1 : 0, must_change_password === false ? 0 : 1);

  const user = db.prepare(`SELECT ${USER_COLUMNS} FROM users WHERE id = ?`).get(result.lastInsertRowid);
  res.status(201).json(user);
}));

app.put('/api/admin/users/:id', authenticateToken, requireAdmin, ah(async (req, res) => {
  const userId = toPositiveInt(req.params.id);
  if (!userId) return sendError(res, 404, 'user_not_found', 'User not found');
  const { username, password, is_admin } = req.body || {};

  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  if (!user) return sendError(res, 404, 'user_not_found', 'User not found');

  // Validate everything before writing anything, so an update never half-applies.
  // The limit applies to a new name only, so older long names can still be edited.
  if (username !== undefined && username !== user.username && !isNonEmptyString(username, USERNAME_MAX)) {
    return sendError(res, 400, 'invalid_username', `Username is required (max ${USERNAME_MAX} characters)`);
  }
  if (!isOptionalBool(is_admin)) return sendError(res, 400, 'invalid_input', 'Invalid input');
  if (password !== undefined && password !== null && typeof password !== 'string') return sendError(res, 400, 'invalid_input', 'Invalid input');

  if (userId === req.user.id && is_admin === false) {
    return sendError(res, 400, 'cannot_demote_self', 'Cannot remove your own admin privileges');
  }
  if (password && userId === req.user.id) {
    return sendError(res, 400, 'use_change_password', 'Use Change password for your own account');
  }
  if (password) {
    const policy = checkPasswordPolicy(password, username || user.username);
    if (policy) return sendError(res, 400, policy.code, policy.error);
  }
  if (username && username !== user.username) {
    const dup = db.prepare('SELECT id FROM users WHERE username = ? AND id != ?').get(username, userId);
    if (dup) return sendError(res, 409, 'username_taken', 'Username already exists');
  }

  const hash = password ? await bcrypt.hash(password, BCRYPT_COST) : null;

  db.transaction(() => {
    if (username && username !== user.username) {
      db.prepare('UPDATE users SET username = ? WHERE id = ?').run(username, userId);
    }
    if (hash) {
      // A password set by an admin is temporary, and it signs the user out everywhere
      db.prepare('UPDATE users SET password_hash = ?, must_change_password = 1, token_version = token_version + 1 WHERE id = ?')
        .run(hash, userId);
    }
    if (typeof is_admin === 'boolean') {
      db.prepare('UPDATE users SET is_admin = ? WHERE id = ?').run(is_admin ? 1 : 0, userId);
    }
  })();

  const updated = db.prepare(`SELECT ${USER_COLUMNS} FROM users WHERE id = ?`).get(userId);
  res.json(updated);
}));

app.delete('/api/admin/users/:id', authenticateToken, requireAdmin, (req, res) => {
  const userId = toPositiveInt(req.params.id);
  if (!userId) return sendError(res, 404, 'user_not_found', 'User not found');

  if (userId === req.user.id) return sendError(res, 400, 'cannot_delete_self', 'Cannot delete your own account');

  const user = db.prepare('SELECT is_admin FROM users WHERE id = ?').get(userId);
  if (!user) return sendError(res, 404, 'user_not_found', 'User not found');

  if (user.is_admin) {
    const adminCount = db.prepare('SELECT COUNT(*) as count FROM users WHERE is_admin = 1').get();
    if (adminCount.count <= 1) return sendError(res, 409, 'last_admin', 'Cannot delete the last admin');
  }

  db.prepare('DELETE FROM users WHERE id = ?').run(userId);
  res.json({ deleted: true });
});

// ─── Collections ──────────────────────────────────────────────────
app.get('/api/collections', authenticateToken, (req, res) => {
  const collections = db.prepare('SELECT * FROM collections WHERE user_id = ? ORDER BY sort_order, id').all(req.user.id);
  res.json(collections);
});

app.post('/api/collections', authenticateToken, (req, res) => {
  const { name, icon } = req.body || {};
  if (!isNonEmptyString(name, NAME_MAX)) return sendError(res, 400, 'invalid_name', 'name is required');
  if (!isOptionalString(icon, NAME_MAX)) return sendError(res, 400, 'invalid_input', 'Invalid input');

  const maxOrder = db.prepare('SELECT COALESCE(MAX(sort_order), -1) + 1 AS next FROM collections WHERE user_id = ?').get(req.user.id);
  const result = db.prepare('INSERT INTO collections (name, icon, sort_order, user_id) VALUES (?, ?, ?, ?)')
    .run(name, icon || null, maxOrder.next, req.user.id);
  const collection = db.prepare('SELECT * FROM collections WHERE id = ?').get(result.lastInsertRowid);
  res.status(201).json(collection);
});

app.put('/api/collections/:id', authenticateToken, (req, res) => {
  if (!ownsCollection(req.params.id, req.user.id)) return res.status(404).json({ error: 'Not found' });

  const { name, icon, sort_order } = req.body || {};
  if ((name !== undefined && name !== null && !isNonEmptyString(name, NAME_MAX)) || !isOptionalString(icon, NAME_MAX) || !isOptionalInt(sort_order)) {
    return sendError(res, 400, 'invalid_input', 'Invalid input');
  }
  db.prepare('UPDATE collections SET name = COALESCE(?, name), icon = COALESCE(?, icon), sort_order = COALESCE(?, sort_order) WHERE id = ?')
    .run(name, icon, sort_order, req.params.id);
  const collection = db.prepare('SELECT * FROM collections WHERE id = ?').get(req.params.id);
  res.json(collection);
});

app.delete('/api/collections/:id', authenticateToken, (req, res) => {
  const result = db.prepare('DELETE FROM collections WHERE id = ? AND user_id = ?').run(req.params.id, req.user.id);
  if (result.changes === 0) return res.status(404).json({ error: 'Not found' });
  res.json({ deleted: true });
});

// ─── Sections ─────────────────────────────────────────────────────
app.get('/api/collections/:collectionId/sections', authenticateToken, (req, res) => {
  if (!ownsCollection(req.params.collectionId, req.user.id)) return res.status(404).json({ error: 'Not found' });

  const sections = db.prepare('SELECT * FROM sections WHERE collection_id = ? ORDER BY sort_order, id').all(req.params.collectionId);
  res.json(sections);
});

app.post('/api/collections/:collectionId/sections', authenticateToken, (req, res) => {
  if (!ownsCollection(req.params.collectionId, req.user.id)) return res.status(404).json({ error: 'Not found' });

  const { name } = req.body || {};
  if (!isNonEmptyString(name, NAME_MAX)) return sendError(res, 400, 'invalid_name', 'name is required');

  const maxOrder = db.prepare('SELECT COALESCE(MAX(sort_order), -1) + 1 AS next FROM sections WHERE collection_id = ?').get(req.params.collectionId);
  const result = db.prepare('INSERT INTO sections (collection_id, name, sort_order) VALUES (?, ?, ?)').run(req.params.collectionId, name, maxOrder.next);
  const section = db.prepare('SELECT * FROM sections WHERE id = ?').get(result.lastInsertRowid);
  res.status(201).json(section);
});

app.put('/api/sections/:id', authenticateToken, (req, res) => {
  if (!ownsSection(req.params.id, req.user.id)) return res.status(404).json({ error: 'Not found' });

  const { name, sort_order } = req.body || {};
  if ((name !== undefined && name !== null && !isNonEmptyString(name, NAME_MAX)) || !isOptionalInt(sort_order)) {
    return sendError(res, 400, 'invalid_input', 'Invalid input');
  }
  db.prepare('UPDATE sections SET name = COALESCE(?, name), sort_order = COALESCE(?, sort_order) WHERE id = ?')
    .run(name, sort_order, req.params.id);
  const section = db.prepare('SELECT * FROM sections WHERE id = ?').get(req.params.id);
  res.json(section);
});

app.delete('/api/sections/:id', authenticateToken, (req, res) => {
  if (!ownsSection(req.params.id, req.user.id)) return res.status(404).json({ error: 'Not found' });

  db.prepare('DELETE FROM sections WHERE id = ?').run(req.params.id);
  res.json({ deleted: true });
});

app.put('/api/collections/:collectionId/sections/reorder', authenticateToken, (req, res) => {
  if (!ownsCollection(req.params.collectionId, req.user.id)) return res.status(404).json({ error: 'Not found' });

  const { order } = req.body || {};
  if (!Array.isArray(order) || !order.every(id => toPositiveInt(id))) {
    return sendError(res, 400, 'invalid_order', 'order must be an array of ids');
  }

  const update = db.prepare('UPDATE sections SET sort_order = ? WHERE id = ? AND collection_id = ?');
  db.transaction(() => {
    order.forEach((id, index) => update.run(index, id, req.params.collectionId));
  })();
  res.json({ ok: true });
});

// ─── Favicon Helper ──────────────────────────────────────────────
function isPrivateHostname(hostname) {
  if (hostname === 'localhost') return true;
  const m = hostname.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (m) {
    const [a, b] = [+m[1], +m[2]];
    return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  return false;
}

async function fetchFavicon(siteUrl) {
  try {
    const parsed = new URL(siteUrl);
    const { hostname } = parsed;
    const local = isPrivateHostname(hostname);

    // Try to extract the real favicon URL from the page HTML (all sites)
    try {
      const controller = new AbortController();
      setTimeout(() => controller.abort(), local ? 2000 : 5000);
      const res = await fetch(siteUrl, {
        signal: controller.signal,
        headers: { 'User-Agent': 'CtrlTab/1.0' },
        redirect: 'follow',
      });
      if (res.ok) {
        const html = await res.text();
        const base = res.url || siteUrl;
        // Check icon types in order of preference (apple-touch-icon is highest quality)
        const patterns = [
          /<link[^>]+rel=["'][^"']*apple-touch-icon(?:-precomposed)?[^"']*["'][^>]+href=["']([^"']+)["'][^>]*/i,
          /<link[^>]+href=["']([^"']+)["'][^>]+rel=["'][^"']*apple-touch-icon(?:-precomposed)?[^"']*["'][^>]*/i,
          /<link[^>]+rel=["'](?:shortcut )?icon["'][^>]+href=["']([^"']+)["'][^>]*/i,
          /<link[^>]+href=["']([^"']+)["'][^>]+rel=["'](?:shortcut )?icon["'][^>]*/i,
          /<link[^>]+rel=["']icon["'][^>]+href=["']([^"']+)["'][^>]*/i,
          /<link[^>]+href=["']([^"']+)["'][^>]+rel=["']icon["'][^>]*/i,
        ];
        for (const pat of patterns) {
          const m = html.match(pat);
          if (m && m[1]) return new URL(m[1], base).href;
        }
      }
    } catch { /* unreachable host */ }

    // Local apps the server can't reach: browser handles fallback
    if (local) return null;

    // Public sites: fall back to Google's favicon service
    return `https://www.google.com/s2/favicons?domain=${hostname}&sz=64`;
  } catch {
    return null;
  }
}

// ─── Background Upload ────────────────────────────────────────────
app.post('/api/upload/background', authenticateToken, (req, res, next) => {
  uploadBg.single('background')(req, res, (err) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'File too large (max 5 MB)' });
      if (err.message === 'INVALID_TYPE') return res.status(400).json({ error: 'Invalid file type. Use JPG, PNG, BMP, or GIF.' });
      return res.status(400).json({ error: err.message || 'Upload failed' });
    }
    if (!req.file) return res.status(400).json({ error: 'No valid file uploaded. Use JPG, PNG, BMP, or GIF (max 5 MB).' });
    res.json({ url: `/api/uploads/${req.file.filename}` });
  });
});

// ─── Icon Upload ──────────────────────────────────────────────────
app.post('/api/upload/icon', authenticateToken, (req, res, next) => {
  upload.single('icon')(req, res, (err) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({ error: 'File too large (max 2 MB)' });
      }
      if (err.message === 'INVALID_TYPE') {
        return res.status(400).json({ error: 'Invalid file type. Use PNG, SVG, or ICO.' });
      }
      return res.status(400).json({ error: err.message || 'Upload failed' });
    }
    if (!req.file) return res.status(400).json({ error: 'No valid file uploaded. Use PNG, SVG, or ICO (max 2 MB).' });
    const url = `/api/uploads/${req.file.filename}`;
    res.json({ url });
  });
});

// ─── Links ────────────────────────────────────────────────────────
app.get('/api/sections/:sectionId/links', authenticateToken, (req, res) => {
  if (!ownsSection(req.params.sectionId, req.user.id)) return res.status(404).json({ error: 'Not found' });

  const links = db.prepare('SELECT * FROM links WHERE section_id = ? ORDER BY sort_order, id').all(req.params.sectionId);
  res.json(links);
});

app.post('/api/sections/:sectionId/links', authenticateToken, ah(async (req, res) => {
  if (!ownsSection(req.params.sectionId, req.user.id)) return res.status(404).json({ error: 'Not found' });

  const { title, url, favicon } = req.body || {};
  if (!isNonEmptyString(title) || !isNonEmptyString(url)) return sendError(res, 400, 'invalid_input', 'title and url are required');
  if (!isOptionalString(favicon)) return sendError(res, 400, 'invalid_input', 'Invalid input');

  const faviconUrl = favicon || await fetchFavicon(url);
  const maxOrder = db.prepare('SELECT COALESCE(MAX(sort_order), -1) + 1 AS next FROM links WHERE section_id = ?').get(req.params.sectionId);
  const result = db.prepare('INSERT INTO links (section_id, title, url, favicon, sort_order) VALUES (?, ?, ?, ?, ?)').run(req.params.sectionId, title, url, faviconUrl, maxOrder.next);
  const link = db.prepare('SELECT * FROM links WHERE id = ?').get(result.lastInsertRowid);
  res.status(201).json(link);
}));

app.put('/api/links/:id', authenticateToken, ah(async (req, res) => {
  if (!ownsLink(req.params.id, req.user.id)) return res.status(404).json({ error: 'Not found' });

  const { title, url, favicon, sort_order, section_id } = req.body || {};
  if ((title !== undefined && title !== null && !isNonEmptyString(title)) ||
      (url !== undefined && url !== null && !isNonEmptyString(url)) ||
      !isOptionalString(favicon) || !isOptionalInt(sort_order)) {
    return sendError(res, 400, 'invalid_input', 'Invalid input');
  }

  let targetSectionId = null;
  if (section_id !== undefined && section_id !== null) {
    targetSectionId = toPositiveInt(section_id);
    if (!targetSectionId) return sendError(res, 400, 'invalid_section_id', 'section_id must be a positive integer');
    // 404, not 403: the section was probably deleted in another tab, and a 403 used to sign the user out
    if (!ownsSection(targetSectionId, req.user.id)) return sendError(res, 404, 'section_not_found', 'Section not found');
  }

  // Non-empty favicon string → custom uploaded icon, keep as-is
  // Empty string, or a URL without a favicon → re-fetch for the (new) URL
  // Neither (e.g. a move to another section) → keep the stored favicon
  let newFavicon = null;
  if (favicon) {
    newFavicon = favicon;
  } else if (favicon === '' || url) {
    const existing = db.prepare('SELECT url FROM links WHERE id = ?').get(req.params.id);
    newFavicon = await fetchFavicon(url || existing?.url);
  }

  db.prepare('UPDATE links SET title = COALESCE(?, title), url = COALESCE(?, url), favicon = COALESCE(?, favicon), sort_order = COALESCE(?, sort_order), section_id = COALESCE(?, section_id) WHERE id = ?')
    .run(title ?? null, url ?? null, newFavicon, sort_order ?? null, targetSectionId, req.params.id);
  const link = db.prepare('SELECT * FROM links WHERE id = ?').get(req.params.id);
  if (!link) return sendError(res, 404, 'not_found', 'Not found');
  res.json(link);
}));

app.delete('/api/links/:id', authenticateToken, (req, res) => {
  if (!ownsLink(req.params.id, req.user.id)) return res.status(404).json({ error: 'Not found' });

  db.prepare('DELETE FROM links WHERE id = ?').run(req.params.id);
  res.json({ deleted: true });
});

app.put('/api/sections/:sectionId/links/reorder', authenticateToken, (req, res) => {
  if (!ownsSection(req.params.sectionId, req.user.id)) return res.status(404).json({ error: 'Not found' });

  const { order } = req.body || {};
  if (!Array.isArray(order) || !order.every(id => toPositiveInt(id))) {
    return sendError(res, 400, 'invalid_order', 'order must be an array of ids');
  }

  const update = db.prepare('UPDATE links SET sort_order = ? WHERE id = ? AND section_id = ?');
  db.transaction(() => {
    order.forEach((id, index) => update.run(index, id, req.params.sectionId));
  })();
  res.json({ ok: true });
});

// ─── Full dashboard endpoint ─────────────────────────────────────
app.get('/api/dashboard/:collectionId', authenticateToken, (req, res) => {
  const collection = db.prepare('SELECT * FROM collections WHERE id = ? AND user_id = ?').get(req.params.collectionId, req.user.id);
  if (!collection) return res.status(404).json({ error: 'Collection not found' });

  const sections = db.prepare('SELECT * FROM sections WHERE collection_id = ? ORDER BY sort_order, id').all(req.params.collectionId);

  const sectionsWithLinks = sections.map(section => ({
    ...section,
    links: db.prepare('SELECT * FROM links WHERE section_id = ? ORDER BY sort_order, id').all(section.id)
  }));

  res.json({
    ...collection,
    sections: sectionsWithLinks
  });
});

// ─── Search ───────────────────────────────────────────────────────
app.get('/api/search', authenticateToken, (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 200) : '';
  if (q.length < 2) return res.json([]);

  const pattern = `%${q}%`;
  const results = db.prepare(`
    SELECT
      l.id, l.title, l.url, l.favicon, l.section_id,
      s.name  AS section_name,
      c.id    AS collection_id,
      c.name  AS collection_name
    FROM links l
    JOIN sections s ON l.section_id = s.id
    JOIN collections c ON s.collection_id = c.id
    WHERE c.user_id = ?
      AND (l.title LIKE ? COLLATE NOCASE OR l.url LIKE ? COLLATE NOCASE)
    ORDER BY c.sort_order, c.id, s.sort_order, s.id, l.sort_order, l.id
    LIMIT 200
  `).all(req.user.id, pattern, pattern);

  res.json(results);
});

// ─── Linkwarden Import ────────────────────────────────────────────
app.post('/api/import/linkwarden', authenticateToken, (req, res, next) => {
  uploadJson.single('file')(req, res, (err) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'File too large (max 10 MB)' });
      if (err.message === 'INVALID_TYPE') return res.status(400).json({ error: 'Only JSON files are supported.' });
      return res.status(400).json({ error: err.message || 'Upload failed' });
    }
    if (!req.file) return res.status(400).json({ error: 'No file uploaded.' });

    let data;
    try {
      data = JSON.parse(req.file.buffer.toString('utf8'));
    } catch {
      return res.status(400).json({ error: 'Invalid JSON file.' });
    }

    if (!Array.isArray(data?.collections)) {
      return res.status(400).json({ error: 'Invalid Linkwarden export format.' });
    }

    const importAll = db.transaction(() => {
      const counts = { collections: 0, sections: 0, links: 0 };
      const maxSort = db.prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM collections WHERE user_id = ?');

      for (const col of data.collections) {
        if (!col.name || !Array.isArray(col.links)) continue;

        const sortOrder = maxSort.get(req.user.id).m + 1;
        const newCol = db.prepare(
          'INSERT INTO collections (name, sort_order, user_id) VALUES (?, ?, ?)'
        ).run(col.name.slice(0, 255), sortOrder, req.user.id);
        counts.collections++;

        const newSec = db.prepare(
          'INSERT INTO sections (collection_id, name, sort_order) VALUES (?, ?, ?)'
        ).run(newCol.lastInsertRowid, 'Links', 0);
        counts.sections++;

        for (let i = 0; i < col.links.length; i++) {
          const link = col.links[i];
          if (!link.url) continue;
          db.prepare(
            'INSERT INTO links (section_id, title, url, favicon, sort_order) VALUES (?, ?, ?, ?, ?)'
          ).run(newSec.lastInsertRowid, (link.name || link.url).slice(0, 2048), link.url.slice(0, 2048), null, i);
          counts.links++;
        }
      }
      return counts;
    });

    try {
      const result = importAll();
      res.json({ imported: result });
    } catch (err) {
      console.error('Import error:', err);
      res.status(500).json({ error: 'Import failed: ' + err.message });
    }
  });
});

// ─── Export ───────────────────────────────────────────────────────
app.get('/api/export', authenticateToken, (req, res) => {
  const collections = db.prepare(
    'SELECT id, name, icon FROM collections WHERE user_id = ? ORDER BY sort_order'
  ).all(req.user.id);

  const result = collections.map(col => {
    const sections = db.prepare(
      'SELECT id, name FROM sections WHERE collection_id = ? ORDER BY sort_order'
    ).all(col.id);
    return {
      name: col.name,
      icon: col.icon,
      sections: sections.map(sec => {
        const links = db.prepare(
          'SELECT title, url, favicon FROM links WHERE section_id = ? ORDER BY sort_order'
        ).all(sec.id);
        return {
          name: sec.name,
          links: links.map(l => ({
            title: l.title,
            url: l.url,
            favicon: l.favicon && !l.favicon.startsWith('/api/uploads/') ? l.favicon : null
          }))
        };
      })
    };
  });

  const date = new Date().toISOString().split('T')[0];
  res.setHeader('Content-Disposition', `attachment; filename="ctrltab-backup-${date}.json"`);
  res.setHeader('Content-Type', 'application/json');
  res.json({ version: '1.0', exported_at: new Date().toISOString(), collections: result });
});

// ─── ctrlTAB backup import ────────────────────────────────────────
app.post('/api/import/ctrltab', authenticateToken, (req, res) => {
  uploadJson.single('file')(req, res, (err) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'File too large (max 10 MB)' });
      if (err.message === 'INVALID_TYPE') return res.status(400).json({ error: 'Only JSON files are supported.' });
      return res.status(400).json({ error: err.message || 'Upload failed' });
    }
    if (!req.file) return res.status(400).json({ error: 'No file uploaded.' });

    let data;
    try {
      data = JSON.parse(req.file.buffer.toString('utf8'));
    } catch {
      return res.status(400).json({ error: 'Invalid JSON file.' });
    }

    if (data?.version !== '1.0' || !Array.isArray(data?.collections)) {
      return res.status(400).json({ error: 'Invalid ctrlTAB backup format.' });
    }

    const importAll = db.transaction(() => {
      const counts = { collections: 0, links: 0 };
      const maxSort = db.prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM collections WHERE user_id = ?');
      const insertCol  = db.prepare('INSERT INTO collections (name, icon, sort_order, user_id) VALUES (?, ?, ?, ?)');
      const insertSec  = db.prepare('INSERT INTO sections (collection_id, name, sort_order) VALUES (?, ?, ?)');
      const insertLink = db.prepare('INSERT INTO links (section_id, title, url, favicon, sort_order) VALUES (?, ?, ?, ?, ?)');

      for (const col of data.collections) {
        if (!col.name || !Array.isArray(col.sections)) continue;
        const sortOrder = maxSort.get(req.user.id).m + 1;
        const newCol = insertCol.run(String(col.name).slice(0, 255), col.icon ? String(col.icon).slice(0, 255) : null, sortOrder, req.user.id);
        counts.collections++;

        for (let si = 0; si < col.sections.length; si++) {
          const sec = col.sections[si];
          if (!sec.name || !Array.isArray(sec.links)) continue;
          const newSec = insertSec.run(newCol.lastInsertRowid, String(sec.name).slice(0, 255), si);

          for (let li = 0; li < sec.links.length; li++) {
            const link = sec.links[li];
            if (!link.url) continue;
            const favicon = link.favicon && !String(link.favicon).startsWith('/api/uploads/') ? String(link.favicon).slice(0, 2048) : null;
            insertLink.run(newSec.lastInsertRowid, (link.title || link.url).slice(0, 2048), link.url.slice(0, 2048), favicon, li);
            counts.links++;
          }
        }
      }
      return counts;
    });

    try {
      res.json({ imported: importAll() });
    } catch (err) {
      console.error('ctrlTAB import error:', err);
      res.status(500).json({ error: 'Import failed: ' + err.message });
    }
  });
});

// ─── Browser bookmarks import ─────────────────────────────────────
function parseNetscapeBookmarks(html) {
  const collections = [];
  let dlDepth = 0;
  let col = null;
  let sec = null;

  function unescape(str) {
    return str
      .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&apos;/g, "'");
  }

  for (const rawLine of html.split('\n')) {
    const l = rawLine.trim();
    if (/<DL/i.test(l))  { dlDepth++; continue; }
    if (/<\/DL/i.test(l)) {
      dlDepth--;
      if (dlDepth === 1) sec = null;
      if (dlDepth === 0) { col = null; sec = null; }
      continue;
    }

    const h3 = l.match(/<H3[^>]*>([^<]+)<\/H3>/i);
    if (h3) {
      const name = unescape(h3[1].trim());
      if (dlDepth === 1) {
        col = { name, sections: [] };
        collections.push(col);
        sec = null;
      } else if (dlDepth === 2 && col) {
        sec = { name, links: [] };
        col.sections.push(sec);
      }
      continue;
    }

    const a = l.match(/<A\s[^>]*HREF="([^"]*)"[^>]*>([^<]*)<\/A>/i);
    if (a && col) {
      if (!sec) {
        sec = { name: 'Links', links: [] };
        col.sections.push(sec);
      }
      sec.links.push({ title: unescape(a[2].trim()) || a[1], url: a[1] });
    }
  }
  return collections;
}

app.post('/api/import/bookmarks', authenticateToken, (req, res) => {
  uploadHtml.single('file')(req, res, (err) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'File too large (max 10 MB)' });
      if (err.message === 'INVALID_TYPE') return res.status(400).json({ error: 'Only HTML files are supported.' });
      return res.status(400).json({ error: err.message || 'Upload failed' });
    }
    if (!req.file) return res.status(400).json({ error: 'No file uploaded.' });

    const html = req.file.buffer.toString('utf8');
    if (!html.includes('NETSCAPE-Bookmark-file')) {
      return res.status(400).json({ error: 'Invalid bookmark file. Export your bookmarks as HTML from your browser.' });
    }

    let parsed;
    try { parsed = parseNetscapeBookmarks(html); }
    catch { return res.status(400).json({ error: 'Failed to parse bookmark file.' }); }

    if (!parsed.length) {
      return res.status(400).json({ error: 'No bookmarks found in file.' });
    }

    const importAll = db.transaction(() => {
      const counts = { collections: 0, links: 0 };
      const maxSort = db.prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM collections WHERE user_id = ?');
      const insertCol  = db.prepare('INSERT INTO collections (name, sort_order, user_id) VALUES (?, ?, ?)');
      const insertSec  = db.prepare('INSERT INTO sections (collection_id, name, sort_order) VALUES (?, ?, ?)');
      const insertLink = db.prepare('INSERT INTO links (section_id, title, url, sort_order) VALUES (?, ?, ?, ?)');

      for (const col of parsed) {
        const validSections = col.sections.filter(s => s.links.some(l => l.url.startsWith('http')));
        if (!validSections.length) continue;

        const sortOrder = maxSort.get(req.user.id).m + 1;
        const newCol = insertCol.run(col.name.slice(0, 255), sortOrder, req.user.id);
        counts.collections++;

        for (let si = 0; si < validSections.length; si++) {
          const sec = validSections[si];
          const newSec = insertSec.run(newCol.lastInsertRowid, sec.name.slice(0, 255), si);
          let li = 0;
          for (const link of sec.links) {
            if (!link.url.startsWith('http')) continue;
            insertLink.run(newSec.lastInsertRowid, link.title.slice(0, 2048), link.url.slice(0, 2048), li++);
            counts.links++;
          }
        }
      }
      return counts;
    });

    try {
      res.json({ imported: importAll() });
    } catch (err) {
      console.error('Bookmarks import error:', err);
      res.status(500).json({ error: 'Import failed: ' + err.message });
    }
  });
});

// ─── Health check ─────────────────────────────────────────────────
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Unknown API routes get JSON, not Express's HTML page
app.use('/api', (req, res) => sendError(res, 404, 'not_found', 'Not found'));

// Last resort: every error becomes a JSON answer instead of a crash or an HTML stack trace
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err.type === 'entity.parse.failed') return sendError(res, 400, 'invalid_json', 'Request body is not valid JSON');
  if (err.type === 'entity.too.large') return sendError(res, 413, 'payload_too_large', 'Request body too large');
  // Other client errors raised by Express or body-parser (bad URL encoding, unsupported charset, aborted body)
  const status = err.status || err.statusCode;
  if (status >= 400 && status < 500) return sendError(res, status, 'bad_request', err.expose && err.message ? err.message : 'Bad request');
  console.error(`Error in ${req.method} ${req.path}:`, err);
  sendError(res, 500, 'internal_error', 'Internal server error');
});

// A promise that slips past the handlers above is logged instead of killing the process
process.on('unhandledRejection', err => console.error('Unhandled rejection:', err));

// ─── Start ────────────────────────────────────────────────────────
const server = app.listen(PORT, '0.0.0.0', () => {
  console.log(`ctrltab API running on port ${PORT}`);
});

// Stop quickly and cleanly on `docker stop`: finish open requests, close the database
function shutdown(signal) {
  console.log(`${signal} received, shutting down`);
  server.close(() => {
    db.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
