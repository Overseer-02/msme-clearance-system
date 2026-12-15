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

function initDatabase(dbPath) {
  const resolved = dbPath || path.join(__dirname, '..', 'data', 'msme_clearance.sqlite');
  if (resolved !== ':memory:') {
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
  }

  const db = new DatabaseSync(resolved);
  db.exec('PRAGMA foreign_keys = ON;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      user_id INTEGER PRIMARY KEY AUTOINCREMENT,
      full_name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('admin', 'staff', 'msme')),
      barangay TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS business_categories (
      category_id INTEGER PRIMARY KEY AUTOINCREMENT,
      category_name TEXT NOT NULL UNIQUE,
      base_fee REAL NOT NULL DEFAULT 500,
      monthly_penalty_rate REAL NOT NULL DEFAULT 0.25,
      required_docs_json TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS msme_profiles (
      msme_id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_user_id INTEGER NOT NULL,
      business_name TEXT NOT NULL,
      owner_name TEXT NOT NULL,
      barangay TEXT NOT NULL,
      address TEXT NOT NULL,
      contact_number TEXT NOT NULL,
      category_id INTEGER NOT NULL,
      permit_expiry_date TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (owner_user_id) REFERENCES users(user_id) ON DELETE CASCADE,
      FOREIGN KEY (category_id) REFERENCES business_categories(category_id)
    );

    CREATE TABLE IF NOT EXISTS clearance_applications (
      app_id INTEGER PRIMARY KEY AUTOINCREMENT,
      reference_code TEXT NOT NULL UNIQUE,
      verification_token TEXT NOT NULL UNIQUE,
      msme_id INTEGER NOT NULL,
      checked_docs_json TEXT NOT NULL,
      completeness_pct INTEGER NOT NULL DEFAULT 0,
      is_complete INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'Submitted'
        CHECK (status IN ('Submitted', 'For Revision', 'Pre-Screened', 'Expired')),
      staff_remarks TEXT DEFAULT '',
      reviewed_by INTEGER NULL,
      reviewed_at TEXT NULL,
      issued_at TEXT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (msme_id) REFERENCES msme_profiles(msme_id) ON DELETE CASCADE,
      FOREIGN KEY (reviewed_by) REFERENCES users(user_id)
    );
  `);

  seedInitialData(db);
  return db;
}

function seedInitialData(db) {
  const userCount = db.prepare('SELECT COUNT(*) AS cnt FROM users').get().cnt;
  if (userCount > 0) return;

  const insertUser = db.prepare(
    'INSERT INTO users (full_name, email, password_hash, role, barangay) VALUES (?, ?, ?, ?, ?)'
  );
  const adminId = insertUser.run(
    'Barangay Admin Coordinator',
    'admin@cabuyao.local',
    bcrypt.hashSync('Admin123!', 10),
    'admin',
    'Banay-banay'
  ).lastInsertRowid;

  const staffId = insertUser.run(
    'Maria Clara Santos',
    'staff@cabuyao.local',
    bcrypt.hashSync('Staff123!', 10),
    'staff',
    'Banay-banay'
  ).lastInsertRowid;

  const msmeUserId = insertUser.run(
    'Juan Dela Cruz',
    'msme@cabuyao.local',
    bcrypt.hashSync('Msme123!', 10),
    'msme',
    'Banay-banay'
  ).lastInsertRowid;

  const msmeUser2Id = insertUser.run(
    'Elena Reyes',
    'elena@cabuyao.local',
    bcrypt.hashSync('Msme123!', 10),
    'msme',
    'Sala'
  ).lastInsertRowid;

  const categories = [
    {
      name: 'Sari-Sari Store / Micro Retail',
      baseFee: 500,
      rate: 0.25,
      docs: [
        'Valid Government-Issued ID',
        'DTI Business Name Registration',
        'Proof of Barangay Residency / Address',
        'Lease Contract or Owner Consent'
      ]
    },
    {
      name: 'Food Stall / Carinderia / Beverage',
      baseFee: 800,
      rate: 0.25,
      docs: [
        'Valid Government-Issued ID',
        'DTI Business Name Registration',
        'Sanitary Permit / Food Handler Health Card',
        'Fire Safety Inspection Compliance'
      ]
    },
    {
      name: 'Service / Repair / Personal Care Shop',
      baseFee: 700,
      rate: 0.25,
      docs: [
        'Valid Government-Issued ID',
        'DTI Business Name Registration',
        'Proof of Barangay Residency / Address',
        'Fire Safety Inspection Compliance'
      ]
    },
    {
      name: 'Trading / Wholesale / Online Hub',
      baseFee: 1000,
      rate: 0.25,
      docs: [
        'Valid Government-Issued ID',
        'DTI or SEC Registration',
        'Proof of Business Location',
        'Prior Year Barangay Clearance'
      ]
    }
  ];

  const insertCat = db.prepare(
    'INSERT INTO business_categories (category_name, base_fee, monthly_penalty_rate, required_docs_json) VALUES (?, ?, ?, ?)'
  );
  const catIds = categories.map(c =>
    Number(insertCat.run(c.name, c.baseFee, c.rate, JSON.stringify(c.docs)).lastInsertRowid)
  );

  const today = getManilaToday();
  const insertMsme = db.prepare(`
    INSERT INTO msme_profiles
      (owner_user_id, business_name, owner_name, barangay, address, contact_number, category_id, permit_expiry_date)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const m1 = insertMsme.run(
    msmeUserId,
    'Dela Cruz Sari-Sari & Mini Mart',
    'Juan Dela Cruz',
    'Banay-banay',
    'Block 4 Lot 12 Katapatan Mutual Homes, Brgy. Banay-banay',
    '0917-555-0101',
    catIds[0],
    addDays(today, 180)
  ).lastInsertRowid;

  const m2 = insertMsme.run(
    msmeUserId,
    'Kuya Juan Grill & Silog Express',
    'Juan Dela Cruz',
    'Pulo',
    'National Highway, Brgy. Pulo, Cabuyao City',
    '0917-555-0102',
    catIds[1],
    addDays(today, 14)
  ).lastInsertRowid;

  const m3 = insertMsme.run(
    msmeUser2Id,
    'Reyes Tech & Appliance Repair',
    'Elena Reyes',
    'Sala',
    '128 Mabini St., Brgy. Sala, Cabuyao City',
    '0918-555-0203',
    catIds[2],
    addDays(today, -45)
  ).lastInsertRowid;

  const m4 = insertMsme.run(
    msmeUser2Id,
    'Laguna Prime General Trading',
    'Elena Reyes',
    'Mamatid',
    'Phase 2 Mabuhay City, Brgy. Mamatid, Cabuyao City',
    '0918-555-0204',
    catIds[3],
    addDays(today, -12)
  ).lastInsertRowid;

  const insertApp = db.prepare(`
    INSERT INTO clearance_applications
      (reference_code, verification_token, msme_id, checked_docs_json, completeness_pct, is_complete, status, staff_remarks, reviewed_by, reviewed_at, issued_at)
    VALUES (?, ?, ?, ?, 100, 1, ?, ?, ?, ?, ?)
  `);

  const nowIso = new Date().toISOString();
  insertApp.run(
    'MSME-2026-DEMO01',
    '11111111-1111-4111-8111-111111111101',
    m1,
    JSON.stringify(categories[0].docs),
    'Pre-Screened',
    'All 4 barangay clearance requirements verified and complete.',
    staffId,
    nowIso,
    nowIso
  );

  insertApp.run(
    'MSME-2026-DEMO02',
    generateVerificationToken(),
    m2,
    JSON.stringify(categories[1].docs),
    'Submitted',
    'Pending compliance officer review (permit due within 14 days).',
    null,
    null,
    null
  );

  insertApp.run(
    'MSME-2026-DEMO03',
    '11111111-1111-4111-8111-111111111103',
    m3,
    JSON.stringify(categories[2].docs),
    'Expired',
    'Previous clearance expired 45 days ago; renewal and surcharge assessment required.',
    adminId,
    nowIso,
    null
  );

  insertApp.run(
    generateReferenceCode(),
    generateVerificationToken(),
    m4,
    JSON.stringify(categories[3].docs),
    'For Revision',
    'Please update Prior Year Barangay Clearance copy with legible stamp.',
    staffId,
    nowIso,
    null
  );
}

module.exports = {
  initDatabase
};
