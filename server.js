const path = require('path');
const express = require('express');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const QRCode = require('qrcode');

const { initDatabase } = require('./src/db');
const {
  evaluateDocumentCompleteness,
  computeComplianceMetrics,
  getEffectiveStatus,
  generateReferenceCode,
  generateVerificationToken,
  toCsvCell,
  getManilaToday
} = require('./src/rules');

const ALLOWED_STATUSES = ['Submitted', 'For Revision', 'Pre-Screened', 'Expired'];

function getBaseUrl(req) {
  if (process.env.PUBLIC_BASE_URL) {
    return process.env.PUBLIC_BASE_URL.replace(/\/+$/, '');
  }
  const proto = req.get('x-forwarded-proto') || req.protocol || 'http';
  const host = req.get('x-forwarded-host') || req.get('host');
  return `${proto}://${host}`;
}

function hydrateApplication(row, referenceDate) {
  const requiredDocs = JSON.parse(row.required_docs_json || '[]');
  const checkedDocs = JSON.parse(row.checked_docs_json || '[]');
  const completeness = evaluateDocumentCompleteness(requiredDocs, checkedDocs);
  const metrics = computeComplianceMetrics({
    permitExpiryDate: row.permit_expiry_date,
    baseFee: row.base_fee,
    monthlyPenaltyRate: row.monthly_penalty_rate,
    referenceDate
  });
  const effectiveStatus = getEffectiveStatus(row.status, metrics.daysRemaining);

  return {
    app_id: row.app_id,
    reference_code: row.reference_code,
    verification_token: row.verification_token,
    msme_id: row.msme_id,
    owner_user_id: row.owner_user_id,
    business_name: row.business_name,
    owner_name: row.owner_name,
    barangay: row.barangay,
    address: row.address,
    contact_number: row.contact_number,
    category_id: row.category_id,
    category_name: row.category_name,
    permit_expiry_date: row.permit_expiry_date,
    required_docs: requiredDocs,
    checked_docs: checkedDocs,
    completeness_pct: completeness.completenessPct,
    is_complete: completeness.isComplete,
    missing_docs: completeness.missingDocs,
    stored_status: row.status,
    status: effectiveStatus,
    staff_remarks: row.staff_remarks || '',
    reviewed_by_name: row.reviewed_by_name || null,
    reviewed_at: row.reviewed_at || null,
    issued_at: row.issued_at || null,
    created_at: row.created_at,
    compliance: metrics
  };
}

function createApp(options = {}) {
  const db = options.db || initDatabase(options.dbPath || process.env.DB_PATH);
  const app = express();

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
      m.owner_user_id,
      m.business_name,
      m.owner_name,
      m.barangay,
      m.address,
      m.contact_number,
      m.category_id,
      m.permit_expiry_date,
      c.category_name,
      c.base_fee,
      c.monthly_penalty_rate,
      c.required_docs_json,
      rev.full_name AS reviewed_by_name
    FROM clearance_applications a
    JOIN msme_profiles m ON a.msme_id = m.msme_id
    JOIN business_categories c ON m.category_id = c.category_id
    LEFT JOIN users rev ON a.reviewed_by = rev.user_id
  `;

  app.get('/api/health', (req, res) => {
    res.json({ ok: true, today: getManilaToday() });
  });

  // Auth endpoints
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
      barangay: user.barangay
    };
    return res.json({ user: req.session.user });
  });

  app.post('/api/auth/register', (req, res) => {
    const { full_name, email, password, barangay } = req.body || {};
    if (!full_name || !email || !password || !barangay) {
      return res.status(400).json({ error: 'All registration fields are required.' });
    }
    if (String(password).length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters.' });
    }
    const existing = db.prepare('SELECT user_id FROM users WHERE LOWER(email) = LOWER(?)').get(String(email).trim());
    if (existing) {
      return res.status(409).json({ error: 'An account with that email already exists.' });
    }
    const result = db
      .prepare('INSERT INTO users (full_name, email, password_hash, role, barangay) VALUES (?, ?, ?, ?, ?)')
      .run(
        String(full_name).trim(),
        String(email).trim().toLowerCase(),
        bcrypt.hashSync(String(password), 10),
        'msme',
        String(barangay).trim()
      );
    req.session.user = {
      user_id: Number(result.lastInsertRowid),
      full_name: String(full_name).trim(),
      email: String(email).trim().toLowerCase(),
      role: 'msme',
      barangay: String(barangay).trim()
    };
    return res.status(201).json({ user: req.session.user });
  });

  app.post('/api/auth/logout', (req, res) => {
    req.session.destroy(() => {
      res.json({ ok: true });
    });
  });

  // Categories
  app.get('/api/categories', (req, res) => {
    const rows = db.prepare('SELECT * FROM business_categories WHERE is_active = 1 ORDER BY category_id ASC').all();
    res.json({
      categories: rows.map(r => ({
        category_id: r.category_id,
        category_name: r.category_name,
        base_fee: r.base_fee,
        monthly_penalty_rate: r.monthly_penalty_rate,
        required_docs: JSON.parse(r.required_docs_json || '[]')
      }))
    });
  });

  app.post('/api/categories', requireRole('admin'), (req, res) => {
    const { category_name, base_fee, monthly_penalty_rate, required_docs } = req.body || {};
    if (!category_name || !Array.isArray(required_docs) || required_docs.length === 0) {
      return res.status(400).json({ error: 'Category name and at least one required document are required.' });
    }
    const fee = Number(base_fee);
    const rate = Number(monthly_penalty_rate);
    if (!Number.isFinite(fee) || fee < 0 || !Number.isFinite(rate) || rate < 0) {
      return res.status(400).json({ error: 'Invalid base fee or penalty rate.' });
    }
    const cleanDocs = required_docs.map(d => String(d).trim()).filter(Boolean);
    if (cleanDocs.length === 0) {
      return res.status(400).json({ error: 'At least one non-empty document requirement is required.' });
    }
    try {
      const info = db
        .prepare(
          'INSERT INTO business_categories (category_name, base_fee, monthly_penalty_rate, required_docs_json) VALUES (?, ?, ?, ?)'
        )
        .run(String(category_name).trim(), fee, rate, JSON.stringify(cleanDocs));
      return res.status(201).json({
        category: {
          category_id: Number(info.lastInsertRowid),
          category_name: String(category_name).trim(),
          base_fee: fee,
          monthly_penalty_rate: rate,
          required_docs: cleanDocs
        }
      });
    } catch (err) {
      if (String(err.message).includes('UNIQUE')) {
        return res.status(409).json({ error: 'Category name already exists.' });
      }
      throw err;
    }
  });

  // Live Compliance Preview Calculator (used by UI before submission)
  app.post('/api/compliance/preview', requireAuth, (req, res) => {
    const { category_id, permit_expiry_date, checked_docs } = req.body || {};
    const cat = db.prepare('SELECT * FROM business_categories WHERE category_id = ?').get(Number(category_id));
    if (!cat) {
      return res.status(404).json({ error: 'Business category not found.' });
    }
    const requiredDocs = JSON.parse(cat.required_docs_json || '[]');
    const completeness = evaluateDocumentCompleteness(requiredDocs, checked_docs || []);
    let compliance = null;
    if (permit_expiry_date) {
      try {
        compliance = computeComplianceMetrics({
          permitExpiryDate: permit_expiry_date,
          baseFee: cat.base_fee,
          monthlyPenaltyRate: cat.monthly_penalty_rate
        });
      } catch {
        return res.status(400).json({ error: 'Invalid permit expiry date (expected YYYY-MM-DD).' });
      }
    }
    return res.json({ completeness, compliance });
  });

  // Applications list (MSME sees own; Staff/Admin sees all with filters)
  app.get('/api/applications', requireAuth, (req, res) => {
    const { barangay, category_id, status, search } = req.query;
    const where = [];
    const params = [];

    if (req.session.user.role === 'msme') {
      where.push('m.owner_user_id = ?');
      params.push(req.session.user.user_id);
    }
    if (barangay) {
      where.push('m.barangay = ?');
      params.push(String(barangay));
    }
    if (category_id) {
      where.push('m.category_id = ?');
      params.push(Number(category_id));
    }
    if (search) {
      where.push('(m.business_name LIKE ? OR m.owner_name LIKE ? OR a.reference_code LIKE ?)');
      const like = `%${String(search).trim()}%`;
      params.push(like, like, like);
    }

    const sql = `${baseSelectSql} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY a.app_id DESC`;
    const rows = db.prepare(sql).all(...params);
    const today = getManilaToday();
    let applications = rows.map(r => hydrateApplication(r, today));

    if (status && ALLOWED_STATUSES.includes(String(status))) {
      applications = applications.filter(a => a.status === String(status));
    }

    const summary = {
      total: applications.length,
      submitted: applications.filter(a => a.status === 'Submitted').length,
      for_revision: applications.filter(a => a.status === 'For Revision').length,
      pre_screened: applications.filter(a => a.status === 'Pre-Screened').length,
      expired: applications.filter(a => a.status === 'Expired').length,
      overdue_count: applications.filter(a => a.compliance.complianceState === 'Overdue').length,
      due_soon_count: applications.filter(a => a.compliance.complianceState === 'Due Soon').length
    };

    res.json({ applications, summary, today });
  });

  // Submit new MSME pre-screening application
  app.post('/api/applications', requireAuth, (req, res) => {
    const {
      business_name,
      owner_name,
      barangay,
      address,
      contact_number,
      category_id,
      permit_expiry_date,
      checked_docs
    } = req.body || {};

    if (!business_name || !owner_name || !barangay || !address || !contact_number || !category_id || !permit_expiry_date) {
      return res.status(400).json({ error: 'All business profile fields and permit expiry date are required.' });
    }

    const cat = db.prepare('SELECT * FROM business_categories WHERE category_id = ?').get(Number(category_id));
    if (!cat) {
      return res.status(404).json({ error: 'Selected business category not found.' });
    }

    try {
      computeComplianceMetrics({
        permitExpiryDate: permit_expiry_date,
        baseFee: cat.base_fee,
        monthlyPenaltyRate: cat.monthly_penalty_rate
      });
    } catch {
      return res.status(400).json({ error: 'Invalid permit expiry date (expected YYYY-MM-DD).' });
    }

    const requiredDocs = JSON.parse(cat.required_docs_json || '[]');
    const completeness = evaluateDocumentCompleteness(requiredDocs, checked_docs || []);
    if (!completeness.isComplete) {
      return res.status(400).json({
        error: `Document checklist incomplete (${completeness.matchedCount}/${completeness.totalRequired}). Missing: ${completeness.missingDocs.join(', ')}`,
        completeness
      });
    }

    const msmeRes = db
      .prepare(
        `INSERT INTO msme_profiles
         (owner_user_id, business_name, owner_name, barangay, address, contact_number, category_id, permit_expiry_date)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        req.session.user.user_id,
        String(business_name).trim(),
        String(owner_name).trim(),
        String(barangay).trim(),
        String(address).trim(),
        String(contact_number).trim(),
        cat.category_id,
        String(permit_expiry_date).trim()
      );

    const referenceCode = generateReferenceCode();
    const verificationToken = generateVerificationToken();

    const appRes = db
      .prepare(
        `INSERT INTO clearance_applications
         (reference_code, verification_token, msme_id, checked_docs_json, completeness_pct, is_complete, status, staff_remarks)
         VALUES (?, ?, ?, ?, ?, ?, 'Submitted', ?)`
      )
      .run(
        referenceCode,
        verificationToken,
        Number(msmeRes.lastInsertRowid),
        JSON.stringify(completeness.matchedDocs),
        completeness.completenessPct,
        1,
        'Application submitted with 100% required checklist items checked.'
      );

    const row = db.prepare(`${baseSelectSql} WHERE a.app_id = ?`).get(Number(appRes.lastInsertRowid));
    return res.status(201).json({ application: hydrateApplication(row, getManilaToday()) });
  });

  // MSME resubmission when status is For Revision
  app.patch('/api/applications/:id/resubmit', requireAuth, (req, res) => {
    const appId = Number(req.params.id);
    const existing = db.prepare(`${baseSelectSql} WHERE a.app_id = ?`).get(appId);
    if (!existing) {
      return res.status(404).json({ error: 'Application not found.' });
    }
    if (req.session.user.role === 'msme' && existing.owner_user_id !== req.session.user.user_id) {
      return res.status(403).json({ error: 'You can only update your own application.' });
    }
    const requiredDocs = JSON.parse(existing.required_docs_json || '[]');
    const checkedDocs = req.body?.checked_docs || JSON.parse(existing.checked_docs_json || '[]');
    const completeness = evaluateDocumentCompleteness(requiredDocs, checkedDocs);
    if (!completeness.isComplete) {
      return res.status(400).json({ error: 'All required checklist items must be checked before resubmitting.' });
    }
    if (req.body?.permit_expiry_date) {
      try {
        computeComplianceMetrics({ permitExpiryDate: req.body.permit_expiry_date });
        db.prepare('UPDATE msme_profiles SET permit_expiry_date = ? WHERE msme_id = ?').run(
          String(req.body.permit_expiry_date).trim(),
          existing.msme_id
        );
      } catch {
        return res.status(400).json({ error: 'Invalid permit expiry date.' });
      }
    }

    db.prepare(
      `UPDATE clearance_applications
       SET checked_docs_json = ?, completeness_pct = ?, is_complete = 1, status = 'Submitted',
           staff_remarks = 'Resubmitted by applicant for re-evaluation.'
       WHERE app_id = ?`
    ).run(JSON.stringify(completeness.matchedDocs), completeness.completenessPct, appId);

    const updated = db.prepare(`${baseSelectSql} WHERE a.app_id = ?`).get(appId);
    return res.json({ application: hydrateApplication(updated, getManilaToday()) });
  });

  // Staff/Admin compliance queue review & status update
  app.patch('/api/applications/:id/review', requireRole('admin', 'staff'), (req, res) => {
    const appId = Number(req.params.id);
    const { status, staff_remarks, permit_expiry_date } = req.body || {};
    if (!ALLOWED_STATUSES.includes(status)) {
      return res.status(400).json({ error: `Status must be one of: ${ALLOWED_STATUSES.join(', ')}` });
    }

    const existing = db.prepare(`${baseSelectSql} WHERE a.app_id = ?`).get(appId);
    if (!existing) {
      return res.status(404).json({ error: 'Application not found.' });
    }

    if (permit_expiry_date) {
      try {
        computeComplianceMetrics({ permitExpiryDate: permit_expiry_date });
        db.prepare('UPDATE msme_profiles SET permit_expiry_date = ? WHERE msme_id = ?').run(
          String(permit_expiry_date).trim(),
          existing.msme_id
        );
      } catch {
        return res.status(400).json({ error: 'Invalid permit expiry date.' });
      }
    }

    const nowIso = new Date().toISOString();
    const issuedAt = status === 'Pre-Screened' ? existing.issued_at || nowIso : null;

    db.prepare(
      `UPDATE clearance_applications
       SET status = ?, staff_remarks = ?, reviewed_by = ?, reviewed_at = ?, issued_at = ?
       WHERE app_id = ?`
    ).run(
      status,
      String(staff_remarks || '').trim(),
      req.session.user.user_id,
      nowIso,
      issuedAt,
      appId
    );

    const updated = db.prepare(`${baseSelectSql} WHERE a.app_id = ?`).get(appId);
    return res.json({ application: hydrateApplication(updated, getManilaToday()) });
  });

  // QR Slip data + generated SVG/DataURL QR image
  app.get('/api/applications/:id/slip', requireAuth, async (req, res) => {
    const appId = Number(req.params.id);
    const row = db.prepare(`${baseSelectSql} WHERE a.app_id = ?`).get(appId);
    if (!row) {
      return res.status(404).json({ error: 'Application not found.' });
    }
    if (req.session.user.role === 'msme' && row.owner_user_id !== req.session.user.user_id) {
      return res.status(403).json({ error: 'You can only view your own clearance slip.' });
    }
    const hydrated = hydrateApplication(row, getManilaToday());
    const verifyUrl = `${getBaseUrl(req)}/verify/${hydrated.verification_token}`;
    const qrDataUrl = await QRCode.toDataURL(verifyUrl, { width: 220, margin: 1 });
    return res.json({ application: hydrated, verifyUrl, qrDataUrl });
  });

  // CSV Export (Staff / Admin)
  app.get('/api/reports/export.csv', requireRole('admin', 'staff'), (req, res) => {
    const { barangay, category_id, status } = req.query;
    const where = [];
    const params = [];

    if (barangay) {
      where.push('m.barangay = ?');
      params.push(String(barangay));
    }
    if (category_id) {
      where.push('m.category_id = ?');
      params.push(Number(category_id));
    }

    const sql = `${baseSelectSql} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY a.app_id DESC`;
    let apps = db.prepare(sql).all(...params).map(r => hydrateApplication(r, getManilaToday()));
    if (status && ALLOWED_STATUSES.includes(String(status))) {
      apps = apps.filter(a => a.status === String(status));
    }

    const headers = [
      'Reference Code',
      'Business Name',
      'Owner Name',
      'Barangay',
      'Category',
      'Completeness (%)',
      'Status',
      'Permit Expiry Date',
      'Days Remaining',
      'Compliance State',
      'Estimated Penalty (PHP)',
      'Reviewed By',
      'Staff Remarks'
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
          a.permit_expiry_date,
          a.compliance.daysRemaining,
          a.compliance.complianceState,
          a.compliance.estimatedPenalty.toFixed(2),
          a.reviewed_by_name || '',
          a.staff_remarks
        ]
          .map(toCsvCell)
          .join(',')
      )
    ];

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="msme_compliance_report.csv"');
    return res.send(lines.join('\r\n'));
  });

  // Public QR / Reference Verification API (No login required!)
  app.get('/api/public/verify/:tokenOrRef', async (req, res) => {
    const key = String(req.params.tokenOrRef || '').trim();
    if (!key) {
      return res.status(400).json({ error: 'Verification token or reference code is required.' });
    }
    const row = db
      .prepare(`${baseSelectSql} WHERE a.verification_token = ? OR UPPER(a.reference_code) = UPPER(?)`)
      .get(key, key);
    if (!row) {
      return res.status(404).json({ valid: false, error: 'Clearance record not found.' });
    }
    const hydrated = hydrateApplication(row, getManilaToday());
    const verifyUrl = `${getBaseUrl(req)}/verify/${hydrated.verification_token}`;
    const qrDataUrl = await QRCode.toDataURL(verifyUrl, { width: 180, margin: 1 });
    return res.json({
      valid: hydrated.status === 'Pre-Screened',
      verified_at: new Date().toISOString(),
      verifyUrl,
      qrDataUrl,
      record: {
        reference_code: hydrated.reference_code,
        verification_token: hydrated.verification_token,
        business_name: hydrated.business_name,
        owner_name: hydrated.owner_name,
        barangay: hydrated.barangay,
        address: hydrated.address,
        category_name: hydrated.category_name,
        status: hydrated.status,
        completeness_pct: hydrated.completeness_pct,
        permit_expiry_date: hydrated.permit_expiry_date,
        compliance: hydrated.compliance,
        reviewed_by_name: hydrated.reviewed_by_name,
        reviewed_at: hydrated.reviewed_at,
        issued_at: hydrated.issued_at,
        staff_remarks: hydrated.staff_remarks
      }
    });
  });

  // Serve static frontend assets
  const publicDir = path.join(__dirname, 'public');
  app.use(express.static(publicDir));

  // Public /verify/:token route serves the same SPA which auto-opens the Public Verification view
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
