const state = {
  user: null,
  categories: [],
  businesses: [],
  applications: [],
  activeDraft: null,
  activePenaltyRule: null,
  today: ''
};

const $ = id => document.getElementById(id);
let reviewModalInstance = null;
let slipModalInstance = null;
let toastInstance = null;

function showToast(message, type = 'info') {
  const el = $('appToast');
  const bgMap = {
    info: 'text-bg-dark',
    success: 'text-bg-success',
    error: 'text-bg-danger',
    warning: 'text-bg-warning'
  };
  el.className = `toast align-items-center border-0 shadow ${bgMap[type] || 'text-bg-dark'}`;
  $('toastBody').textContent = message;
  if (!toastInstance) {
    toastInstance = new bootstrap.Toast(el, { delay: 3600 });
  }
  toastInstance.show();
}

async function api(url, options = {}) {
  const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;
  const headers = isFormData ? { ...(options.headers || {}) } : { 'Content-Type': 'application/json', ...(options.headers || {}) };
  const opts = { ...options, headers };
  if (opts.body && !isFormData && typeof opts.body !== 'string') {
    opts.body = JSON.stringify(opts.body);
  }
  const res = await fetch(url, opts);
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('application/json') ? await res.json() : await res.text();
  if (!res.ok) {
    throw new Error((data && data.error) || `Request failed (${res.status})`);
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
    Draft: 'text-bg-secondary',
    Submitted: 'text-bg-primary',
    'For Revision': 'text-bg-warning',
    'Pre-Screened': 'text-bg-success',
    Expired: 'text-bg-danger'
  };
  return `<span class="badge rounded-pill ${map[status] || 'text-bg-secondary'}">${escapeHtml(status)}</span>`;
}

function complianceBadge(c) {
  if (!c) return '';
  if (c.complianceState === 'Overdue') return `<span class="badge rounded-pill text-bg-danger">${c.daysOverdue}d Overdue</span>`;
  if (c.complianceState === 'Due Soon') return `<span class="badge rounded-pill text-bg-warning">${c.daysRemaining}d Left</span>`;
  return `<span class="badge rounded-pill text-bg-success">${c.daysRemaining}d Left</span>`;
}

function showView(viewId) {
  ['authView', 'verifyView', 'msmeView', 'staffView'].forEach(id => {
    $(id).classList.toggle('d-none', id !== viewId);
  });
}

function updateTopbar() {
  const chip = $('userChip');
  if (!state.user) {
    chip.classList.add('d-none');
    chip.classList.remove('d-flex');
    return;
  }
  chip.classList.remove('d-none');
  chip.classList.add('d-flex');
  $('userNameText').textContent = state.user.full_name;
  $('userRoleBadge').textContent = state.user.role;
}

function renderKpiCard({ label, value, sub, icon, colorClass }) {
  return `
    <div class="col-sm-6 col-xl-3">
      <div class="card border-0 shadow-sm h-100">
        <div class="card-body d-flex align-items-center gap-3">
          <div class="kpi-icon ${colorClass}"><i class="bi ${icon}"></i></div>
          <div>
            <div class="small text-secondary fw-semibold">${escapeHtml(label)}</div>
            <div class="fs-4 fw-bold text-navy tabular-nums lh-sm my-1">${value}</div>
            <div class="text-secondary" style="font-size:0.76rem;">${escapeHtml(sub)}</div>
          </div>
        </div>
      </div>
    </div>`;
}

async function loadCategoriesAndRules() {
  const [catRes, ruleRes] = await Promise.all([api('/api/categories'), api('/api/penalty-rules')]);
  state.categories = catRes.categories;
  state.activePenaltyRule = ruleRes.activeRule;

  $('bizCategoryInput').innerHTML = state.categories
    .map(c => `<option value="${c.category_id}">${escapeHtml(c.category_name)} (Fee: ${formatPhp(c.base_fee)})</option>`)
    .join('');

  $('filterCategory').innerHTML =
    '<option value="">All Categories</option>' +
    state.categories.map(c => `<option value="${c.category_id}">${escapeHtml(c.category_name)}</option>`).join('');

  if ($('existingCategoriesList')) {
    $('existingCategoriesList').innerHTML = state.categories
      .map(
        c => `
      <div class="border rounded-3 p-3 bg-white">
        <div class="d-flex justify-content-between align-items-start gap-2 mb-1">
          <div>
            <div class="fw-bold text-navy small">${escapeHtml(c.category_name)}</div>
            <div class="text-secondary" style="font-size:0.8rem;">Base Fee: <strong>${formatPhp(c.base_fee)}</strong> • ${c.requirement_items.length} mandatory requirements</div>
          </div>
          <button type="button" class="btn btn-outline-secondary btn-sm py-0 px-2" onclick="startEditCategory(${c.category_id})">Edit</button>
        </div>
        <div class="text-secondary" style="font-size:0.78rem;">${c.requirement_items.map(i => escapeHtml(i.description)).join(' • ')}</div>
      </div>`
      )
      .join('');
  }

  if ($('activePenaltyRuleBanner') && state.activePenaltyRule) {
    const r = state.activePenaltyRule;
    $('activePenaltyRuleBanner').innerHTML = `
      <strong><i class="bi bi-percent me-1"></i>Active Penalty Rule (#${r.rule_id}):</strong>
      ${Math.round(r.surcharge_rate * 100)}% per overdue month (effective ${escapeHtml(r.effective_from)})<br />
      <span class="text-secondary">${escapeHtml(r.notes || '')}</span>`;
    $('ruleRateInput').value = r.surcharge_rate;
    $('ruleEffectiveInput').value = r.effective_from;
  }

  if ($('penaltyRuleHistory')) {
    $('penaltyRuleHistory').innerHTML = ruleRes.history
      .map(
        h => `
      <div class="border rounded-2 p-2 bg-white small">
        <strong>${Math.round(h.surcharge_rate * 100)}% / month</strong> • Effective ${escapeHtml(h.effective_from)}
        ${h.notes ? `<div class="text-secondary" style="font-size:0.78rem;">${escapeHtml(h.notes)}</div>` : ''}
      </div>`
      )
      .join('');
  }
}

window.startEditCategory = function startEditCategory(categoryId) {
  const cat = state.categories.find(c => c.category_id === categoryId);
  if (!cat) return;
  $('editCategoryId').value = cat.category_id;
  $('catFormTitle').textContent = `Edit Category: ${cat.category_name}`;
  $('catName').value = cat.category_name;
  $('catFee').value = cat.base_fee;
  $('catDocs').value = cat.requirement_items.map(i => i.description).join('\n');
  $('cancelEditCatBtn').classList.remove('d-none');
};

function resetCategoryForm() {
  $('editCategoryId').value = '';
  $('catFormTitle').textContent = 'Add New Business Category';
  $('catName').value = '';
  $('catFee').value = '600';
  $('catDocs').value = '';
  $('cancelEditCatBtn').classList.add('d-none');
}

async function refreshLiveCountdown() {
  const catId = Number($('bizCategoryInput').value);
  const expiry = $('bizExpiryInput').value;
  const box = $('liveCountdownBox');
  if (!catId || !expiry) {
    box.classList.add('d-none');
    return;
  }
  try {
    const data = await api('/api/compliance/preview', {
      method: 'POST',
      body: { category_id: catId, permit_expiry: expiry }
    });
    const c = data.compliance;
    if (!c) {
      box.classList.add('d-none');
      return;
    }
    const cls = c.complianceState === 'Overdue' ? 'alert-danger' : c.complianceState === 'Due Soon' ? 'alert-warning' : 'alert-success';
    box.className = `alert ${cls} mb-0 py-2 px-3 small`;
    box.classList.remove('d-none');

    if (c.complianceState === 'Overdue') {
      box.innerHTML = `
        <strong><i class="bi bi-exclamation-octagon me-1"></i>Overdue by ${c.daysOverdue} day(s)</strong> (${c.monthsOverdue} month block${c.monthsOverdue > 1 ? 's' : ''})<br />
        Estimated Surcharge: <strong>${formatPhp(c.estimatedPenalty)}</strong>
        (${formatPhp(c.baseFee)} &times; ${Math.round(c.surchargeRate * 100)}% &times; ${c.monthsOverdue} mo)`;
    } else if (c.complianceState === 'Due Soon') {
      box.innerHTML = `<strong><i class="bi bi-clock-history me-1"></i>Renewal Due Soon:</strong> ${c.daysRemaining} day(s) left before ${c.permitExpiryDate}. No penalty.`;
    } else {
      box.innerHTML = `<strong><i class="bi bi-check-circle me-1"></i>Compliant Timeline:</strong> ${c.daysRemaining} day(s) left until ${c.permitExpiryDate}. No penalty.`;
    }
  } catch {
    box.classList.add('d-none');
  }
}

async function loadMsmeWorkspace() {
  const [bizRes, appRes] = await Promise.all([api('/api/businesses'), api('/api/applications')]);
  state.businesses = bizRes.businesses;
  state.applications = appRes.applications;
  state.today = appRes.today;

  const sel = $('bizSelect');
  if (state.businesses.length === 0) {
    sel.innerHTML = '<option value="">-- Register a New Business Below --</option>';
    clearBusinessForm();
  } else {
    sel.innerHTML =
      state.businesses
        .map(b => `<option value="${b.business_id}">${escapeHtml(b.business_name)} (Brgy. ${escapeHtml(b.barangay)})</option>`)
        .join('') + '<option value="">+ Register Another Business</option>';

    const currentId = Number($('bizIdInput').value);
    const chosen = state.businesses.find(b => b.business_id === currentId) || state.businesses[0];
    if (chosen) {
      sel.value = String(chosen.business_id);
      fillBusinessForm(chosen);
    }
  }

  const totalPenalty = state.applications
    .filter(a => a.status !== 'Draft')
    .reduce((sum, a) => sum + (a.compliance?.estimatedPenalty || 0), 0);

  $('msmeKpis').innerHTML = [
    renderKpiCard({ label: 'Registered Businesses', value: state.businesses.length, sub: 'Active profiles', icon: 'bi-building', colorClass: 'bg-primary bg-opacity-10 text-primary' }),
    renderKpiCard({ label: 'Pre-Screened Valid', value: appRes.summary.pre_screened, sub: 'Printable QR slips', icon: 'bi-patch-check-fill', colorClass: 'bg-success bg-opacity-10 text-success' }),
    renderKpiCard({ label: 'Due Soon / Overdue', value: appRes.summary.due_soon_count + appRes.summary.overdue_count, sub: 'Needs renewal action', icon: 'bi-exclamation-triangle-fill', colorClass: 'bg-warning bg-opacity-10 text-warning' }),
    renderKpiCard({ label: 'Est. Surcharges', value: formatPhp(totalPenalty), sub: `Rate: ${Math.round((appRes.activeRule?.surcharge_rate || 0.25) * 100)}%/mo`, icon: 'bi-cash-stack', colorClass: 'bg-danger bg-opacity-10 text-danger' })
  ].join('');

  renderMsmeApplicationsList();

  if (state.activeDraft) {
    const refreshed = state.applications.find(a => a.application_id === state.activeDraft.application_id);
    if (refreshed && ['Draft', 'For Revision'].includes(refreshed.status)) {
      renderAttachmentWorkspace(refreshed);
    } else {
      state.activeDraft = null;
      $('attachmentWorkspaceCard').classList.add('d-none');
    }
  }
}

function fillBusinessForm(b) {
  $('bizIdInput').value = b.business_id;
  $('bizNameInput').value = b.business_name;
  $('bizBarangayInput').value = b.barangay;
  $('bizAddressInput').value = b.address;
  $('bizCategoryInput').value = b.category_id;
  $('bizExpiryInput').value = b.permit_expiry;
  $('startDraftBtn').disabled = false;
  refreshLiveCountdown();
}

function clearBusinessForm() {
  $('bizIdInput').value = '';
  $('bizNameInput').value = '';
  $('bizAddressInput').value = '';
  $('bizBarangayInput').value = state.user?.barangay || 'Banay-banay';
  const dt = new Date();
  dt.setDate(dt.getDate() + 90);
  $('bizExpiryInput').value = dt.toISOString().slice(0, 10);
  $('startDraftBtn').disabled = true;
  refreshLiveCountdown();
}

function renderAttachmentWorkspace(app) {
  state.activeDraft = app;
  $('attachmentWorkspaceCard').classList.remove('d-none');
  $('activeDraftLabel').textContent = `${app.reference_code} • ${app.business_name} (${app.status})`;
  $('checklistProgressBar').style.width = `${app.completeness_pct}%`;

  const pill = $('completenessPill');
  pill.textContent = `${app.matched_count}/${app.total_required} Attached (${app.completeness_pct}%)`;
  pill.className = `badge rounded-pill ${app.is_complete ? 'text-bg-success' : 'text-bg-warning'}`;

  const missingBox = $('missingItemsBanner');
  if (app.missing_items.length > 0) {
    missingBox.classList.remove('d-none');
    missingBox.innerHTML = `<strong>Missing Mandatory Requirements:</strong> ${app.missing_items.map(escapeHtml).join(', ')}`;
  } else {
    missingBox.classList.add('d-none');
  }

  $('docUploadRows').innerHTML = app.checklist
    .map(
      item => `
    <div class="list-group-item">
      <div class="d-flex justify-content-between align-items-center gap-2 mb-2 flex-wrap">
        <div class="small fw-semibold text-navy">
          ${escapeHtml(item.description)}
          ${item.is_mandatory ? '<span class="badge text-bg-light border ms-1">Mandatory</span>' : ''}
        </div>
        ${item.is_provided ? '<span class="badge text-bg-success">Attached</span>' : '<span class="badge text-bg-danger">Missing</span>'}
      </div>
      <div class="d-flex align-items-center gap-2 flex-wrap">
        <input type="file" class="form-control form-control-sm" style="flex:1;min-width:170px;" id="file_item_${item.item_id}" accept=".pdf,.jpg,.jpeg,.png,.txt" />
        <button type="button" class="btn btn-outline-secondary btn-sm fw-semibold" onclick="uploadRequirementFile(${app.application_id}, ${item.item_id})">
          <i class="bi bi-upload me-1"></i>${item.is_provided ? 'Replace' : 'Attach File'}
        </button>
        ${
          item.document_id
            ? `<a href="/api/documents/${item.document_id}/file" target="_blank" class="btn btn-link btn-sm p-0 fw-semibold">View (${escapeHtml(item.original_name)})</a>`
            : ''
        }
      </div>
    </div>`
    )
    .join('');
}

window.uploadRequirementFile = async function uploadRequirementFile(appId, itemId) {
  const input = $(`file_item_${itemId}`);
  if (!input || !input.files || !input.files[0]) {
    showToast('Please choose a PDF, JPG, PNG, or TXT file first.', 'error');
    return;
  }
  const fd = new FormData();
  fd.append('item_id', String(itemId));
  fd.append('file', input.files[0]);

  try {
    const data = await api(`/api/applications/${appId}/documents`, { method: 'POST', body: fd });
    showToast('Document attached!', 'success');
    renderAttachmentWorkspace(data.application);
    await loadMsmeWorkspace();
  } catch (err) {
    showToast(err.message, 'error');
  }
};

window.openDraftEditor = function openDraftEditor(appId) {
  const app = state.applications.find(a => a.application_id === appId);
  if (!app) return;
  renderAttachmentWorkspace(app);
  $('attachmentWorkspaceCard').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
};

function renderMsmeApplicationsList() {
  const list = $('msmeAppsList');
  if (state.applications.length === 0) {
    list.innerHTML = '<p class="text-secondary small mb-0">No applications yet. Save a business profile on the left and click <strong>Attach Docs for This Business</strong>.</p>';
    return;
  }

  list.innerHTML = state.applications
    .map(
      app => `
    <div class="border rounded-3 p-3 bg-body-tertiary">
      <div class="d-flex justify-content-between align-items-start gap-2 mb-2 flex-wrap">
        <div>
          <div class="fw-bold text-navy">${escapeHtml(app.business_name)}</div>
          <div class="font-monospace small text-secondary">${escapeHtml(app.reference_code)} • ${escapeHtml(app.category_name)}</div>
        </div>
        <div class="d-flex gap-1 flex-wrap">
          ${complianceBadge(app.compliance)}
          ${statusBadge(app.status)}
        </div>
      </div>
      <div class="d-flex flex-wrap gap-3 small text-secondary mb-2">
        <span><i class="bi bi-geo-alt me-1"></i>Brgy. ${escapeHtml(app.barangay)}</span>
        <span><i class="bi bi-paperclip me-1"></i>${app.matched_count}/${app.total_required} (${app.completeness_pct}%)</span>
        <span><i class="bi bi-calendar-event me-1"></i>${escapeHtml(app.permit_expiry)}</span>
        <span><i class="bi bi-cash me-1"></i>${formatPhp(app.compliance.estimatedPenalty)}</span>
      </div>
      ${app.remarks ? `<div class="alert alert-light border-start border-primary border-3 py-2 px-3 small mb-2"><strong>Remarks:</strong> ${escapeHtml(app.remarks)}</div>` : ''}
      <div class="d-flex gap-2 flex-wrap align-items-center">
        ${
          ['Draft', 'For Revision'].includes(app.status)
            ? `<button type="button" class="btn btn-primary btn-sm fw-semibold" onclick="openDraftEditor(${app.application_id})"><i class="bi bi-paperclip me-1"></i>Attach Docs &amp; Submit</button>`
            : ''
        }
        ${
          app.clearance_slip
            ? `<button type="button" class="btn btn-success btn-sm fw-semibold" onclick="openSlipModal(${app.application_id})"><i class="bi bi-qr-code me-1"></i>Print QR Clearance Slip</button>`
            : `<span class="small text-secondary"><i class="bi bi-hourglass-split me-1"></i>QR slip issued once marked Pre-Screened.</span>`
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
  if ($('filterFromDate').value) params.set('from_date', $('filterFromDate').value);
  if ($('filterToDate').value) params.set('to_date', $('filterToDate').value);

  const data = await api(`/api/applications?${params.toString()}`);
  state.applications = data.applications;
  state.today = data.today;

  $('staffKpis').innerHTML = [
    renderKpiCard({ label: 'Filtered Applications', value: data.summary.total, sub: 'Queue records', icon: 'bi-folder2-open', colorClass: 'bg-primary bg-opacity-10 text-primary' }),
    renderKpiCard({ label: 'Needs Review', value: data.summary.submitted + data.summary.for_revision, sub: `${data.summary.submitted} Submitted, ${data.summary.for_revision} Revision`, icon: 'bi-clipboard2-pulse', colorClass: 'bg-info bg-opacity-10 text-info' }),
    renderKpiCard({ label: 'Pre-Screened Valid', value: data.summary.pre_screened, sub: 'Active QR clearances', icon: 'bi-patch-check-fill', colorClass: 'bg-success bg-opacity-10 text-success' }),
    renderKpiCard({ label: 'Overdue / Expired', value: data.summary.overdue_count, sub: `Rate: ${Math.round((data.activeRule?.surcharge_rate || 0.25) * 100)}%/mo`, icon: 'bi-exclamation-octagon-fill', colorClass: 'bg-danger bg-opacity-10 text-danger' })
  ].join('');

  const tbody = $('staffQueueBody');
  if (data.applications.length === 0) {
    tbody.innerHTML = '<tr><td colspan="8" class="text-secondary text-center py-4">No MSME applications match the selected filters.</td></tr>';
    return;
  }

  tbody.innerHTML = data.applications
    .map(
      app => `
    <tr>
      <td class="font-monospace fw-bold text-navy">${escapeHtml(app.reference_code)}</td>
      <td>
        <div class="fw-semibold text-navy">${escapeHtml(app.business_name)}</div>
        <div class="text-secondary" style="font-size:0.8rem;">${escapeHtml(app.owner_name)} • ${escapeHtml(app.contact_no)}</div>
      </td>
      <td>
        <div>Brgy. ${escapeHtml(app.barangay)}</div>
        <div class="text-secondary" style="font-size:0.8rem;">${escapeHtml(app.category_name)}</div>
      </td>
      <td><span class="badge rounded-pill ${app.is_complete ? 'text-bg-success' : 'text-bg-warning'}">${app.matched_count}/${app.total_required} Docs</span></td>
      <td>
        <div class="tabular-nums">${escapeHtml(app.permit_expiry)}</div>
        ${complianceBadge(app.compliance)}
      </td>
      <td class="font-monospace fw-bold tabular-nums">${formatPhp(app.compliance.estimatedPenalty)}</td>
      <td>${statusBadge(app.status)}</td>
      <td>
        <div class="d-flex gap-1 flex-wrap">
          <button type="button" class="btn btn-primary btn-sm py-1 px-2 fw-semibold" onclick="openReviewModal(${app.application_id})">Review</button>
          ${
            app.clearance_slip
              ? `<button type="button" class="btn btn-outline-secondary btn-sm py-1 px-2 fw-semibold" onclick="openSlipModal(${app.application_id})">QR Slip</button>`
              : ''
          }
        </div>
      </td>
    </tr>`
    )
    .join('');
}

window.openReviewModal = function openReviewModal(appId) {
  const app = state.applications.find(a => a.application_id === appId);
  if (!app) return;
  $('reviewAppId').value = app.application_id;
  $('reviewStatus').value = app.stored_status === 'Draft' ? 'Submitted' : app.stored_status;
  $('reviewExpiry').value = app.permit_expiry;
  $('reviewRemarks').value = app.remarks || '';
  $('reviewModalSummary').innerHTML = `
    <strong>${escapeHtml(app.business_name)}</strong> (${escapeHtml(app.reference_code)})<br />
    Owner: ${escapeHtml(app.owner_name)} • Brgy. ${escapeHtml(app.barangay)} • ${escapeHtml(app.category_name)}<br />
    Compliance: <strong>${escapeHtml(app.compliance.complianceState)}</strong> • Est. Penalty: <strong>${formatPhp(app.compliance.estimatedPenalty)}</strong>
  `;
  $('reviewDocsList').innerHTML = `
    <div class="small fw-bold text-navy">Attached Requirement Documents (${app.matched_count}/${app.total_required})</div>
    ${app.checklist
      .map(
        it => `
      <div class="d-flex justify-content-between align-items-center p-2 border rounded-2 bg-body-tertiary small">
        <span>${escapeHtml(it.description)}</span>
        ${
          it.document_id
            ? `<a href="/api/documents/${it.document_id}/file" target="_blank" class="fw-semibold text-decoration-none"><i class="bi bi-file-earmark-text me-1"></i>Open (${escapeHtml(it.original_name)})</a>`
            : `<span class="badge text-bg-danger">Missing</span>`
        }
      </div>`
      )
      .join('')}
  `;
  if (!reviewModalInstance) reviewModalInstance = new bootstrap.Modal($('reviewModal'));
  reviewModalInstance.show();
};

window.openSlipModal = async function openSlipModal(appId) {
  try {
    const data = await api(`/api/applications/${appId}/slip`);
    const a = data.application;
    $('slipPrintArea').innerHTML = `
      <div class="slip-box">
        <div class="slip-header">
          <div class="small fw-bold text-uppercase text-secondary" style="letter-spacing:0.8px;">Republic of the Philippines • City of Cabuyao, Laguna</div>
          <h3 class="h5 fw-bold text-navy my-1">BARANGAY MSME PRE-SCREENING CLEARANCE SLIP</h3>
          <div class="small text-secondary">Brgy. ${escapeHtml(a.barangay)} Business Compliance Verification Record</div>
        </div>
        <div class="row g-3 align-items-center">
          <div class="col-md-7 vstack gap-2 small">
            <div><strong>Reference Code:</strong> <span class="font-monospace">${escapeHtml(a.reference_code)}</span></div>
            <div><strong>Business Name:</strong> ${escapeHtml(a.business_name)}</div>
            <div><strong>Owner / Representative:</strong> ${escapeHtml(a.owner_name)}</div>
            <div><strong>Business Category:</strong> ${escapeHtml(a.category_name)}</div>
            <div><strong>Business Address:</strong> ${escapeHtml(a.address)}</div>
            <div><strong>Documents Verified:</strong> ${a.matched_count}/${a.total_required} Attached (${a.completeness_pct}%)</div>
            <div><strong>Valid Until / Expiry:</strong> ${escapeHtml(a.clearance_slip.valid_until)} ${complianceBadge(a.compliance)}</div>
            <div><strong>Estimated Surcharge:</strong> ${formatPhp(a.compliance.estimatedPenalty)}</div>
            <div><strong>Clearance Status:</strong> ${statusBadge(a.status)}</div>
            ${a.remarks ? `<div><strong>Remarks:</strong> ${escapeHtml(a.remarks)}</div>` : ''}
          </div>
          <div class="col-md-5">
            <div class="slip-qr">
              <img src="${data.qrDataUrl}" alt="Verification QR Code for ${escapeHtml(a.reference_code)}" />
              <div class="fw-bold small text-navy">Scan to Verify Live Status</div>
              <div class="font-monospace text-secondary slip-url">${escapeHtml(data.verifyUrl)}</div>
            </div>
          </div>
        </div>
        <div class="d-flex justify-content-between flex-wrap gap-2 mt-3 pt-2 border-top small text-secondary" style="font-size:0.78rem;">
          <span>Pre-screening verification only; does not replace official City BPLO Mayor's Permit.</span>
          <span>Reviewed By: ${escapeHtml(a.reviewed_by_name || 'Compliance Officer')}</span>
        </div>
      </div>`;
    if (!slipModalInstance) slipModalInstance = new bootstrap.Modal($('slipModal'));
    slipModalInstance.show();
  } catch (err) {
    showToast(err.message, 'error');
  }
};

async function runPublicVerify(tokenOrRef) {
  showView('verifyView');
  $('publicVerifySearchInput').value = tokenOrRef;
  const container = $('verifyResultContainer');
  container.innerHTML = '<div class="card border-0 shadow-sm"><div class="card-body text-secondary">Checking verification database...</div></div>';

  try {
    const data = await api(`/api/public/verify/${encodeURIComponent(tokenOrRef)}`);
    const r = data.record;
    let alertClass = 'alert-warning';
    let icon = 'bi-hourglass-split';
    let bannerTitle = `STATUS: ${r.status.toUpperCase()} (NO CLEARANCE SLIP ISSUED)`;
    if (data.valid && r.status === 'Pre-Screened') {
      alertClass = 'alert-success';
      icon = 'bi-patch-check-fill';
      bannerTitle = 'VALID PRE-SCREENED CLEARANCE SLIP';
    } else if (r.status === 'Expired' || (r.clearance_slip && !data.valid)) {
      alertClass = 'alert-danger';
      icon = 'bi-x-octagon-fill';
      bannerTitle = 'EXPIRED OR INVALID CLEARANCE SLIP';
    }

    container.innerHTML = `
      <div class="alert ${alertClass} d-flex justify-content-between align-items-center flex-wrap gap-2 shadow-sm">
        <div>
          <h3 class="h5 fw-bold mb-0"><i class="bi ${icon} me-2"></i>${bannerTitle}</h3>
          <div class="small">Verified at ${new Date(data.verified_at).toLocaleString()}</div>
        </div>
        ${statusBadge(r.status)}
      </div>
      <div class="slip-box shadow-sm">
        <div class="row g-3 align-items-center">
          <div class="col-md-7 vstack gap-2 small">
            <div><strong>Reference Code:</strong> <span class="font-monospace">${escapeHtml(r.reference_code)}</span></div>
            <div><strong>Business Name:</strong> ${escapeHtml(r.business_name)}</div>
            <div><strong>Owner Name:</strong> ${escapeHtml(r.owner_name)}</div>
            <div><strong>Barangay:</strong> Brgy. ${escapeHtml(r.barangay)}</div>
            <div><strong>Address:</strong> ${escapeHtml(r.address)}</div>
            <div><strong>Business Category:</strong> ${escapeHtml(r.category_name)}</div>
            <div><strong>Attachments Complete:</strong> ${r.completeness_pct}%</div>
            <div><strong>Permit Expiry Date:</strong> ${escapeHtml(r.permit_expiry)} ${complianceBadge(r.compliance)}</div>
            <div><strong>Estimated Renewal Surcharge:</strong> ${formatPhp(r.compliance.estimatedPenalty)}</div>
            <div><strong>Reviewed By:</strong> ${escapeHtml(r.reviewed_by_name || 'Pending Review')}</div>
            ${r.remarks ? `<div><strong>Remarks:</strong> ${escapeHtml(r.remarks)}</div>` : ''}
          </div>
          <div class="col-md-5">
            <div class="slip-qr">
              ${
                data.qrDataUrl
                  ? `<img src="${data.qrDataUrl}" alt="QR Code" /><div class="font-monospace text-secondary slip-url">${escapeHtml(r.verification_token)}</div>`
                  : `<div class="text-secondary py-4 small">No QR clearance slip issued yet.</div>`
              }
            </div>
          </div>
        </div>
      </div>`;
  } catch (err) {
    container.innerHTML = `
      <div class="alert alert-danger d-flex justify-content-between align-items-center shadow-sm">
        <div>
          <h3 class="h5 fw-bold mb-0"><i class="bi bi-x-octagon-fill me-2"></i>INVALID OR UNREGISTERED CLEARANCE</h3>
          <div class="small">${escapeHtml(err.message)}</div>
        </div>
        <span class="badge text-bg-danger">Not Found</span>
      </div>`;
  }
}

async function loadStaffUsers() {
  if (!state.user || state.user.role !== 'admin') return;
  const res = await api('/api/users');
  const el = $('staffUsersList');
  if (!el) return;
  el.innerHTML = res.users
    .map(
      u => `
    <div class="border rounded-2 p-2 bg-white small d-flex justify-content-between align-items-center flex-wrap gap-2">
      <div>
        <strong>${escapeHtml(u.full_name)}</strong>
        <span class="text-secondary">(${escapeHtml(u.email)})</span>
        <div class="text-secondary" style="font-size:0.78rem;">${escapeHtml(u.position || 'Staff')} • Brgy. ${escapeHtml(u.barangay)}</div>
      </div>
      <span class="badge text-bg-${u.role === 'admin' ? 'dark' : 'success'} text-uppercase">${escapeHtml(u.role)}</span>
    </div>`
    )
    .join('');
}

async function enterDashboard() {
  updateTopbar();
  await loadCategoriesAndRules();

  if (!state.user) {
    showView('authView');
    return;
  }

  if (state.user.role === 'msme') {
    showView('msmeView');
    await loadMsmeWorkspace();
  } else {
    showView('staffView');
    const isAdmin = state.user.role === 'admin';
    $('staffPortalTitle').textContent = isAdmin
      ? 'Barangay Admin Portal • Compliance Queue & Rules'
      : 'Compliance Staff Queue • MSME Pre-Screening';
    $('toggleAdminPanelBtn').classList.toggle('d-none', !isAdmin);
    if (!isAdmin) $('adminManageCard').classList.add('d-none');
    await loadStaffQueue();
    if (isAdmin) await loadStaffUsers();
  }
}

// Event Wiring
document.querySelectorAll('[data-auth-tab]').forEach(btn => {
  btn.addEventListener('click', () => {
    const mode = btn.getAttribute('data-auth-tab');
    $('loginTabBtn').classList.toggle('active', mode === 'login');
    $('registerTabBtn').classList.toggle('active', mode === 'register');
    $('loginForm').classList.toggle('d-none', mode !== 'login');
    $('registerForm').classList.toggle('d-none', mode !== 'register');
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
        contact_no: $('regContact').value,
        email: $('regEmail').value,
        password: $('regPassword').value
      }
    });
    state.user = data.user;
    showToast('MSME account created!', 'success');
    await enterDashboard();
  } catch (err) {
    showToast(err.message, 'error');
  }
});

$('logoutBtn').addEventListener('click', async () => {
  await api('/api/auth/logout', { method: 'POST' });
  state.user = null;
  state.activeDraft = null;
  $('loginForm').reset();
  $('registerForm').reset();
  $('loginTabBtn').click();
  updateTopbar();
  showView('authView');
  showToast('Signed out.');
});

$('brandLink').addEventListener('click', async e => {
  e.preventDefault();
  if (window.location.pathname.startsWith('/verify')) window.history.pushState({}, '', '/');
  await enterDashboard();
});

$('navVerifyBtn').addEventListener('click', () => {
  showView('verifyView');
  if (!$('verifyResultContainer').innerHTML) {
    $('verifyResultContainer').innerHTML =
      '<div class="card border-0 shadow-sm"><div class="card-body text-secondary small">Enter an issued Reference Code or scan a QR Verification Token above to inspect live clearance validity.</div></div>';
  }
});

$('backFromVerifyBtn').addEventListener('click', async () => {
  if (window.location.pathname.startsWith('/verify')) window.history.pushState({}, '', '/');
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

$('bizSelect').addEventListener('change', () => {
  const id = Number($('bizSelect').value);
  const found = state.businesses.find(b => b.business_id === id);
  if (found) fillBusinessForm(found);
  else clearBusinessForm();
});

$('newBizBtn').addEventListener('click', () => {
  $('bizSelect').value = '';
  clearBusinessForm();
});

$('bizCategoryInput').addEventListener('change', refreshLiveCountdown);
$('bizExpiryInput').addEventListener('change', refreshLiveCountdown);

$('bizProfileForm').addEventListener('submit', async e => {
  e.preventDefault();
  const id = $('bizIdInput').value;
  const payload = {
    business_name: $('bizNameInput').value,
    barangay: $('bizBarangayInput').value,
    address: $('bizAddressInput').value,
    category_id: Number($('bizCategoryInput').value),
    permit_expiry: $('bizExpiryInput').value
  };
  try {
    if (id) {
      await api(`/api/businesses/${id}`, { method: 'PATCH', body: payload });
      showToast('Business profile updated!', 'success');
    } else {
      const res = await api('/api/businesses', { method: 'POST', body: payload });
      $('bizIdInput').value = res.business.business_id;
      showToast('Business profile registered!', 'success');
    }
    await loadMsmeWorkspace();
  } catch (err) {
    showToast(err.message, 'error');
  }
});

$('startDraftBtn').addEventListener('click', async () => {
  const bizId = Number($('bizIdInput').value);
  if (!bizId) {
    showToast('Save the business profile first.', 'error');
    return;
  }
  try {
    const res = await api('/api/applications/draft', { method: 'POST', body: { business_id: bizId } });
    renderAttachmentWorkspace(res.application);
    await loadMsmeWorkspace();
  } catch (err) {
    showToast(err.message, 'error');
  }
});

$('submitDraftBtn').addEventListener('click', async () => {
  if (!state.activeDraft) return;
  try {
    await api(`/api/applications/${state.activeDraft.application_id}/submit`, { method: 'POST', body: {} });
    showToast('Application submitted to compliance queue!', 'success');
    state.activeDraft = null;
    $('attachmentWorkspaceCard').classList.add('d-none');
    await loadMsmeWorkspace();
  } catch (err) {
    showToast(err.message, 'error');
  }
});

['filterBarangay', 'filterCategory', 'filterStatus', 'filterFromDate', 'filterToDate'].forEach(id => {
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
  $('filterFromDate').value = '';
  $('filterToDate').value = '';
  loadStaffQueue();
});

$('exportCsvBtn').addEventListener('click', () => {
  const params = new URLSearchParams();
  if ($('filterBarangay').value) params.set('barangay', $('filterBarangay').value);
  if ($('filterCategory').value) params.set('category_id', $('filterCategory').value);
  if ($('filterStatus').value) params.set('status', $('filterStatus').value);
  if ($('filterFromDate').value) params.set('from_date', $('filterFromDate').value);
  if ($('filterToDate').value) params.set('to_date', $('filterToDate').value);
  window.location.href = `/api/reports/export.csv?${params.toString()}`;
});

$('toggleAdminPanelBtn').addEventListener('click', () => $('adminManageCard').classList.toggle('d-none'));
$('closeAdminPanelBtn').addEventListener('click', () => $('adminManageCard').classList.add('d-none'));
$('cancelEditCatBtn').addEventListener('click', resetCategoryForm);

$('penaltyRuleForm').addEventListener('submit', async e => {
  e.preventDefault();
  try {
    await api('/api/penalty-rules', {
      method: 'POST',
      body: {
        surcharge_rate: Number($('ruleRateInput').value),
        effective_from: $('ruleEffectiveInput').value,
        notes: $('ruleNotesInput').value
      }
    });
    showToast('Penalty rule updated!', 'success');
    $('ruleNotesInput').value = '';
    await loadCategoriesAndRules();
    await loadStaffQueue();
  } catch (err) {
    showToast(err.message, 'error');
  }
});

$('categoryManageForm').addEventListener('submit', async e => {
  e.preventDefault();
  const editId = $('editCategoryId').value;
  const items = $('catDocs')
    .value.split('\n')
    .map(s => s.trim())
    .filter(Boolean);
  try {
    if (editId) {
      await api(`/api/categories/${editId}`, {
        method: 'PUT',
        body: { category_name: $('catName').value, base_fee: Number($('catFee').value), requirement_items: items }
      });
      showToast('Category & checklist updated!', 'success');
    } else {
      await api('/api/categories', {
        method: 'POST',
        body: { category_name: $('catName').value, base_fee: Number($('catFee').value), requirement_items: items }
      });
      showToast('Business category added!', 'success');
    }
    resetCategoryForm();
    await loadCategoriesAndRules();
  } catch (err) {
    showToast(err.message, 'error');
  }
});

$('staffUserForm').addEventListener('submit', async e => {
  e.preventDefault();
  try {
    await api('/api/users', {
      method: 'POST',
      body: {
        full_name: $('staffFullName').value,
        role: $('staffRole').value,
        position: $('staffPosition').value,
        barangay: $('staffBarangay').value,
        email: $('staffEmail').value,
        password: $('staffPassword').value
      }
    });
    showToast('Staff/Admin account created!', 'success');
    $('staffFullName').value = '';
    $('staffEmail').value = '';
    $('staffPassword').value = '';
    await loadStaffUsers();
  } catch (err) {
    showToast(err.message, 'error');
  }
});

$('reviewForm').addEventListener('submit', async e => {
  e.preventDefault();
  const appId = Number($('reviewAppId').value);
  try {
    await api(`/api/applications/${appId}/review`, {
      method: 'PATCH',
      body: {
        status: $('reviewStatus').value,
        permit_expiry: $('reviewExpiry').value,
        remarks: $('reviewRemarks').value
      }
    });
    if (reviewModalInstance) reviewModalInstance.hide();
    showToast('Compliance review saved!', 'success');
    await loadStaffQueue();
  } catch (err) {
    showToast(err.message, 'error');
  }
});

$('printSlipBtn').addEventListener('click', () => window.print());

(async function init() {
  try {
    const me = await api('/api/auth/me');
    state.user = me.user;
    updateTopbar();

    const pathMatch = /^\/verify\/([^/]+)\/?$/.exec(window.location.pathname);
    if (pathMatch) {
      await loadCategoriesAndRules();
      await runPublicVerify(decodeURIComponent(pathMatch[1]));
      return;
    }
    if (window.location.pathname === '/verify') {
      await loadCategoriesAndRules();
      showView('verifyView');
      $('verifyResultContainer').innerHTML =
        '<div class="card border-0 shadow-sm"><div class="card-body text-secondary small">Enter an issued Reference Code or scan a QR Verification Token above to inspect live clearance validity.</div></div>';
      return;
    }

    await enterDashboard();
  } catch (err) {
    showToast(err.message, 'error');
  }
})();
