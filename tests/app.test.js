const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const { createApp } = require('../server');
const {
  evaluateDocumentCompleteness,
  computeComplianceMetrics,
  getEffectiveStatus
} = require('../src/rules');

function startTestServer() {
  const { app, db } = createApp({ dbPath: ':memory:' });
  return new Promise(resolve => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        db,
        close: () =>
          new Promise(r => {
            server.close(() => {
              db.close();
              r();
            });
          })
      });
    });
  });
}

class CookieClient {
  constructor(baseUrl) {
    this.baseUrl = baseUrl;
    this.cookie = '';
  }

  async request(path, options = {}) {
    const headers = { ...(options.headers || {}) };
    if (this.cookie) headers.cookie = this.cookie;
    let body = options.body;
    if (body && typeof body !== 'string') {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(body);
    }
    const res = await fetch(`${this.baseUrl}${path}`, {
      method: options.method || 'GET',
      headers,
      body
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) {
      this.cookie = setCookie.split(';')[0];
    }
    const ct = res.headers.get('content-type') || '';
    const data = ct.includes('application/json') ? await res.json() : await res.text();
    return { status: res.status, headers: res.headers, data };
  }
}

test('Document completeness checker computes percentage and missing docs', () => {
  const required = ['Valid ID', 'DTI Registration', 'Barangay Residency'];
  const partial = evaluateDocumentCompleteness(required, ['Valid ID']);
  assert.equal(partial.isComplete, false);
  assert.equal(partial.completenessPct, 33);
  assert.deepEqual(partial.missingDocs, ['DTI Registration', 'Barangay Residency']);

  const full = evaluateDocumentCompleteness(required, required);
  assert.equal(full.isComplete, true);
  assert.equal(full.completenessPct, 100);
  assert.deepEqual(full.missingDocs, []);
});

test('Compliance calculator computes compliant, due soon, and overdue penalties', () => {
  const compliant = computeComplianceMetrics({
    permitExpiryDate: '2026-08-01',
    baseFee: 500,
    monthlyPenaltyRate: 0.25,
    referenceDate: '2026-05-01'
  });
  assert.equal(compliant.complianceState, 'Compliant');
  assert.equal(compliant.estimatedPenalty, 0);

  const dueSoon = computeComplianceMetrics({
    permitExpiryDate: '2026-05-15',
    baseFee: 500,
    monthlyPenaltyRate: 0.25,
    referenceDate: '2026-05-01'
  });
  assert.equal(dueSoon.complianceState, 'Due Soon');
  assert.equal(dueSoon.daysRemaining, 14);

  const overdue = computeComplianceMetrics({
    permitExpiryDate: '2026-03-17',
    baseFee: 500,
    monthlyPenaltyRate: 0.25,
    referenceDate: '2026-05-01'
  });
  assert.equal(overdue.complianceState, 'Overdue');
  assert.equal(overdue.daysOverdue, 45);
  assert.equal(overdue.monthsOverdue, 2);
  assert.equal(overdue.estimatedPenalty, 250);
  assert.equal(getEffectiveStatus('Pre-Screened', -1), 'Expired');
});

test('End-to-end RBAC, MSME submission, staff review, QR slip, public verify, and CSV export', async () => {
  const srv = await startTestServer();
  try {
    const anon = new CookieClient(srv.baseUrl);
    const msme = new CookieClient(srv.baseUrl);
    const staff = new CookieClient(srv.baseUrl);

    // Unauthenticated private route blocked
    const unauth = await anon.request('/api/applications');
    assert.equal(unauth.status, 401);

    // Public verification works without login
    const pubValid = await anon.request('/api/public/verify/MSME-2026-DEMO01');
    assert.equal(pubValid.status, 200);
    assert.equal(pubValid.data.valid, true);
    assert.equal(pubValid.data.record.status, 'Pre-Screened');

    const pubExpired = await anon.request('/api/public/verify/MSME-2026-DEMO03');
    assert.equal(pubExpired.status, 200);
    assert.equal(pubExpired.data.valid, false);
    assert.equal(pubExpired.data.record.status, 'Expired');

    const pubMissing = await anon.request('/api/public/verify/DOES-NOT-EXIST');
    assert.equal(pubMissing.status, 404);

    // MSME login and incomplete submission blocked
    const loginMsme = await msme.request('/api/auth/login', {
      method: 'POST',
      body: { email: 'msme@cabuyao.local', password: 'Msme123!' }
    });
    assert.equal(loginMsme.status, 200);

    const cats = await msme.request('/api/categories');
    const firstCat = cats.data.categories[0];

    const badApp = await msme.request('/api/applications', {
      method: 'POST',
      body: {
        business_name: 'Test Store',
        owner_name: 'Juan Dela Cruz',
        barangay: 'Banay-banay',
        address: 'Lot 1 Block 2',
        contact_number: '09171234567',
        category_id: firstCat.category_id,
        permit_expiry_date: '2027-06-30',
        checked_docs: [firstCat.required_docs[0]]
      }
    });
    assert.equal(badApp.status, 400);

    // Complete submission succeeds
    const goodApp = await msme.request('/api/applications', {
      method: 'POST',
      body: {
        business_name: 'Test Store Complete',
        owner_name: 'Juan Dela Cruz',
        barangay: 'Banay-banay',
        address: 'Lot 1 Block 2',
        contact_number: '09171234567',
        category_id: firstCat.category_id,
        permit_expiry_date: '2027-06-30',
        checked_docs: firstCat.required_docs
      }
    });
    assert.equal(goodApp.status, 201);
    const createdId = goodApp.data.application.app_id;
    const refCode = goodApp.data.application.reference_code;

    // MSME cannot review applications or export CSV
    const forbiddenReview = await msme.request(`/api/applications/${createdId}/review`, {
      method: 'PATCH',
      body: { status: 'Pre-Screened', staff_remarks: 'Bypass attempt' }
    });
    assert.equal(forbiddenReview.status, 403);

    const forbiddenCsv = await msme.request('/api/reports/export.csv');
    assert.equal(forbiddenCsv.status, 403);

    // Staff login, approve clearance, generate QR slip, verify publicly, export CSV
    const loginStaff = await staff.request('/api/auth/login', {
      method: 'POST',
      body: { email: 'staff@cabuyao.local', password: 'Staff123!' }
    });
    assert.equal(loginStaff.status, 200);

    const approved = await staff.request(`/api/applications/${createdId}/review`, {
      method: 'PATCH',
      body: { status: 'Pre-Screened', staff_remarks: 'Verified complete.' }
    });
    assert.equal(approved.status, 200);
    assert.equal(approved.data.application.status, 'Pre-Screened');

    const slip = await msme.request(`/api/applications/${createdId}/slip`);
    assert.equal(slip.status, 200);
    assert.ok(slip.data.qrDataUrl.startsWith('data:image/png;base64,'));
    assert.ok(slip.data.verifyUrl.includes('/verify/'));

    const verifiedAfter = await anon.request(`/api/public/verify/${refCode}`);
    assert.equal(verifiedAfter.status, 200);
    assert.equal(verifiedAfter.data.valid, true);

    const csvRes = await staff.request('/api/reports/export.csv?barangay=Banay-banay');
    assert.equal(csvRes.status, 200);
    assert.ok(csvRes.data.includes(refCode));
  } finally {
    await srv.close();
  }
});
