const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const { DatabaseSync } = require('node:sqlite');
const { generateReferenceCode, generateVerificationToken, getManilaToday } = require('./rules');

function addDays(yyyyMmDd, deltaDays) {
  const [y, m, d] = yyyyMmDd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

function ensureSampleUploadFiles(uploadDir) {
  fs.mkdirSync(uploadDir, { recursive: true });
  const sampleFile = path.join(uploadDir, 'sample-requirement.txt');
  if (!fs.existsSync(sampleFile)) {
    fs.writeFileSync(
      sampleFile,
      'Cabuyao Barangay MSME Pre-Screening Sample Requirement Document\nVerified placeholder for demo seed record.\n',
      'utf8'
    );
  }
  return 'sample-requirement.txt';
}

function initDatabase(dbPath, uploadDir) {
  const resolvedDb = dbPath || path.join(__dirname, '..', 'data', 'msme_clearance.sqlite');
  const resolvedUploads = uploadDir || path.join(__dirname, '..', 'uploads');
  if (resolvedDb !== ':memory:') {
    fs.mkdirSync(path.dirname(resolvedDb), { recursive: true });
  }
  const sampleFilename = ensureSampleUploadFiles(resolvedUploads);

  const db = new DatabaseSync(resolvedDb);
  db.exec('PRAGMA foreign_keys = ON;');

  // Upgrade seamlessly if pre-UML schema exists without penalty_rules / clearance_slips
  const hasPenaltyRules = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='penalty_rules'")
    .get();
  const hasLegacyApps = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='clearance_applications'")
    .get();
  if (hasLegacyApps && !hasPenaltyRules) {
    db.exec(`
      PRAGMA foreign_keys = OFF;
      DROP TABLE IF EXISTS clearance_slips;
      DROP TABLE IF EXISTS submitted_documents;
      DROP TABLE IF EXISTS clearance_applications;
      DROP TABLE IF EXISTS requirement_items;
      DROP TABLE IF EXISTS msme_profiles;
      DROP TABLE IF EXISTS business_categories;
      DROP TABLE IF EXISTS penalty_rules;
      DROP TABLE IF EXISTS users;
      PRAGMA foreign_keys = ON;
    `);
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      user_id INTEGER PRIMARY KEY AUTOINCREMENT,
      full_name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('admin', 'staff', 'msme')),
      contact_no TEXT DEFAULT '',
      position TEXT DEFAULT '',
      barangay TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS business_categories (
      category_id INTEGER PRIMARY KEY AUTOINCREMENT,
      category_name TEXT NOT NULL UNIQUE,
      base_fee REAL NOT NULL DEFAULT 500,
      is_active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS requirement_items (
      item_id INTEGER PRIMARY KEY AUTOINCREMENT,
      category_id INTEGER NOT NULL,
      description TEXT NOT NULL,
      is_mandatory INTEGER NOT NULL DEFAULT 1,
      FOREIGN KEY (category_id) REFERENCES business_categories(category_id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS penalty_rules (
      rule_id INTEGER PRIMARY KEY AUTOINCREMENT,
      surcharge_rate REAL NOT NULL DEFAULT 0.25,
      effective_from TEXT NOT NULL,
      notes TEXT DEFAULT '',
      updated_by INTEGER NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (updated_by) REFERENCES users(user_id)
    );

    CREATE TABLE IF NOT EXISTS businesses (
      business_id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_user_id INTEGER NOT NULL,
      category_id INTEGER NOT NULL,
      business_name TEXT NOT NULL,
      address TEXT NOT NULL,
      barangay TEXT NOT NULL,
      permit_expiry TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (owner_user_id) REFERENCES users(user_id) ON DELETE CASCADE,
      FOREIGN KEY (category_id) REFERENCES business_categories(category_id)
    );

    CREATE TABLE IF NOT EXISTS applications (
      application_id INTEGER PRIMARY KEY AUTOINCREMENT,
      reference_code TEXT NOT NULL UNIQUE,
      business_id INTEGER NOT NULL,
      submitted_at TEXT NULL,
      status TEXT NOT NULL DEFAULT 'Draft'
        CHECK (status IN ('Draft', 'Submitted', 'For Revision', 'Pre-Screened', 'Expired')),
      remarks TEXT DEFAULT '',
      reviewed_by INTEGER NULL,
      reviewed_at TEXT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (business_id) REFERENCES businesses(business_id) ON DELETE CASCADE,
      FOREIGN KEY (reviewed_by) REFERENCES users(user_id)
    );

    CREATE TABLE IF NOT EXISTS submitted_documents (
      document_id INTEGER PRIMARY KEY AUTOINCREMENT,
      application_id INTEGER NOT NULL,
      item_id INTEGER NOT NULL,
      file_path TEXT NOT NULL,
      original_name TEXT NOT NULL,
      mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
      is_provided INTEGER NOT NULL DEFAULT 1,
      uploaded_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (application_id, item_id),
      FOREIGN KEY (application_id) REFERENCES applications(application_id) ON DELETE CASCADE,
      FOREIGN KEY (item_id) REFERENCES requirement_items(item_id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS clearance_slips (
      slip_id INTEGER PRIMARY KEY AUTOINCREMENT,
      application_id INTEGER NOT NULL UNIQUE,
      verification_token TEXT NOT NULL UNIQUE,
      issued_at TEXT NOT NULL,
      valid_until TEXT NOT NULL,
      FOREIGN KEY (application_id) REFERENCES applications(application_id) ON DELETE CASCADE
    );
  `);

  seedInitialData(db, sampleFilename);
  return db;
}

function seedInitialData(db, sampleFilename) {
  const userCount = db.prepare('SELECT COUNT(*) AS cnt FROM users').get().cnt;
  if (userCount > 0) return;

  const insertUser = db.prepare(
    'INSERT INTO users (full_name, email, password_hash, role, contact_no, position, barangay) VALUES (?, ?, ?, ?, ?, ?, ?)'
  );
  const adminId = Number(
    insertUser.run(
      'Barangay Admin Coordinator',
      'admin@cabuyao.local',
      bcrypt.hashSync('Admin123!', 10),
      'admin',
      '0917-555-0001',
      'Barangay Administrator',
      'Banay-banay'
    ).lastInsertRowid
  );

  const staffId = Number(
    insertUser.run(
      'Maria Clara Santos',
      'staff@cabuyao.local',
      bcrypt.hashSync('Staff123!', 10),
      'staff',
      '0917-555-0002',
      'Business Compliance Officer',
      'Banay-banay'
    ).lastInsertRowid
  );

  const msme1Id = Number(
    insertUser.run(
      'Juan Dela Cruz',
      'msme@cabuyao.local',
      bcrypt.hashSync('Msme123!', 10),
      'msme',
      '0917-555-0101',
      '',
      'Banay-banay'
    ).lastInsertRowid
  );

  const msme2Id = Number(
    insertUser.run(
      'Elena Reyes',
      'elena@cabuyao.local',
      bcrypt.hashSync('Msme123!', 10),
      'msme',
      '0918-555-0203',
      '',
      'Sala'
    ).lastInsertRowid
  );

  const today = getManilaToday();
  db.prepare(
    'INSERT INTO penalty_rules (surcharge_rate, effective_from, notes, updated_by) VALUES (?, ?, ?, ?)'
  ).run(0.25, '2026-01-01', 'Standard 25% monthly overdue renewal surcharge per Cabuyao Barangay Ordinance.', adminId);

  const categories = [
    {
      name: 'Sari-Sari Store / Micro Retail',
      baseFee: 500,
      items: [
        ['Valid Government-Issued ID', 1],
        ['DTI Business Name Registration', 1],
        ['Proof of Barangay Residency / Address', 1],
        ['Lease Contract or Owner Consent', 1]
      ]
    },
    {
      name: 'Food Stall / Carinderia / Beverage',
      baseFee: 800,
      items: [
        ['Valid Government-Issued ID', 1],
        ['DTI Business Name Registration', 1],
        ['Sanitary Permit / Food Handler Health Card', 1],
        ['Fire Safety Inspection Compliance', 1]
      ]
    },
    {
      name: 'Service / Repair / Personal Care Shop',
      baseFee: 700,
      items: [
        ['Valid Government-Issued ID', 1],
        ['DTI Business Name Registration', 1],
        ['Proof of Barangay Residency / Address', 1],
        ['Fire Safety Inspection Compliance', 1]
      ]
    },
    {
      name: 'Trading / Wholesale / Online Hub',
      baseFee: 1000,
      items: [
        ['Valid Government-Issued ID', 1],
        ['DTI or SEC Registration', 1],
        ['Proof of Business Location', 1],
        ['Prior Year Barangay Clearance', 1]
      ]
    }
  ];

  const insertCat = db.prepare('INSERT INTO business_categories (category_name, base_fee) VALUES (?, ?)');
  const insertItem = db.prepare('INSERT INTO requirement_items (category_id, description, is_mandatory) VALUES (?, ?, ?)');

  const catData = categories.map(c => {
    const cid = Number(insertCat.run(c.name, c.baseFee).lastInsertRowid);
    const itemIds = c.items.map(([desc, mand]) => Number(insertItem.run(cid, desc, mand).lastInsertRowid));
    return { categoryId: cid, itemIds };
  });

  const insertBiz = db.prepare(
    'INSERT INTO businesses (owner_user_id, category_id, business_name, address, barangay, permit_expiry) VALUES (?, ?, ?, ?, ?, ?)'
  );

  const b1 = Number(
    insertBiz.run(
      msme1Id,
      catData[0].categoryId,
      'Dela Cruz Sari-Sari & Mini Mart',
      'Block 4 Lot 12 Katapatan Mutual Homes, Brgy. Banay-banay',
      'Banay-banay',
      addDays(today, 180)
    ).lastInsertRowid
  );

  const b2 = Number(
    insertBiz.run(
      msme1Id,
      catData[1].categoryId,
      'Kuya Juan Grill & Silog Express',
      'National Highway, Brgy. Pulo, Cabuyao City',
      'Pulo',
      addDays(today, 14)
    ).lastInsertRowid
  );

  const b3 = Number(
    insertBiz.run(
      msme2Id,
      catData[2].categoryId,
      'Reyes Tech & Appliance Repair',
      '128 Mabini St., Brgy. Sala, Cabuyao City',
      'Sala',
      addDays(today, -45)
    ).lastInsertRowid
  );

  const b4 = Number(
    insertBiz.run(
      msme2Id,
      catData[3].categoryId,
      'Laguna Prime General Trading',
      'Phase 2 Mabuhay City, Brgy. Mamatid, Cabuyao City',
      'Mamatid',
      addDays(today, -12)
    ).lastInsertRowid
  );

  const insertApp = db.prepare(
    'INSERT INTO applications (reference_code, business_id, submitted_at, status, remarks, reviewed_by, reviewed_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
  );
  const insertDoc = db.prepare(
    'INSERT INTO submitted_documents (application_id, item_id, file_path, original_name, mime_type, is_provided) VALUES (?, ?, ?, ?, ?, 1)'
  );
  const insertSlip = db.prepare(
    'INSERT INTO clearance_slips (application_id, verification_token, issued_at, valid_until) VALUES (?, ?, ?, ?)'
  );

  const nowIso = new Date().toISOString();

  // App 1: Pre-Screened with issued ClearanceSlip
  const a1 = Number(
    insertApp.run(
      'MSME-2026-DEMO01',
      b1,
      nowIso,
      'Pre-Screened',
      'All 4 attached documents verified complete.',
      staffId,
      nowIso
    ).lastInsertRowid
  );
  catData[0].itemIds.forEach((itemId, idx) =>
    insertDoc.run(a1, itemId, sampleFilename, `requirement_${idx + 1}.txt`, 'text/plain')
  );
  insertSlip.run(a1, '11111111-1111-4111-8111-111111111101', nowIso, addDays(today, 180));

  // App 2: Submitted (waiting in Compliance Staff queue, NO QR slip yet)
  const a2 = Number(
    insertApp.run(
      'MSME-2026-DEMO02',
      b2,
      nowIso,
      'Submitted',
      'Pending compliance officer review (permit due within 14 days).',
      null,
      null
    ).lastInsertRowid
  );
  catData[1].itemIds.forEach((itemId, idx) =>
    insertDoc.run(a2, itemId, sampleFilename, `requirement_${idx + 1}.txt`, 'text/plain')
  );

  // App 3: Expired (had a ClearanceSlip whose validUntil has passed)
  const a3 = Number(
    insertApp.run(
      'MSME-2026-DEMO03',
      b3,
      nowIso,
      'Expired',
      'Clearance expired 45 days ago; renewal and surcharge assessment required.',
      adminId,
      nowIso
    ).lastInsertRowid
  );
  catData[2].itemIds.forEach((itemId, idx) =>
    insertDoc.run(a3, itemId, sampleFilename, `requirement_${idx + 1}.txt`, 'text/plain')
  );
  insertSlip.run(a3, '11111111-1111-4111-8111-111111111103', nowIso, addDays(today, -45));

  // App 4: For Revision (Compliance Staff returned it with remarks)
  const a4 = Number(
    insertApp.run(
      generateReferenceCode(),
      b4,
      nowIso,
      'For Revision',
      'Please re-attach a clearer copy of your Prior Year Barangay Clearance.',
      staffId,
      nowIso
    ).lastInsertRowid
  );
  catData[3].itemIds.forEach((itemId, idx) =>
    insertDoc.run(a4, itemId, sampleFilename, `requirement_${idx + 1}.txt`, 'text/plain')
  );
}

module.exports = {
  initDatabase
};
