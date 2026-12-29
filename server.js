const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const multer = require('multer');
const QRCode = require('qrcode');

const { initDatabase } = require('./src/db');
const {
  checkApplicationCompleteness,
  computeRenewalMetrics,
  isSlipValid,
  getEffectiveApplicationStatus,
  generateReferenceCode,
  generateVerificationToken,
  toCsvCell,
  getManilaToday
} = require('./src/rules');

const QUEUE_STATUSES = ['Submitted', 'For Revision', 'Pre-Screened', 'Expired'];
const ALLOWED_MIME_TYPES = new Set(['application/pdf', 'image/jpeg', 'image/png', 'text/plain']);

function getBaseUrl(req) {
  if (process.env.PUBLIC_BASE_URL) {
    return process.env.PUBLIC_BASE_URL.replace(/\/+$/, '');
  }
  const proto = req.get('x-forwarded-proto') || req.protocol || 'http';
  const host = req.get('x-forwarded-host') || req.get('host');
  return `${proto}://${host}`;
}

function getActivePenaltyRule(db, referenceDate = getManilaToday()) {
  const row = db
    .prepare(
      `SELECT * FROM penalty_rules
       WHERE effective_from <= ?
       ORDER BY effective_from DESC, rule_id DESC
       LIMIT 1`
    )
    .get(referenceDate);
  if (row) return row;
  return (
    db.prepare('SELECT * FROM penalty_rules ORDER BY rule_id DESC LIMIT 1').get() || {
      rule_id: 0,
      surcharge_rate: 0.25,
      effective_from: referenceDate,
      notes: 'Default 25% monthly overdue surcharge'
    }
  );
}

function getCategoryItems(db, categoryId) {
  return db
    .prepare('SELECT item_id, category_id, description, is_mandatory FROM requirement_items WHERE category_id = ? ORDER BY item_id ASC')
    .all(Number(categoryId));
}

function hydrateApplication(db, row, activePenaltyRule, referenceDate) {
  const items = getCategoryItems(db, row.category_id);
  const docs = db
    .prepare(
      `SELECT document_id, application_id, item_id, file_path, original_name, mime_type, is_provided, uploaded_at
       FROM submitted_documents
       WHERE application_id = ?
       ORDER BY item_id ASC`
    )
    .all(row.application_id);

  const docByItem = new Map(docs.map(d => [Number(d.item_id), d]));
  const checklist = items.map(it => {
    const doc = docByItem.get(Number(it.item_id));
    return {
      item_id: it.item_id,
      description: it.description,
      is_mandatory: Boolean(it.is_mandatory),
      is_provided: Boolean(doc && doc.is_provided),
      document_id: doc ? doc.document_id : null,
      original_name: doc ? doc.original_name : null,
      uploaded_at: doc ? doc.uploaded_at : null
    };
  });

  const completeness = checkApplicationCompleteness(items, docs);
  const metrics = computeRenewalMetrics({
    permitExpiryDate: row.permit_expiry,
    baseFee: row.base_fee,
    surchargeRate: activePenaltyRule.surcharge_rate,
    referenceDate
  });
  const effectiveStatus = getEffectiveApplicationStatus(row.status, row.permit_expiry, referenceDate);

  const slipRow = db
    .prepare('SELECT slip_id, verification_token, issued_at, valid_until FROM clearance_slips WHERE application_id = ?')
    .get(row.application_id);

  return {
    application_id: row.application_id,
    reference_code: row.reference_code,
    business_id: row.business_id,
    owner_user_id: row.owner_user_id,
    business_name: row.business_name,
    owner_name: row.owner_name,
    contact_no: row.contact_no,
    barangay: row.barangay,
    address: row.address,
    category_id: row.category_id,
    category_name: row.category_name,
    permit_expiry: row.permit_expiry,
    checklist,
    completeness_pct: completeness.completenessPct,
    matched_count: completeness.matchedCount,
    total_required: completeness.totalRequired,
    missing_items: completeness.missingItems,
    is_complete: completeness.isComplete,
    stored_status: row.status,
    status: effectiveStatus,
    remarks: row.remarks || '',
    reviewed_by_name: row.reviewed_by_name || null,
    reviewed_at: row.reviewed_at || null,
    submitted_at: row.submitted_at || null,
    created_at: row.created_at,
    compliance: metrics,
    clearance_slip: slipRow
      ? {
          slip_id: slipRow.slip_id,
          verification_token: slipRow.verification_token,
          issued_at: slipRow.issued_at,
          valid_until: slipRow.valid_until,
          is_valid: isSlipValid(effectiveStatus, slipRow.valid_until, referenceDate)
        }
      : null
  };
}

function createApp(options = {}) {
  const uploadDir = options.uploadDir || process.env.UPLOAD_DIR || path.join(__dirname, 'uploads');
  fs.mkdirSync(uploadDir, { recursive: true });
  const db = options.db || initDatabase(options.dbPath || process.env.DB_PATH, uploadDir);
  const app = express();

  const storage = multer.diskStorage({
    destination: (req, file, cb) => cb(null, uploadDir),
    filename: (req, file, cb) => {
      const ext = path.extname(file.originalname || '').toLowerCase().replace(/[^a-z0-9.]/g, '') || '.bin';
      cb(null, `${Date.now()}-${crypto.randomBytes(6).toString('hex')}${ext}`);
    }
  });

  const upload = multer({
    storage,
    limits: { fileSize: 5 * 1024 * 1024 },
    fileFilter: (req, file, cb) => {
      if (!ALLOWED_MIME_TYPES.has(file.mimetype)) {
        return cb(new Error('Only PDF, JPG, PNG, or TXT files are allowed.'));
      }
      return cb(null, true);
    }
  });

  app.set('trust proxy', 1);
  app.use(express.json());
  app.use(express.urlencoded({ extended: false }));
  app.use(
    session({
      secret: process.env.SESSION_SECRET || 'cabuyao-msme-clearance-dev-secret',
      resave: false,
      saveUninitialized: false,
      cookie: {
        httpOnly: true,
        sameSite: 'lax',
        maxAge: 1000 * 60 * 60 * 8
      }
    })
  );

  function requireAuth(req, res, next) {
    if (!req.session || !req.session.user) {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    return next();
  }

  function requireRole(...roles) {
    return (req, res, next) => {
      if (!req.session || !req.session.user) {
        return res.status(401).json({ error: 'Authentication required.' });
      }
      if (!roles.includes(req.session.user.role)) {
        return res.status(403).json({ error: 'Insufficient permissions for this action.' });
      }
      return next();
    };
  }

  const baseSelectSql = `
    SELECT
      a.*,
      b.owner_user_id,
      b.business_name,
      b.address,
      b.barangay,
      b.category_id,
      b.permit_expiry,
      u.full_name AS owner_name,
      u.contact_no,
      c.category_name,
      c.base_fee,
      rev.full_name AS reviewed_by_name
    FROM applications a
    JOIN businesses b ON a.business_id = b.business_id
    JOIN users u ON b.owner_user_id = u.user_id
    JOIN business_categories c ON b.category_id = c.category_id
    LEFT JOIN users rev ON a.reviewed_by = rev.user_id
  `;

  app.get('/api/health', (req, res) => {
    res.json({ ok: true, today: getManilaToday() });
  });

  // Auth (User.login, logout, register)
  app.get('/api/auth/me', (req, res) => {
    res.json({ user: req.session?.user || null });
  });

  app.post('/api/auth/login', (req, res) => {
    const { email, password } = req.body || {};
    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required.' });
    }
    const user = db.prepare('SELECT * FROM users WHERE LOWER(email) = LOWER(?)').get(String(email).trim());
    if (!user || !bcrypt.compareSync(String(password), user.password_hash)) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }
    req.session.user = {
      user_id: user.user_id,
      full_name: user.full_name,
      email: user.email,
      role: user.role,
      contact_no: user.contact_no,
      position: user.position,
      barangay: user.barangay
    };
    return res.json({ user: req.session.user });
  });

  app.post('/api/auth/register', (req, res) => {
    const { full_name, email, password, barangay, contact_no } = req.body || {};
    if (!full_name || !email || !password || !barangay) {
      return res.status(400).json({ error: 'Full name, email, password, and barangay are required.' });
    }
    if (String(password).length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters.' });
    }
    const existing = db.prepare('SELECT user_id FROM users WHERE LOWER(email) = LOWER(?)').get(String(email).trim());
    if (existing) {
      return res.status(409).json({ error: 'An account with that email already exists.' });
    }
    const result = db
      .prepare('INSERT INTO users (full_name, email, password_hash, role, contact_no, barangay) VALUES (?, ?, ?, ?, ?, ?)')
      .run(
        String(full_name).trim(),
        String(email).trim().toLowerCase(),
        bcrypt.hashSync(String(password), 10),
        'msme',
        String(contact_no || '').trim(),
        String(barangay).trim()
      );
    req.session.user = {
      user_id: Number(result.lastInsertRowid),
      full_name: String(full_name).trim(),
      email: String(email).trim().toLowerCase(),
      role: 'msme',
      contact_no: String(contact_no || '').trim(),
      position: '',
      barangay: String(barangay).trim()
    };
    return res.status(201).json({ user: req.session.user });
  });

  app.post('/api/auth/logout', (req, res) => {
    req.session.destroy(() => res.json({ ok: true }));
  });

  // BarangayAdmin: Manage Staff & Admin Accounts
  app.get('/api/users', requireRole('admin'), (req, res) => {
    const users = db
      .prepare(
        `SELECT user_id, full_name, email, role, contact_no, position, barangay, created_at
         FROM users
         WHERE role IN ('admin', 'staff')
         ORDER BY user_id DESC`
      )
      .all();
    res.json({ users });
  });

  app.post('/api/users', requireRole('admin'), (req, res) => {
    const { full_name, email, password, role, position, barangay, contact_no } = req.body || {};
    if (!full_name || !email || !password || !barangay) {
      return res.status(400).json({ error: 'Full name, email, password, and barangay are required.' });
    }
    if (!['staff', 'admin'].includes(role)) {
      return res.status(400).json({ error: 'Role must be staff or admin.' });
    }
    if (String(password).length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters.' });
    }
    const existing = db.prepare('SELECT user_id FROM users WHERE LOWER(email) = LOWER(?)').get(String(email).trim());
    if (existing) {
      return res.status(409).json({ error: 'An account with that email already exists.' });
    }
    const info = db
      .prepare(
        'INSERT INTO users (full_name, email, password_hash, role, contact_no, position, barangay) VALUES (?, ?, ?, ?, ?, ?, ?)'
      )
      .run(
        String(full_name).trim(),
        String(email).trim().toLowerCase(),
        bcrypt.hashSync(String(password), 10),
        role,
        String(contact_no || '').trim(),
        String(position || '').trim(),
        String(barangay).trim()
      );
    const created = db
      .prepare('SELECT user_id, full_name, email, role, contact_no, position, barangay, created_at FROM users WHERE user_id = ?')
      .get(Number(info.lastInsertRowid));
    return res.status(201).json({ user: created });
  });

  // Business Categories & RequirementItems (BarangayAdmin.manageChecklists)
  app.get('/api/categories', (req, res) => {
    const rows = db.prepare('SELECT * FROM business_categories WHERE is_active = 1 ORDER BY category_id ASC').all();
    res.json({
      categories: rows.map(r => ({
        category_id: r.category_id,
        category_name: r.category_name,
        base_fee: r.base_fee,
        requirement_items: getCategoryItems(db, r.category_id)
      }))
    });
  });

  app.post('/api/categories', requireRole('admin'), (req, res) => {
    const { category_name, base_fee, requirement_items } = req.body || {};
    const rawItems = Array.isArray(requirement_items) ? requirement_items : [];
    const cleanItems = rawItems
      .map(it =>
        typeof it === 'string'
          ? { description: it.trim(), is_mandatory: 1 }
          : { description: String(it.description || '').trim(), is_mandatory: it.is_mandatory === false ? 0 : 1 }
      )
      .filter(it => it.description);

    if (!category_name || cleanItems.length === 0) {
      return res.status(400).json({ error: 'Category name and at least one requirement item are required.' });
    }
    const fee = Number(base_fee);
    if (!Number.isFinite(fee) || fee < 0) {
      return res.status(400).json({ error: 'Invalid base fee.' });
    }

    try {
      const info = db
        .prepare('INSERT INTO business_categories (category_name, base_fee) VALUES (?, ?)')
        .run(String(category_name).trim(), fee);
      const cid = Number(info.lastInsertRowid);
      const insertItem = db.prepare(
        'INSERT INTO requirement_items (category_id, description, is_mandatory) VALUES (?, ?, ?)'
      );
      cleanItems.forEach(it => insertItem.run(cid, it.description, it.is_mandatory));
      return res.status(201).json({
        category: {
          category_id: cid,
          category_name: String(category_name).trim(),
          base_fee: fee,
          requirement_items: getCategoryItems(db, cid)
        }
      });
    } catch (err) {
      if (String(err.message).includes('UNIQUE')) {
        return res.status(409).json({ error: 'Category name already exists.' });
      }
      throw err;
    }
  });

  app.put('/api/categories/:id', requireRole('admin'), (req, res) => {
    const cid = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM business_categories WHERE category_id = ?').get(cid);
    if (!existing) {
      return res.status(404).json({ error: 'Business category not found.' });
    }
    const { category_name, base_fee, requirement_items } = req.body || {};
    const fee = Number(base_fee ?? existing.base_fee);
    if (!Number.isFinite(fee) || fee < 0) {
      return res.status(400).json({ error: 'Invalid base fee.' });
    }
    const name = String(category_name || existing.category_name).trim();
    db.prepare('UPDATE business_categories SET category_name = ?, base_fee = ? WHERE category_id = ?').run(name, fee, cid);

    if (Array.isArray(requirement_items) && requirement_items.length > 0) {
      const cleanItems = requirement_items
        .map(it =>
          typeof it === 'string'
            ? { description: it.trim(), is_mandatory: 1 }
            : { description: String(it.description || '').trim(), is_mandatory: it.is_mandatory === false ? 0 : 1 }
        )
        .filter(it => it.description);

      if (cleanItems.length > 0) {
        const existingItems = getCategoryItems(db, cid);
        const updateStmt = db.prepare('UPDATE requirement_items SET description = ?, is_mandatory = ? WHERE item_id = ?');
        const insertStmt = db.prepare('INSERT INTO requirement_items (category_id, description, is_mandatory) VALUES (?, ?, ?)');
        cleanItems.forEach((it, idx) => {
          if (existingItems[idx]) {
            updateStmt.run(it.description, it.is_mandatory, existingItems[idx].item_id);
          } else {
            insertStmt.run(cid, it.description, it.is_mandatory);
          }
        });
      }
    }

    return res.json({
      category: {
        category_id: cid,
        category_name: name,
        base_fee: fee,
        requirement_items: getCategoryItems(db, cid)
      }
    });
  });

  // PenaltyRule (BarangayAdmin.managePenaltyRules)
  app.get('/api/penalty-rules', (req, res) => {
    const active = getActivePenaltyRule(db, getManilaToday());
    const history = db
      .prepare(
        `SELECT r.*, u.full_name AS updated_by_name
         FROM penalty_rules r
         LEFT JOIN users u ON r.updated_by = u.user_id
         ORDER BY r.effective_from DESC, r.rule_id DESC
         LIMIT 10`
      )
      .all();
    res.json({ activeRule: active, history });
  });

  app.post('/api/penalty-rules', requireRole('admin'), (req, res) => {
    const { surcharge_rate, effective_from, notes } = req.body || {};
    const rate = Number(surcharge_rate);
    const eff = String(effective_from || getManilaToday()).trim();
    if (!Number.isFinite(rate) || rate < 0 || rate > 2) {
      return res.status(400).json({ error: 'Surcharge rate must be between 0 and 2 (e.g. 0.25 for 25%).' });
    }
    try {
      computeRenewalMetrics({ permitExpiryDate: eff, referenceDate: eff });
    } catch {
      return res.status(400).json({ error: 'Invalid effective_from date (expected YYYY-MM-DD).' });
    }
    const info = db
      .prepare('INSERT INTO penalty_rules (surcharge_rate, effective_from, notes, updated_by) VALUES (?, ?, ?, ?)')
      .run(rate, eff, String(notes || '').trim(), req.session.user.user_id);

    const rule = db.prepare('SELECT * FROM penalty_rules WHERE rule_id = ?').get(Number(info.lastInsertRowid));
    return res.status(201).json({ rule, activeRule: getActivePenaltyRule(db, getManilaToday()) });
  });

  // Business Profile Management (MSMEApplicant.registerBusiness, Business.updateProfile)
  app.get('/api/businesses', requireAuth, (req, res) => {
    const where = req.session.user.role === 'msme' ? 'WHERE b.owner_user_id = ?' : '';
    const params = req.session.user.role === 'msme' ? [req.session.user.user_id] : [];
    const rows = db
      .prepare(
        `SELECT b.*, c.category_name, c.base_fee, u.full_name AS owner_name, u.contact_no
         FROM businesses b
         JOIN business_categories c ON b.category_id = c.category_id
         JOIN users u ON b.owner_user_id = u.user_id
         ${where}
         ORDER BY b.business_id DESC`
      )
      .all(...params);
    const activeRule = getActivePenaltyRule(db);
    const businesses = rows.map(b => ({
      ...b,
      compliance: computeRenewalMetrics({
        permitExpiryDate: b.permit_expiry,
        baseFee: b.base_fee,
        surchargeRate: activeRule.surcharge_rate
      })
    }));
    res.json({ businesses });
  });

  app.post('/api/businesses', requireAuth, (req, res) => {
    const { business_name, address, barangay, category_id, permit_expiry, contact_no } = req.body || {};
    if (!business_name || !address || !barangay || !category_id || !permit_expiry) {
      return res.status(400).json({ error: 'All business profile fields are required.' });
    }
    const cat = db.prepare('SELECT * FROM business_categories WHERE category_id = ?').get(Number(category_id));
    if (!cat) {
      return res.status(404).json({ error: 'Business category not found.' });
    }
    try {
      computeRenewalMetrics({ permitExpiryDate: permit_expiry });
    } catch {
      return res.status(400).json({ error: 'Invalid permit_expiry date (expected YYYY-MM-DD).' });
    }
    if (contact_no) {
      db.prepare('UPDATE users SET contact_no = ? WHERE user_id = ?').run(String(contact_no).trim(), req.session.user.user_id);
      req.session.user.contact_no = String(contact_no).trim();
    }
    const info = db
      .prepare(
        'INSERT INTO businesses (owner_user_id, category_id, business_name, address, barangay, permit_expiry) VALUES (?, ?, ?, ?, ?, ?)'
      )
      .run(
        req.session.user.user_id,
        cat.category_id,
        String(business_name).trim(),
        String(address).trim(),
        String(barangay).trim(),
        String(permit_expiry).trim()
      );
    const business = db.prepare('SELECT * FROM businesses WHERE business_id = ?').get(Number(info.lastInsertRowid));
    return res.status(201).json({ business });
  });

  app.patch('/api/businesses/:id', requireAuth, (req, res) => {
    const bizId = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM businesses WHERE business_id = ?').get(bizId);
    if (!existing) {
      return res.status(404).json({ error: 'Business profile not found.' });
    }
    if (req.session.user.role === 'msme' && existing.owner_user_id !== req.session.user.user_id) {
      return res.status(403).json({ error: 'You can only update your own business profile.' });
    }
    const name = String(req.body?.business_name || existing.business_name).trim();
    const addr = String(req.body?.address || existing.address).trim();
    const brgy = String(req.body?.barangay || existing.barangay).trim();
    const catId = Number(req.body?.category_id || existing.category_id);
    const expiry = String(req.body?.permit_expiry || existing.permit_expiry).trim();

    try {
      computeRenewalMetrics({ permitExpiryDate: expiry });
    } catch {
      return res.status(400).json({ error: 'Invalid permit_expiry date.' });
    }

    db.prepare(
      `UPDATE businesses
       SET business_name = ?, address = ?, barangay = ?, category_id = ?, permit_expiry = ?, updated_at = datetime('now')
       WHERE business_id = ?`
    ).run(name, addr, brgy, catId, expiry, bizId);

    const updated = db.prepare('SELECT * FROM businesses WHERE business_id = ?').get(bizId);
    return res.json({ business: updated });
  });

  // RenewalCalculator preview
  app.post('/api/compliance/preview', requireAuth, (req, res) => {
    const { category_id, permit_expiry } = req.body || {};
    const cat = db.prepare('SELECT * FROM business_categories WHERE category_id = ?').get(Number(category_id));
    if (!cat) {
      return res.status(404).json({ error: 'Business category not found.' });
    }
    const activeRule = getActivePenaltyRule(db);
    let compliance = null;
    if (permit_expiry) {
      try {
        compliance = computeRenewalMetrics({
          permitExpiryDate: permit_expiry,
          baseFee: cat.base_fee,
          surchargeRate: activeRule.surcharge_rate
        });
      } catch {
        return res.status(400).json({ error: 'Invalid permit expiry date (expected YYYY-MM-DD).' });
      }
    }
    return res.json({
      category: { ...cat, requirement_items: getCategoryItems(db, cat.category_id) },
      activeRule,
      compliance
    });
  });

  // Applications & Queue (ReportGenerator.summarize(barangay, date))
  app.get('/api/applications', requireAuth, (req, res) => {
    const { barangay, category_id, status, from_date, to_date, search } = req.query;
    const where = [];
    const params = [];

    if (req.session.user.role === 'msme') {
      where.push('b.owner_user_id = ?');
      params.push(req.session.user.user_id);
    } else {
      where.push("a.status != 'Draft'");
    }
    if (barangay) {
      where.push('b.barangay = ?');
      params.push(String(barangay));
    }
    if (category_id) {
      where.push('b.category_id = ?');
      params.push(Number(category_id));
    }
    if (from_date) {
      where.push('date(COALESCE(a.submitted_at, a.created_at)) >= date(?)');
      params.push(String(from_date));
    }
    if (to_date) {
      where.push('date(COALESCE(a.submitted_at, a.created_at)) <= date(?)');
      params.push(String(to_date));
    }
    if (search) {
      where.push('(b.business_name LIKE ? OR u.full_name LIKE ? OR a.reference_code LIKE ?)');
      const like = `%${String(search).trim()}%`;
      params.push(like, like, like);
    }

    const sql = `${baseSelectSql} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY a.application_id DESC`;
    const rows = db.prepare(sql).all(...params);
    const today = getManilaToday();
    const activeRule = getActivePenaltyRule(db, today);
    let applications = rows.map(r => hydrateApplication(db, r, activeRule, today));

    if (status && QUEUE_STATUSES.includes(String(status))) {
      applications = applications.filter(a => a.status === String(status));
    }

    const summary = {
      total: applications.length,
      draft: applications.filter(a => a.status === 'Draft').length,
      submitted: applications.filter(a => a.status === 'Submitted').length,
      for_revision: applications.filter(a => a.status === 'For Revision').length,
      pre_screened: applications.filter(a => a.status === 'Pre-Screened').length,
      expired: applications.filter(a => a.status === 'Expired').length,
      overdue_count: applications.filter(a => a.compliance.complianceState === 'Overdue').length,
      due_soon_count: applications.filter(a => a.compliance.complianceState === 'Due Soon').length
    };

    res.json({ applications, summary, today, activeRule });
  });

  // Create or get Draft application for a Business (Activity Step: Prepare & attach documents)
  app.post('/api/applications/draft', requireAuth, (req, res) => {
    const { business_id } = req.body || {};
    const biz = db.prepare('SELECT * FROM businesses WHERE business_id = ?').get(Number(business_id));
    if (!biz) {
      return res.status(404).json({ error: 'Business profile not found.' });
    }
    if (req.session.user.role === 'msme' && biz.owner_user_id !== req.session.user.user_id) {
      return res.status(403).json({ error: 'You can only create applications for your own business.' });
    }

    let draft = db
      .prepare("SELECT * FROM applications WHERE business_id = ? AND status = 'Draft' ORDER BY application_id DESC LIMIT 1")
      .get(biz.business_id);

    if (!draft) {
      const refCode = generateReferenceCode();
      const info = db
        .prepare("INSERT INTO applications (reference_code, business_id, status, remarks) VALUES (?, ?, 'Draft', ?)")
        .run(refCode, biz.business_id, 'Draft created. Attach all mandatory requirement documents before submitting.');
      draft = db.prepare('SELECT * FROM applications WHERE application_id = ?').get(Number(info.lastInsertRowid));
    }

    const row = db.prepare(`${baseSelectSql} WHERE a.application_id = ?`).get(draft.application_id);
    return res.status(201).json({ application: hydrateApplication(db, row, getActivePenaltyRule(db), getManilaToday()) });
  });

  // Attach file to a RequirementItem (SubmittedDocument.attach)
  app.post('/api/applications/:id/documents', requireAuth, (req, res) => {
    upload.single('file')(req, res, err => {
      if (err) {
        return res.status(400).json({ error: err.message });
      }
      const appId = Number(req.params.id);
      const itemId = Number(req.body?.item_id);
      const appRow = db.prepare(`${baseSelectSql} WHERE a.application_id = ?`).get(appId);
      if (!appRow) {
        return res.status(404).json({ error: 'Application not found.' });
      }
      if (req.session.user.role === 'msme' && appRow.owner_user_id !== req.session.user.user_id) {
        return res.status(403).json({ error: 'You can only upload documents to your own application.' });
      }
      if (!['Draft', 'For Revision'].includes(appRow.status)) {
        return res.status(400).json({ error: 'Documents can only be attached while Draft or For Revision.' });
      }
      if (!req.file) {
        return res.status(400).json({ error: 'Please select a file (PDF, JPG, PNG, or TXT) to attach.' });
      }
      const item = db
        .prepare('SELECT * FROM requirement_items WHERE item_id = ? AND category_id = ?')
        .get(itemId, appRow.category_id);
      if (!item) {
        return res.status(400).json({ error: 'Invalid requirement item for this business category.' });
      }

      db.prepare(
        `INSERT INTO submitted_documents (application_id, item_id, file_path, original_name, mime_type, is_provided, uploaded_at)
         VALUES (?, ?, ?, ?, ?, 1, datetime('now'))
         ON CONFLICT(application_id, item_id) DO UPDATE SET
           file_path = excluded.file_path,
           original_name = excluded.original_name,
           mime_type = excluded.mime_type,
           is_provided = 1,
           uploaded_at = datetime('now')`
      ).run(appId, itemId, req.file.filename, req.file.originalname, req.file.mimetype);

      const updated = db.prepare(`${baseSelectSql} WHERE a.application_id = ?`).get(appId);
      return res.json({
        application: hydrateApplication(db, updated, getActivePenaltyRule(db), getManilaToday())
      });
    });
  });

  // View / download attached requirement document (for MSME owner & Compliance Staff/Admin)
  app.get('/api/documents/:docId/file', requireAuth, (req, res) => {
    const docId = Number(req.params.docId);
    const doc = db
      .prepare(
        `SELECT d.*, b.owner_user_id
         FROM submitted_documents d
         JOIN applications a ON d.application_id = a.application_id
         JOIN businesses b ON a.business_id = b.business_id
         WHERE d.document_id = ?`
      )
      .get(docId);
    if (!doc) {
      return res.status(404).json({ error: 'Document not found.' });
    }
    if (req.session.user.role === 'msme' && doc.owner_user_id !== req.session.user.user_id) {
      return res.status(403).json({ error: 'Forbidden.' });
    }
    const safeName = path.basename(doc.file_path);
    const absPath = path.join(uploadDir, safeName);
    if (!fs.existsSync(absPath)) {
      return res.status(404).json({ error: 'Uploaded file missing on disk.' });
    }
    res.setHeader('Content-Type', doc.mime_type || 'application/octet-stream');
    res.setHeader('Content-Disposition', `inline; filename="${path.basename(doc.original_name)}"`);
    return res.sendFile(absPath);
  });

  // Application.checkCompleteness() + Application.submit() -> Submitted
  app.post('/api/applications/:id/submit', requireAuth, (req, res) => {
    const appId = Number(req.params.id);
    const appRow = db.prepare(`${baseSelectSql} WHERE a.application_id = ?`).get(appId);
    if (!appRow) {
      return res.status(404).json({ error: 'Application not found.' });
    }
    if (req.session.user.role === 'msme' && appRow.owner_user_id !== req.session.user.user_id) {
      return res.status(403).json({ error: 'You can only submit your own application.' });
    }
    if (!['Draft', 'For Revision'].includes(appRow.status)) {
      return res.status(400).json({ error: 'Only Draft or For Revision applications can be submitted.' });
    }

    const hydrated = hydrateApplication(db, appRow, getActivePenaltyRule(db), getManilaToday());
    if (!hydrated.is_complete) {
      return res.status(400).json({
        error: `Checklist incomplete (${hydrated.matched_count}/${hydrated.total_required}). Missing: ${hydrated.missing_items.join(', ')}`,
        missing_items: hydrated.missing_items,
        completeness_pct: hydrated.completeness_pct
      });
    }

    const nowIso = new Date().toISOString();
    db.prepare(
      `UPDATE applications
       SET status = 'Submitted', submitted_at = ?, remarks = ?
       WHERE application_id = ?`
    ).run(
      nowIso,
      appRow.status === 'For Revision'
        ? 'Resubmitted by MSME applicant with updated attachments.'
        : 'Submitted with 100% attached requirements for compliance review.',
      appId
    );

    const updated = db.prepare(`${baseSelectSql} WHERE a.application_id = ?`).get(appId);
    return res.json({
      application: hydrateApplication(db, updated, getActivePenaltyRule(db), getManilaToday())
    });
  });

  // ComplianceStaff.reviewApplication / requestRevision / markPreScreened
  app.patch('/api/applications/:id/review', requireRole('admin', 'staff'), (req, res) => {
    const appId = Number(req.params.id);
    const { status, remarks, permit_expiry } = req.body || {};
    if (!QUEUE_STATUSES.includes(status)) {
      return res.status(400).json({ error: `Status must be one of: ${QUEUE_STATUSES.join(', ')}` });
    }
    const existing = db.prepare(`${baseSelectSql} WHERE a.application_id = ?`).get(appId);
    if (!existing) {
      return res.status(404).json({ error: 'Application not found.' });
    }

    let validUntil = existing.permit_expiry;
    if (permit_expiry) {
      try {
        computeRenewalMetrics({ permitExpiryDate: permit_expiry });
        validUntil = String(permit_expiry).trim();
        db.prepare("UPDATE businesses SET permit_expiry = ?, updated_at = datetime('now') WHERE business_id = ?").run(
          validUntil,
          existing.business_id
        );
      } catch {
        return res.status(400).json({ error: 'Invalid permit_expiry date.' });
      }
    }

    const nowIso = new Date().toISOString();
    db.prepare(
      `UPDATE applications
       SET status = ?, remarks = ?, reviewed_by = ?, reviewed_at = ?
       WHERE application_id = ?`
    ).run(status, String(remarks || '').trim(), req.session.user.user_id, nowIso, appId);

    // ClearanceSlip generated ONLY when marked Pre-Screened
    if (status === 'Pre-Screened') {
      const existingSlip = db.prepare('SELECT * FROM clearance_slips WHERE application_id = ?').get(appId);
      if (existingSlip) {
        db.prepare('UPDATE clearance_slips SET issued_at = ?, valid_until = ? WHERE application_id = ?').run(
          nowIso,
          validUntil,
          appId
        );
      } else {
        db.prepare(
          'INSERT INTO clearance_slips (application_id, verification_token, issued_at, valid_until) VALUES (?, ?, ?, ?)'
        ).run(appId, generateVerificationToken(), nowIso, validUntil);
      }
    } else if (status === 'For Revision' || status === 'Submitted') {
      db.prepare('DELETE FROM clearance_slips WHERE application_id = ?').run(appId);
    }

    const updated = db.prepare(`${baseSelectSql} WHERE a.application_id = ?`).get(appId);
    return res.json({
      application: hydrateApplication(db, updated, getActivePenaltyRule(db), getManilaToday())
    });
  });

  // ClearanceSlip.generateQR() + Print data (Only available once Pre-Screened / issued slip exists)
  app.get('/api/applications/:id/slip', requireAuth, async (req, res) => {
    const appId = Number(req.params.id);
    const row = db.prepare(`${baseSelectSql} WHERE a.application_id = ?`).get(appId);
    if (!row) {
      return res.status(404).json({ error: 'Application not found.' });
    }
    if (req.session.user.role === 'msme' && row.owner_user_id !== req.session.user.user_id) {
      return res.status(403).json({ error: 'You can only view your own clearance slip.' });
    }

    const hydrated = hydrateApplication(db, row, getActivePenaltyRule(db), getManilaToday());
    if (!hydrated.clearance_slip) {
      return res.status(409).json({
        error: 'QR clearance slip is only generated after Compliance Staff marks the application as Pre-Screened.'
      });
    }

    const verifyUrl = `${getBaseUrl(req)}/verify/${hydrated.clearance_slip.verification_token}`;
    const qrDataUrl = await QRCode.toDataURL(verifyUrl, { width: 220, margin: 1 });
    return res.json({ application: hydrated, verifyUrl, qrDataUrl });
  });

  // ReportGenerator.exportCSV()
  app.get('/api/reports/export.csv', requireRole('admin', 'staff'), (req, res) => {
    const { barangay, category_id, status, from_date, to_date } = req.query;
    const where = ["a.status != 'Draft'"];
    const params = [];

    if (barangay) {
      where.push('b.barangay = ?');
      params.push(String(barangay));
    }
    if (category_id) {
      where.push('b.category_id = ?');
      params.push(Number(category_id));
    }
    if (from_date) {
      where.push('date(COALESCE(a.submitted_at, a.created_at)) >= date(?)');
      params.push(String(from_date));
    }
    if (to_date) {
      where.push('date(COALESCE(a.submitted_at, a.created_at)) <= date(?)');
      params.push(String(to_date));
    }

    const sql = `${baseSelectSql} WHERE ${where.join(' AND ')} ORDER BY a.application_id DESC`;
    const today = getManilaToday();
    const activeRule = getActivePenaltyRule(db, today);
    let apps = db
      .prepare(sql)
      .all(...params)
      .map(r => hydrateApplication(db, r, activeRule, today));

    if (status && QUEUE_STATUSES.includes(String(status))) {
      apps = apps.filter(a => a.status === String(status));
    }

    const headers = [
      'Reference Code',
      'Business Name',
      'Owner Name',
      'Barangay',
      'Category',
      'Attachments (%)',
      'Status',
      'Permit Expiry Date',
      'Days Remaining',
      'Days Overdue',
      'Compliance State',
      'Estimated Surcharge (PHP)',
      'Reviewed By',
      'Remarks'
    ];

    const lines = [
      headers.map(toCsvCell).join(','),
      ...apps.map(a =>
        [
          a.reference_code,
          a.business_name,
          a.owner_name,
          a.barangay,
          a.category_name,
          a.completeness_pct,
          a.status,
          a.permit_expiry,
          a.compliance.daysRemaining,
          a.compliance.daysOverdue,
          a.compliance.complianceState,
          a.compliance.estimatedPenalty.toFixed(2),
          a.reviewed_by_name || '',
          a.remarks
        ]
          .map(toCsvCell)
          .join(',')
      )
    ];

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="msme_compliance_report.csv"');
    return res.send(lines.join('\r\n'));
  });

  // Public / Inspector QR Verification (Activity Diagram Page 4)
  app.get('/api/public/verify/:tokenOrRef', async (req, res) => {
    const key = String(req.params.tokenOrRef || '').trim();
    if (!key) {
      return res.status(400).json({ error: 'Verification token or reference code is required.' });
    }
    const row = db
      .prepare(
        `${baseSelectSql}
         LEFT JOIN clearance_slips s ON a.application_id = s.application_id
         WHERE s.verification_token = ? OR UPPER(a.reference_code) = UPPER(?)`
      )
      .get(key, key);

    if (!row || row.status === 'Draft') {
      return res.status(404).json({ valid: false, error: 'Clearance record not found or not yet submitted.' });
    }

    const today = getManilaToday();
    const activeRule = getActivePenaltyRule(db, today);
    const hydrated = hydrateApplication(db, row, activeRule, today);

    if (!hydrated.clearance_slip) {
      return res.json({
        valid: false,
        verified_at: new Date().toISOString(),
        record: {
          reference_code: hydrated.reference_code,
          business_name: hydrated.business_name,
          owner_name: hydrated.owner_name,
          barangay: hydrated.barangay,
          address: hydrated.address,
          category_name: hydrated.category_name,
          status: hydrated.status,
          completeness_pct: hydrated.completeness_pct,
          permit_expiry: hydrated.permit_expiry,
          compliance: hydrated.compliance,
          reviewed_by_name: hydrated.reviewed_by_name,
          remarks: hydrated.remarks,
          clearance_slip: null
        }
      });
    }

    const verifyUrl = `${getBaseUrl(req)}/verify/${hydrated.clearance_slip.verification_token}`;
    const qrDataUrl = await QRCode.toDataURL(verifyUrl, { width: 180, margin: 1 });
    return res.json({
      valid: hydrated.clearance_slip.is_valid,
      verified_at: new Date().toISOString(),
      verifyUrl,
      qrDataUrl,
      record: {
        reference_code: hydrated.reference_code,
        verification_token: hydrated.clearance_slip.verification_token,
        business_name: hydrated.business_name,
        owner_name: hydrated.owner_name,
        barangay: hydrated.barangay,
        address: hydrated.address,
        category_name: hydrated.category_name,
        status: hydrated.status,
        completeness_pct: hydrated.completeness_pct,
        permit_expiry: hydrated.permit_expiry,
        compliance: hydrated.compliance,
        reviewed_by_name: hydrated.reviewed_by_name,
        reviewed_at: hydrated.reviewed_at,
        remarks: hydrated.remarks,
        clearance_slip: hydrated.clearance_slip
      }
    });
  });

  app.use('/vendor/bootstrap', express.static(path.join(__dirname, 'node_modules', 'bootstrap', 'dist')));
  app.use('/vendor/bootstrap-icons', express.static(path.join(__dirname, 'node_modules', 'bootstrap-icons', 'font')));

  const publicDir = path.join(__dirname, 'public');
  app.use(express.static(publicDir));
  app.get(['/verify', '/verify/:token'], (req, res) => {
    res.sendFile(path.join(publicDir, 'index.html'));
  });

  return { app, db };
}

if (require.main === module) {
  const port = Number(process.env.PORT || 3000);
  const { app } = createApp();
  app.listen(port, '0.0.0.0', () => {
    console.log(`Cabuyao MSME Compliance Portal running on http://localhost:${port}`);
  });
}

module.exports = { createApp };
