const state = {
  user: null,
  categories: [],
  applications: [],
  today: ''
};

const $ = id => document.getElementById(id);

function showToast(message, type = 'info') {
  const el = $('toast');
  el.textContent = message;
  el.className = `toast ${type}`;
  el.classList.remove('hidden');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => el.classList.add('hidden'), 3800);
}

async function api(url, options = {}) {
  const opts = {
    headers: { 'Content-Type': 'application/json' },
    ...options
  };
  if (opts.body && typeof opts.body !== 'string') {
    opts.body = JSON.stringify(opts.body);
  }
  const res = await fetch(url, opts);
  const contentType = res.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await res.json() : await res.text();
  if (!res.ok) {
    const errMsg = (data && data.error) || `Request failed (${res.status})`;
    throw new Error(errMsg);
  }
  return data;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatPhp(num) {
  return '₱' + Number(num || 0).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function statusBadge(status) {
  const map = {
    'Pre-Screened': 'badge-success',
    'Submitted': 'badge-info',
    'For Revision': 'badge-warning',
    'Expired': 'badge-danger'
  };
  return `<span class="badge ${map[status] || 'badge-neutral'}">${escapeHtml(status)}</span>`;
}

function complianceBadge(c) {
  if (!c) return '';
  if (c.complianceState === 'Overdue') {
    return `<span class="badge badge-danger">${c.daysOverdue}d Overdue</span>`;
  }
  if (c.complianceState === 'Due Soon') {
    return `<span class="badge badge-warning">${c.daysRemaining}d Left</span>`;
  }
  return `<span class="badge badge-success">${c.daysRemaining}d Left</span>`;
}

function showView(viewId) {
  ['authView', 'verifyView', 'msmeView', 'staffView'].forEach(id => {
    $(id).classList.toggle('hidden', id !== viewId);
  });
}

function updateTopbar() {
  const chip = $('userChip');
  if (!state.user) {
    chip.classList.add('hidden');
    return;
  }
  chip.classList.remove('hidden');
  $('userNameText').textContent = state.user.full_name;
  $('userRoleBadge').textContent = state.user.role;
}

async function loadCategories() {
  const data = await api('/api/categories');
  state.categories = data.categories;

  // Populate MSME form select
  const appCat = $('appCategory');
  appCat.innerHTML = state.categories
    .map(c => `<option value="${c.category_id}">${escapeHtml(c.category_name)} (Fee: ${formatPhp(c.base_fee)})</option>`)
    .join('');

  // Populate Staff filter select
  const filterCat = $('filterCategory');
  filterCat.innerHTML =
    '<option value="">All Categories</option>' +
    state.categories.map(c => `<option value="${c.category_id}">${escapeHtml(c.category_name)}</option>`).join('');

  // Populate Admin categories list
  const listEl = $('existingCategoriesList');
  if (listEl) {
    listEl.innerHTML = state.categories
      .map(
        c => `
      <div class="app-card">
        <div class="app-card-title">${escapeHtml(c.category_name)}</div>
        <div class="app-card-meta">
          <span>Base Fee: <strong>${formatPhp(c.base_fee)}</strong></span>
          <span>Monthly Penalty: <strong>${Math.round(c.monthly_penalty_rate * 100)}%</strong></span>
        </div>
        <div class="muted">Checklist: ${c.required_docs.map(escapeHtml).join(' • ')}</div>
      </div>`
      )
      .join('');
  }

  renderChecklistForSelectedCategory();
}

function renderChecklistForSelectedCategory() {
  const catId = Number($('appCategory').value);
  const cat = state.categories.find(c => c.category_id === catId);
  const container = $('appChecklistItems');
  if (!cat) {
    container.innerHTML = '';
    return;
  }
  container.innerHTML = cat.required_docs
    .map(
      (doc, idx) => `
    <label class="check-item" for="chk_doc_${idx}">
      <input type="checkbox" id="chk_doc_${idx}" class="doc-check" value="${escapeHtml(doc)}" />
      <span>${escapeHtml(doc)}</span>
    </label>`
    )
    .join('');

  container.querySelectorAll('.doc-check').forEach(cb => {
    cb.addEventListener('change', refreshLivePreview);
  });
  refreshLivePreview();
}

async function refreshLivePreview() {
  const catId = Number($('appCategory').value);
  const expiry = $('appExpiry').value;
  const checked = Array.from(document.querySelectorAll('.doc-check:checked')).map(el => el.value);
  const cat = state.categories.find(c => c.category_id === catId);
  const total = cat ? cat.required_docs.length : 0;
  const pct = total === 0 ? 0 : Math.round((checked.length / total) * 100);

  $('checklistCountText').textContent = `${checked.length} / ${total} required`;
  $('checklistProgressBar').style.width = `${pct}%`;
  const pill = $('completenessPill');
  pill.textContent = `${pct}% Checked`;
  pill.className = `badge ${pct === 100 ? 'badge-success' : 'badge-warning'}`;

  const previewBox = $('liveCountdownBox');
  if (!expiry || !catId) {
    previewBox.classList.add('hidden');
    return;
  }

  try {
    const data = await api('/api/compliance/preview', {
      method: 'POST',
      body: { category_id: catId, permit_expiry_date: expiry, checked_docs: checked }
    });
    const c = data.compliance;
    if (!c) {
      previewBox.classList.add('hidden');
      return;
    }
    const cls = c.complianceState === 'Overdue' ? 'overdue' : c.complianceState === 'Due Soon' ? 'due-soon' : 'compliant';
    previewBox.className = `preview-box ${cls}`;
    previewBox.classList.remove('hidden');

    if (c.complianceState === 'Overdue') {
      previewBox.innerHTML = `
        <strong>Overdue by ${c.daysOverdue} day(s)</strong> (${c.monthsOverdue} month block${c.monthsOverdue > 1 ? 's' : ''})<br />
        Estimated Surcharge: <strong>${formatPhp(c.estimatedPenalty)}</strong>
        <span class="muted">(${formatPhp(c.baseFee)} &times; ${Math.round(c.monthlyPenaltyRate * 100)}% &times; ${c.monthsOverdue} mo)</span>`;
    } else if (c.complianceState === 'Due Soon') {
      previewBox.innerHTML = `<strong>Renewal Due Soon:</strong> ${c.daysRemaining} day(s) remaining before expiry (${c.permitExpiryDate}). No late penalty.`;
    } else {
      previewBox.innerHTML = `<strong>Compliant Timeline:</strong> ${c.daysRemaining} day(s) remaining until ${c.permitExpiryDate}. No late penalty.`;
    }
  } catch {
    previewBox.classList.add('hidden');
  }
}

async function loadMsmeApplications() {
  const data = await api('/api/applications');
  state.applications = data.applications;
  state.today = data.today;

  const totalPenalty = data.applications.reduce((sum, a) => sum + (a.compliance?.estimatedPenalty || 0), 0);
  $('msmeKpis').innerHTML = `
    <div class="kpi-card"><div class="kpi-label">My Applications</div><div class="kpi-value">${data.summary.total}</div><div class="kpi-sub">Total submissions</div></div>
    <div class="kpi-card"><div class="kpi-label">Pre-Screened</div><div class="kpi-value" style="color:var(--green)">${data.summary.pre_screened}</div><div class="kpi-sub">QR slip issued</div></div>
    <div class="kpi-card"><div class="kpi-label">Due Soon / Overdue</div><div class="kpi-value" style="color:var(--amber)">${data.summary.due_soon_count + data.summary.overdue_count}</div><div class="kpi-sub">Needs renewal attention</div></div>
    <div class="kpi-card"><div class="kpi-label">Est. Total Penalty</div><div class="kpi-value" style="color:var(--red)">${formatPhp(totalPenalty)}</div><div class="kpi-sub">Based on overdue days</div></div>
  `;

  const list = $('msmeAppsList');
  if (data.applications.length === 0) {
    list.innerHTML = '<p class="muted">No pre-screening applications yet. Complete the form on the left to submit your first MSME application.</p>';
    return;
  }

  list.innerHTML = data.applications
    .map(
      app => `
    <div class="app-card">
      <div class="app-card-top">
        <div>
          <div class="app-card-title">${escapeHtml(app.business_name)}</div>
          <div class="mono muted">${escapeHtml(app.reference_code)} • ${escapeHtml(app.category_name)}</div>
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end">
          ${complianceBadge(app.compliance)}
          ${statusBadge(app.status)}
        </div>
      </div>
      <div class="app-card-meta">
        <span>Brgy. ${escapeHtml(app.barangay)}</span>
        <span>Checklist: <strong>${app.completeness_pct}%</strong></span>
        <span>Expiry: <strong>${escapeHtml(app.permit_expiry_date)}</strong></span>
        <span>Est. Penalty: <strong>${formatPhp(app.compliance.estimatedPenalty)}</strong></span>
      </div>
      ${app.staff_remarks ? `<div class="app-card-remarks"><strong>Remarks:</strong> ${escapeHtml(app.staff_remarks)}</div>` : ''}
      <div class="app-card-actions">
        <button type="button" class="btn btn-primary btn-sm" onclick="openSlipModal(${app.app_id})">View QR Slip</button>
        ${
          app.status === 'For Revision'
            ? `<button type="button" class="btn btn-secondary btn-sm" onclick="resubmitApp(${app.app_id})">Resubmit Application</button>`
            : ''
        }
      </div>
    </div>`
    )
    .join('');
}

async function loadStaffQueue() {
  const params = new URLSearchParams();
  if ($('filterSearch').value.trim()) params.set('search', $('filterSearch').value.trim());
  if ($('filterBarangay').value) params.set('barangay', $('filterBarangay').value);
  if ($('filterCategory').value) params.set('category_id', $('filterCategory').value);
  if ($('filterStatus').value) params.set('status', $('filterStatus').value);

  const data = await api(`/api/applications?${params.toString()}`);
  state.applications = data.applications;
  state.today = data.today;

  $('staffKpis').innerHTML = `
    <div class="kpi-card"><div class="kpi-label">Filtered Applications</div><div class="kpi-value">${data.summary.total}</div><div class="kpi-sub">Across Cabuyao barangays</div></div>
    <div class="kpi-card"><div class="kpi-label">Pending Queue</div><div class="kpi-value" style="color:var(--blue)">${data.summary.submitted + data.summary.for_revision}</div><div class="kpi-sub">${data.summary.submitted} Submitted, ${data.summary.for_revision} Revision</div></div>
    <div class="kpi-card"><div class="kpi-label">Pre-Screened Valid</div><div class="kpi-value" style="color:var(--green)">${data.summary.pre_screened}</div><div class="kpi-sub">Active QR clearances</div></div>
    <div class="kpi-card"><div class="kpi-label">Overdue / Expired</div><div class="kpi-value" style="color:var(--red)">${data.summary.overdue_count}</div><div class="kpi-sub">${data.summary.expired} expired status</div></div>
  `;

  const tbody = $('staffQueueBody');
  if (data.applications.length === 0) {
    tbody.innerHTML = '<tr><td colspan="8" class="muted" style="text-align:center;padding:24px;">No MSME applications match the selected filters.</td></tr>';
    return;
  }

  tbody.innerHTML = data.applications
    .map(
      app => `
    <tr>
      <td class="mono"><strong>${escapeHtml(app.reference_code)}</strong></td>
      <td>
        <strong>${escapeHtml(app.business_name)}</strong><br />
        <span class="muted">${escapeHtml(app.owner_name)} • ${escapeHtml(app.contact_number)}</span>
      </td>
      <td>
        Brgy. ${escapeHtml(app.barangay)}<br />
        <span class="muted">${escapeHtml(app.category_name)}</span>
      </td>
      <td><span class="badge ${app.is_complete ? 'badge-success' : 'badge-warning'}">${app.completeness_pct}%</span></td>
      <td>
        <div>${escapeHtml(app.permit_expiry_date)}</div>
        ${complianceBadge(app.compliance)}
      </td>
      <td class="mono"><strong>${formatPhp(app.compliance.estimatedPenalty)}</strong></td>
      <td>${statusBadge(app.status)}</td>
      <td>
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          <button type="button" class="btn btn-primary btn-sm" onclick="openReviewModal(${app.app_id})">Review</button>
          <button type="button" class="btn btn-secondary btn-sm" onclick="openSlipModal(${app.app_id})">QR Slip</button>
        </div>
      </td>
    </tr>`
    )
    .join('');
}

window.openReviewModal = function openReviewModal(appId) {
  const app = state.applications.find(a => a.app_id === appId);
  if (!app) return;
  $('reviewAppId').value = app.app_id;
  $('reviewStatus').value = app.stored_status;
  $('reviewExpiry').value = app.permit_expiry_date;
  $('reviewRemarks').value = app.staff_remarks || '';
  $('reviewModalSummary').innerHTML = `
    <strong>${escapeHtml(app.business_name)}</strong> (${escapeHtml(app.reference_code)})<br />
    Owner: ${escapeHtml(app.owner_name)} • Brgy. ${escapeHtml(app.barangay)} • ${escapeHtml(app.category_name)}<br />
    Checked Docs (${app.checked_docs.length}/${app.required_docs.length}): ${app.checked_docs.map(escapeHtml).join(', ')}<br />
    Compliance: <strong>${escapeHtml(app.compliance.complianceState)}</strong> • Est. Penalty: <strong>${formatPhp(app.compliance.estimatedPenalty)}</strong>
  `;
  $('reviewModal').classList.remove('hidden');
};

window.openSlipModal = async function openSlipModal(appId) {
  try {
    const data = await api(`/api/applications/${appId}/slip`);
    const a = data.application;
    $('slipPrintArea').innerHTML = `
      <div class="slip-box">
        <div class="slip-header">
          <div class="city">Republic of the Philippines • City of Cabuyao, Laguna</div>
          <h3>BARANGAY MSME PRE-SCREENING CLEARANCE SLIP</h3>
          <div class="muted">Brgy. ${escapeHtml(a.barangay)} Business Compliance Verification Record</div>
        </div>
        <div class="slip-body">
          <div class="slip-details">
            <div><strong>Reference Code:</strong> <span class="mono">${escapeHtml(a.reference_code)}</span></div>
            <div><strong>Business Name:</strong> ${escapeHtml(a.business_name)}</div>
            <div><strong>Owner / Representative:</strong> ${escapeHtml(a.owner_name)}</div>
            <div><strong>Business Category:</strong> ${escapeHtml(a.category_name)}</div>
            <div><strong>Business Address:</strong> ${escapeHtml(a.address)}</div>
            <div><strong>Checklist Completeness:</strong> ${a.completeness_pct}% (${a.checked_docs.length}/${a.required_docs.length} Required Docs)</div>
            <div><strong>Permit Expiry Date:</strong> ${escapeHtml(a.permit_expiry_date)} (${complianceBadge(a.compliance)})</div>
            <div><strong>Estimated Penalty:</strong> ${formatPhp(a.compliance.estimatedPenalty)}</div>
            <div><strong>Clearance Status:</strong> ${statusBadge(a.status)}</div>
            ${a.staff_remarks ? `<div><strong>Remarks:</strong> ${escapeHtml(a.staff_remarks)}</div>` : ''}
          </div>
          <div class="slip-qr">
            <img src="${data.qrDataUrl}" alt="Verification QR Code for ${escapeHtml(a.reference_code)}" />
            <div style="font-weight:700;font-size:0.84rem;color:var(--navy)">Scan to Verify Live Status</div>
            <div class="mono muted" style="word-break:break-all;font-size:0.72rem;margin-top:4px">${escapeHtml(data.verifyUrl)}</div>
          </div>
        </div>
        <div class="slip-footer">
          <span>Pre-screening verification only; does not replace official City BPLO Mayor's Permit.</span>
          <span>Reviewed By: ${escapeHtml(a.reviewed_by_name || 'Pending Review')}</span>
        </div>
      </div>`;
    $('slipModal').classList.remove('hidden');
  } catch (err) {
    showToast(err.message, 'error');
  }
};

window.resubmitApp = async function resubmitApp(appId) {
  try {
    await api(`/api/applications/${appId}/resubmit`, { method: 'PATCH', body: {} });
    showToast('Application resubmitted to compliance queue.', 'success');
    await loadMsmeApplications();
  } catch (err) {
    showToast(err.message, 'error');
  }
};

async function runPublicVerify(tokenOrRef) {
  showView('verifyView');
  $('publicVerifySearchInput').value = tokenOrRef;
  const container = $('verifyResultContainer');
  container.innerHTML = '<div class="card"><p class="muted">Checking verification database...</p></div>';

  try {
    const data = await api(`/api/public/verify/${encodeURIComponent(tokenOrRef)}`);
    const r = data.record;
    let bannerClass = 'pending';
    let bannerTitle = `STATUS: ${r.status.toUpperCase()} (NOT YET CLEARED)`;
    if (r.status === 'Pre-Screened') {
      bannerClass = 'valid';
      bannerTitle = 'VALID PRE-SCREENED CLEARANCE SLIP';
    } else if (r.status === 'Expired') {
      bannerClass = 'expired';
      bannerTitle = 'EXPIRED CLEARANCE / PERMIT RENEWAL OVERDUE';
    }

    container.innerHTML = `
      <div class="verify-banner ${bannerClass}">
        <div>
          <h3>${bannerTitle}</h3>
          <div style="font-size:0.88rem">Verified at ${new Date(data.verified_at).toLocaleString()}</div>
        </div>
        ${statusBadge(r.status)}
      </div>
      <div class="slip-box">
        <div class="slip-body">
          <div class="slip-details">
            <div><strong>Reference Code:</strong> <span class="mono">${escapeHtml(r.reference_code)}</span></div>
            <div><strong>Business Name:</strong> ${escapeHtml(r.business_name)}</div>
            <div><strong>Owner Name:</strong> ${escapeHtml(r.owner_name)}</div>
            <div><strong>Barangay:</strong> Brgy. ${escapeHtml(r.barangay)}</div>
            <div><strong>Address:</strong> ${escapeHtml(r.address)}</div>
            <div><strong>Business Category:</strong> ${escapeHtml(r.category_name)}</div>
            <div><strong>Checklist Completeness:</strong> ${r.completeness_pct}%</div>
            <div><strong>Permit Expiry Date:</strong> ${escapeHtml(r.permit_expiry_date)} ${complianceBadge(r.compliance)}</div>
            <div><strong>Estimated Renewal Penalty:</strong> ${formatPhp(r.compliance.estimatedPenalty)}</div>
            <div><strong>Reviewed By:</strong> ${escapeHtml(r.reviewed_by_name || 'Pending Review')}</div>
            ${r.staff_remarks ? `<div><strong>Remarks:</strong> ${escapeHtml(r.staff_remarks)}</div>` : ''}
          </div>
          <div class="slip-qr">
            <img src="${data.qrDataUrl}" alt="QR Code" />
            <div class="mono muted" style="font-size:0.74rem;word-break:break-all">${escapeHtml(r.verification_token)}</div>
          </div>
        </div>
      </div>`;
  } catch (err) {
    container.innerHTML = `
      <div class="verify-banner expired">
        <div>
          <h3>INVALID OR UNREGISTERED CLEARANCE</h3>
          <div>${escapeHtml(err.message)}</div>
        </div>
        <span class="badge badge-danger">Not Found</span>
      </div>`;
  }
}

async function enterDashboard() {
  updateTopbar();
  await loadCategories();

  if (!state.user) {
    showView('authView');
    return;
  }

  if (state.user.role === 'msme') {
    showView('msmeView');
    $('appOwnerName').value = state.user.full_name;
    $('appBarangay').value = state.user.barangay;
    if (!$('appExpiry').value) {
      const dt = new Date();
      dt.setDate(dt.getDate() + 90);
      $('appExpiry').value = dt.toISOString().slice(0, 10);
      refreshLivePreview();
    }
    await loadMsmeApplications();
  } else {
    showView('staffView');
    const isAdmin = state.user.role === 'admin';
    $('staffPortalTitle').textContent = isAdmin
      ? 'Barangay Admin Portal • Compliance Queue & Rules'
      : 'Compliance Staff Queue • MSME Pre-Screening';
    $('toggleCategoriesPanelBtn').classList.toggle('hidden', !isAdmin);
    if (!isAdmin) $('adminCategoriesCard').classList.add('hidden');
    await loadStaffQueue();
  }
}

// Event Wiring
document.querySelectorAll('[data-auth-tab]').forEach(btn => {
  btn.addEventListener('click', () => {
    const mode = btn.getAttribute('data-auth-tab');
    $('loginTabBtn').classList.toggle('active', mode === 'login');
    $('registerTabBtn').classList.toggle('active', mode === 'register');
    $('loginForm').classList.toggle('hidden', mode !== 'login');
    $('registerForm').classList.toggle('hidden', mode !== 'register');
  });
});

document.querySelectorAll('[data-demo-email]').forEach(btn => {
  btn.addEventListener('click', async () => {
    $('loginEmail').value = btn.getAttribute('data-demo-email');
    $('loginPassword').value = btn.getAttribute('data-demo-pass');
    $('loginForm').requestSubmit();
  });
});

$('loginForm').addEventListener('submit', async e => {
  e.preventDefault();
  try {
    const data = await api('/api/auth/login', {
      method: 'POST',
      body: { email: $('loginEmail').value, password: $('loginPassword').value }
    });
    state.user = data.user;
    showToast(`Welcome, ${state.user.full_name}!`, 'success');
    await enterDashboard();
  } catch (err) {
    showToast(err.message, 'error');
  }
});

$('registerForm').addEventListener('submit', async e => {
  e.preventDefault();
  try {
    const data = await api('/api/auth/register', {
      method: 'POST',
      body: {
        full_name: $('regName').value,
        barangay: $('regBarangay').value,
        email: $('regEmail').value,
        password: $('regPassword').value
      }
    });
    state.user = data.user;
    showToast('MSME account created successfully!', 'success');
    await enterDashboard();
  } catch (err) {
    showToast(err.message, 'error');
  }
});

$('logoutBtn').addEventListener('click', async () => {
  await api('/api/auth/logout', { method: 'POST' });
  state.user = null;
  updateTopbar();
  showView('authView');
  showToast('Signed out.');
});

$('brandLink').addEventListener('click', async e => {
  e.preventDefault();
  if (window.location.pathname.startsWith('/verify')) {
    window.history.pushState({}, '', '/');
  }
  await enterDashboard();
});

$('navVerifyBtn').addEventListener('click', () => {
  showView('verifyView');
  if (!$('verifyResultContainer').innerHTML) {
    runPublicVerify('MSME-2026-DEMO01');
  }
});

$('backFromVerifyBtn').addEventListener('click', async () => {
  if (window.location.pathname.startsWith('/verify')) {
    window.history.pushState({}, '', '/');
  }
  await enterDashboard();
});

$('landingVerifyForm').addEventListener('submit', e => {
  e.preventDefault();
  const key = $('landingVerifyInput').value.trim();
  if (key) runPublicVerify(key);
});

$('publicVerifySearchForm').addEventListener('submit', e => {
  e.preventDefault();
  const key = $('publicVerifySearchInput').value.trim();
  if (key) runPublicVerify(key);
});

document.querySelectorAll('[data-verify-key]').forEach(btn => {
  btn.addEventListener('click', () => runPublicVerify(btn.getAttribute('data-verify-key')));
});

$('appCategory').addEventListener('change', renderChecklistForSelectedCategory);
$('appExpiry').addEventListener('change', refreshLivePreview);

$('msmeAppForm').addEventListener('submit', async e => {
  e.preventDefault();
  const checkedDocs = Array.from(document.querySelectorAll('.doc-check:checked')).map(el => el.value);
  try {
    await api('/api/applications', {
      method: 'POST',
      body: {
        business_name: $('appBusinessName').value,
        owner_name: $('appOwnerName').value,
        barangay: $('appBarangay').value,
        address: $('appAddress').value,
        contact_number: $('appContact').value,
        category_id: Number($('appCategory').value),
        permit_expiry_date: $('appExpiry').value,
        checked_docs: checkedDocs
      }
    });
    showToast('Pre-screening application submitted!', 'success');
    $('appBusinessName').value = '';
    $('appAddress').value = '';
    document.querySelectorAll('.doc-check').forEach(cb => { cb.checked = false; });
    refreshLivePreview();
    await loadMsmeApplications();
  } catch (err) {
    showToast(err.message, 'error');
  }
});

// Staff filters
['filterBarangay', 'filterCategory', 'filterStatus'].forEach(id => {
  $(id).addEventListener('change', loadStaffQueue);
});
$('filterSearch').addEventListener('input', () => {
  clearTimeout(loadStaffQueue._t);
  loadStaffQueue._t = setTimeout(loadStaffQueue, 220);
});
$('clearFiltersBtn').addEventListener('click', () => {
  $('filterSearch').value = '';
  $('filterBarangay').value = '';
  $('filterCategory').value = '';
  $('filterStatus').value = '';
  loadStaffQueue();
});

$('exportCsvBtn').addEventListener('click', () => {
  const params = new URLSearchParams();
  if ($('filterBarangay').value) params.set('barangay', $('filterBarangay').value);
  if ($('filterCategory').value) params.set('category_id', $('filterCategory').value);
  if ($('filterStatus').value) params.set('status', $('filterStatus').value);
  window.location.href = `/api/reports/export.csv?${params.toString()}`;
});

// Admin Category panel
$('toggleCategoriesPanelBtn').addEventListener('click', () => {
  $('adminCategoriesCard').classList.toggle('hidden');
});
$('closeCategoriesBtn').addEventListener('click', () => {
  $('adminCategoriesCard').classList.add('hidden');
});
$('addCategoryForm').addEventListener('submit', async e => {
  e.preventDefault();
  const docs = $('catDocs')
    .value.split('\n')
    .map(s => s.trim())
    .filter(Boolean);
  try {
    await api('/api/categories', {
      method: 'POST',
      body: {
        category_name: $('catName').value,
        base_fee: Number($('catFee').value),
        monthly_penalty_rate: Number($('catRate').value),
        required_docs: docs
      }
    });
    showToast('Business category added!', 'success');
    $('catName').value = '';
    $('catDocs').value = '';
    await loadCategories();
  } catch (err) {
    showToast(err.message, 'error');
  }
});

// Modals
$('closeReviewModalBtn').addEventListener('click', () => $('reviewModal').classList.add('hidden'));
$('cancelReviewBtn').addEventListener('click', () => $('reviewModal').classList.add('hidden'));
$('reviewForm').addEventListener('submit', async e => {
  e.preventDefault();
  const appId = Number($('reviewAppId').value);
  try {
    await api(`/api/applications/${appId}/review`, {
      method: 'PATCH',
      body: {
        status: $('reviewStatus').value,
        permit_expiry_date: $('reviewExpiry').value,
        staff_remarks: $('reviewRemarks').value
      }
    });
    $('reviewModal').classList.add('hidden');
    showToast('Application status updated.', 'success');
    await loadStaffQueue();
  } catch (err) {
    showToast(err.message, 'error');
  }
});

$('closeSlipModalBtn').addEventListener('click', () => $('slipModal').classList.add('hidden'));
$('printSlipBtn').addEventListener('click', () => window.print());

// Initial Boot
(async function init() {
  try {
    const me = await api('/api/auth/me');
    state.user = me.user;
    updateTopbar();

    const pathMatch = /^\/verify\/([^/]+)\/?$/.exec(window.location.pathname);
    if (pathMatch) {
      await loadCategories();
      await runPublicVerify(decodeURIComponent(pathMatch[1]));
      return;
    }
    if (window.location.pathname === '/verify') {
      await loadCategories();
      await runPublicVerify('MSME-2026-DEMO01');
      return;
    }

    await enterDashboard();
  } catch (err) {
    showToast(err.message, 'error');
  }
})();
