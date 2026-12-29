const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const { DatabaseSync } = require('node:sqlite');
const { getManilaToday } = require('./rules');

function initDatabase(dbPath, uploadDir) {
  const resolvedDb = dbPath || path.join(__dirname, '..', 'data', 'msme_clearance.sqlite');
  const resolvedUploads = uploadDir || path.join(__dirname, '..', 'uploads');
  if (resolvedDb !== ':memory:') {
    fs.mkdirSync(path.dirname(resolvedDb), { recursive: true });
  }
  fs.mkdirSync(resolvedUploads, { recursive: true });

  const db = new DatabaseSync(resolvedDb);
  db.exec('PRAGMA foreign_keys = ON;');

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

  seedEssentialConfig(db);
  return db;
}

/**
 * Seed only essential system configuration (initial Barangay Admin, default
 * business categories + checklists, and initial penalty rule).
 * No demo MSME businesses or sample applications are seeded.
 */
function seedEssentialConfig(db) {
  const userCount = db.prepare('SELECT COUNT(*) AS cnt FROM users').get().cnt;
  let adminId = null;

  if (userCount === 0) {
    const adminEmail = process.env.ADMIN_EMAIL || 'admin@cabuyao.local';
    const adminPass = process.env.ADMIN_PASSWORD || 'Admin123!';
    const adminName = process.env.ADMIN_NAME || 'Barangay Admin';
    const adminBarangay = process.env.ADMIN_BARANGAY || 'Banay-banay';

    adminId = Number(
      db
        .prepare(
          'INSERT INTO users (full_name, email, password_hash, role, contact_no, position, barangay) VALUES (?, ?, ?, ?, ?, ?, ?)'
        )
        .run(
          adminName,
          adminEmail,
          bcrypt.hashSync(adminPass, 10),
          'admin',
          '',
          'Barangay Administrator',
          adminBarangay
        ).lastInsertRowid
    );
  }

  const ruleCount = db.prepare('SELECT COUNT(*) AS cnt FROM penalty_rules').get().cnt;
  if (ruleCount === 0) {
    db.prepare(
      'INSERT INTO penalty_rules (surcharge_rate, effective_from, notes, updated_by) VALUES (?, ?, ?, ?)'
    ).run(0.25, getManilaToday(), 'Standard 25% monthly overdue renewal surcharge.', adminId);
  }

  const catCount = db.prepare('SELECT COUNT(*) AS cnt FROM business_categories').get().cnt;
  if (catCount === 0) {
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

    for (const c of categories) {
      const cid = Number(insertCat.run(c.name, c.baseFee).lastInsertRowid);
      for (const [desc, mand] of c.items) {
        insertItem.run(cid, desc, mand);
      }
    }
  }
}

module.exports = {
  initDatabase
};
