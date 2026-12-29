const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const { createApp } = require('../server');
const {
  checkApplicationCompleteness,
  computeRenewalMetrics,
  isSlipValid
} = require('../src/rules');

function startTestServer() {
  const tempUploads = fs.mkdtempSync(path.join(os.tmpdir(), 'msme-test-uploads-'));
  const { app, db } = createApp({ dbPath: ':memory:', uploadDir: tempUploads });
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
              fs.rmSync(tempUploads, { recursive: true, force: true });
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

  async request(reqPath, options = {}) {
    const headers = { ...(options.headers || {}) };
    if (this.cookie) headers.cookie = this.cookie;
    let body = options.body;
    const isForm = typeof FormData !== 'undefined' && body instanceof FormData;
    if (body && !isForm && typeof body !== 'string') {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(body);
    }
    const res = await fetch(`${this.baseUrl}${reqPath}`, {
      method: options.method || 'GET',
      headers,
      body
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) this.cookie = setCookie.split(';')[0];
    const ct = res.headers.get('content-type') || '';
    const data = ct.includes('application/json') ? await res.json() : await res.text();
    return { status: res.status, headers: res.headers, data };
  }
}

test('RequirementItem completeness checker identifies missing mandatory documents', () => {
  const items = [
    { item_id: 1, description: 'Valid ID', is_mandatory: 1 },
    { item_id: 2, description: 'DTI Registration', is_mandatory: 1 },
    { item_id: 3, description: 'Optional Sketch', is_mandatory: 0 }
  ];
  const partial = checkApplicationCompleteness(items, [{ item_id: 1, is_provided: 1, file_path: 'a.pdf' }]);
  assert.equal(partial.isComplete, false);
  assert.equal(partial.completenessPct, 50);
  assert.deepEqual(partial.missingItems, ['DTI Registration']);

  const full = checkApplicationCompleteness(items, [
    { item_id: 1, is_provided: 1, file_path: 'a.pdf' },
    { item_id: 2, is_provided: 1, file_path: 'b.pdf' }
  ]);
  assert.equal(full.isComplete, true);
  assert.equal(full.completenessPct, 100);
  assert.deepEqual(full.missingItems, []);
});

test('RenewalCalculator and ClearanceSlip.isValid() compute countdowns and validity', () => {
  const compliant = computeRenewalMetrics({
    permitExpiryDate: '2026-08-01',
    baseFee: 500,
    surchargeRate: 0.25,
    referenceDate: '2026-05-01'
  });
  assert.equal(compliant.complianceState, 'Compliant');
  assert.equal(compliant.daysOverdue, 0);
  assert.equal(compliant.estimatedPenalty, 0);

  const overdue = computeRenewalMetrics({
    permitExpiryDate: '2026-03-17',
    baseFee: 500,
    surchargeRate: 0.25,
    referenceDate: '2026-05-01'
  });
  assert.equal(overdue.complianceState, 'Overdue');
  assert.equal(overdue.daysOverdue, 45);
  assert.equal(overdue.monthsOverdue, 2);
  assert.equal(overdue.estimatedPenalty, 250);

  assert.equal(isSlipValid('Pre-Screened', '2026-06-01', '2026-05-01'), true);
  assert.equal(isSlipValid('Pre-Screened', '2026-04-01', '2026-05-01'), false);
  assert.equal(isSlipValid('For Revision', '2026-06-01', '2026-05-01'), false);
});

test('Real-input flow: No demo rows, MSME self-registers, Admin creates Staff, attachments, QR slip, CSV', async () => {
  const srv = await startTestServer();
  try {
    const anon = new CookieClient(srv.baseUrl);
    const msme = new CookieClient(srv.baseUrl);
    const staff = new CookieClient(srv.baseUrl);
    const admin = new CookieClient(srv.baseUrl);

    // Unregistered reference lookup returns 404 (no fake demo records)
    const missingVerify = await anon.request('/api/public/verify/MSME-2026-DEMO01');
    assert.equal(missingVerify.status, 404);

    // Admin logs in and creates a real Compliance Staff account
    const adminLogin = await admin.request('/api/auth/login', {
      method: 'POST',
      body: { email: 'admin@cabuyao.local', password: 'Admin123!' }
    });
    assert.equal(adminLogin.status, 200);

    const emptyQueue = await admin.request('/api/applications');
    assert.equal(emptyQueue.status, 200);
    assert.equal(emptyQueue.data.applications.length, 0);

    const createStaff = await admin.request('/api/users', {
      method: 'POST',
      body: {
        full_name: 'Ana Reyes',
        email: 'ana.staff@cabuyao.gov.ph',
        password: 'StaffPassword123',
        role: 'staff',
        position: 'Compliance Officer',
        barangay: 'Banay-banay'
      }
    });
    assert.equal(createStaff.status, 201);
    assert.equal(createStaff.data.user.role, 'staff');

    // Real MSME user self-registers
    const regMsme = await msme.request('/api/auth/register', {
      method: 'POST',
      body: {
        full_name: 'Pedro Santos',
        email: 'pedro@santosbakery.ph',
        password: 'Password123',
        barangay: 'Banay-banay',
        contact_no: '09171112233'
      }
    });
    assert.equal(regMsme.status, 201);

    const cats = await msme.request('/api/categories');
    const firstCat = cats.data.categories[0];

    const bizRes = await msme.request('/api/businesses', {
      method: 'POST',
      body: {
        business_name: 'Santos Neighborhood Bakery',
        barangay: 'Banay-banay',
        address: 'Block 2 Lot 5 Katapatan Homes',
        category_id: firstCat.category_id,
        permit_expiry: '2027-08-01'
      }
    });
    assert.equal(bizRes.status, 201);
    const bizId = bizRes.data.business.business_id;

    const updatedBiz = await msme.request(`/api/businesses/${bizId}`, {
      method: 'PATCH',
      body: { business_name: 'Santos Neighborhood Bakery & Cafe' }
    });
    assert.equal(updatedBiz.status, 200);

    const draftRes = await msme.request('/api/applications/draft', {
      method: 'POST',
      body: { business_id: bizId }
    });
    assert.equal(draftRes.status, 201);
    const appId = draftRes.data.application.application_id;
    const refCode = draftRes.data.application.reference_code;

    // Attach 1 file -> submit blocked
    const fdOne = new FormData();
    fdOne.append('item_id', String(firstCat.requirement_items[0].item_id));
    fdOne.append('file', new Blob(['dummy pdf content'], { type: 'application/pdf' }), 'id.pdf');
    const upOne = await msme.request(`/api/applications/${appId}/documents`, { method: 'POST', body: fdOne });
    assert.equal(upOne.status, 200);
    assert.equal(upOne.data.application.is_complete, false);

    const blockedSubmit = await msme.request(`/api/applications/${appId}/submit`, { method: 'POST', body: {} });
    assert.equal(blockedSubmit.status, 400);

    // Attach remaining files -> submit succeeds
    for (let i = 1; i < firstCat.requirement_items.length; i++) {
      const fd = new FormData();
      fd.append('item_id', String(firstCat.requirement_items[i].item_id));
      fd.append('file', new Blob([`doc ${i}`], { type: 'application/pdf' }), `doc_${i}.pdf`);
      const up = await msme.request(`/api/applications/${appId}/documents`, { method: 'POST', body: fd });
      assert.equal(up.status, 200);
    }

    const submitOk = await msme.request(`/api/applications/${appId}/submit`, { method: 'POST', body: {} });
    assert.equal(submitOk.status, 200);
    assert.equal(submitOk.data.application.status, 'Submitted');

    // No QR slip before Pre-Screened
    const slipBeforeApprove = await msme.request(`/api/applications/${appId}/slip`);
    assert.equal(slipBeforeApprove.status, 409);

    // Newly created Staff user logs in and reviews
    const staffLogin = await staff.request('/api/auth/login', {
      method: 'POST',
      body: { email: 'ana.staff@cabuyao.gov.ph', password: 'StaffPassword123' }
    });
    assert.equal(staffLogin.status, 200);

    const approveRes = await staff.request(`/api/applications/${appId}/review`, {
      method: 'PATCH',
      body: { status: 'Pre-Screened', remarks: 'All documents verified.' }
    });
    assert.equal(approveRes.status, 200);
    assert.equal(approveRes.data.application.status, 'Pre-Screened');
    assert.ok(approveRes.data.application.clearance_slip);

    const slipOk = await msme.request(`/api/applications/${appId}/slip`);
    assert.equal(slipOk.status, 200);
    assert.ok(slipOk.data.qrDataUrl.startsWith('data:image/png;base64,'));

    // Public verification succeeds for the real submitted application
    const verifyNew = await anon.request(`/api/public/verify/${refCode}`);
    assert.equal(verifyNew.status, 200);
    assert.equal(verifyNew.data.valid, true);
    assert.equal(verifyNew.data.record.business_name, 'Santos Neighborhood Bakery & Cafe');

    // Admin updates PenaltyRule & exports CSV
    const ruleRes = await admin.request('/api/penalty-rules', {
      method: 'POST',
      body: { surcharge_rate: 0.3, effective_from: '2026-01-01', notes: 'Updated 30% rate' }
    });
    assert.equal(ruleRes.status, 201);

    const csvRes = await admin.request('/api/reports/export.csv?barangay=Banay-banay');
    assert.equal(csvRes.status, 200);
    assert.ok(csvRes.data.includes(refCode));
  } finally {
    await srv.close();
  }
});
