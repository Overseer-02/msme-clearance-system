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

function showToast(message, type = 'info') {
  const el = $('toast');
  el.textContent = message;
  el.className = `toast ${type}`;
  el.classList.remove('hidden');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => el.classList.add('hidden'), 3800);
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
    Draft: 'badge-neutral',
    Submitted: 'badge-info',
    'For Revision': 'badge-warning',
    'Pre-Screened': 'badge-success',
    Expired: 'badge-danger'
  };
  return `<span class="badge ${map[status] || 'badge-neutral'}">${escapeHtml(status)}</span>`;
}

function complianceBadge(c) {
  if (!c) return '';
  if (c.complianceState === 'Overdue') return `<span class="badge badge-danger">${c.daysOverdue}d Overdue</span>`;
  if (c.complianceState === 'Due Soon') return `<span class="badge badge-warning">${c.daysRemaining}d Left</span>`;
  return `<span class="badge badge-success">${c.daysRemaining}d Left</span>`;
}

function showView(viewId) {
  ['authView', 'verifyView', 'msmeView', 'staffView'].forEach(id => $(id).classList.toggle('hidden', id !== viewId));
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

  // Admin panels
  if ($('existingCategoriesList')) {
    $('existingCategoriesList').innerHTML = state.categories
      .map(
        c => `
      <div class="app-card">
        <div class="app-card-top">
          <div>
            <div class="app-card-title">${escapeHtml(c.category_name)}</div>
            <div class="muted">Base Fee: <strong>${formatPhp(c.base_fee)}</strong> • ${c.requirement_items.length} mandatory requirements</div>
          </div>
          <button type="button" class="btn btn-secondary btn-sm" onclick="startEditCategory(${c.category_id})">Edit</button>
        </div>
        <div class="muted">${c.requirement_items.map(i => escapeHtml(i.description)).join(' • ')}</div>
      </div>`
      )
      .join('');
  }

  if ($('activePenaltyRuleBanner') && state.activePenaltyRule) {
    const r = state.activePenaltyRule;
    $('activePenaltyRuleBanner').innerHTML = `
      <strong>Active Penalty Rule (#${r.rule_id}):</strong>
      ${Math.round(r.surcharge_rate * 100)}% per overdue month (effective ${escapeHtml(r.effective_from)})<br />
      <span class="muted">${escapeHtml(r.notes || '')}</span>`;
    $('ruleRateInput').value = r.surcharge_rate;
    $('ruleEffectiveInput').value = r.effective_from;
  }

  if ($('penaltyRuleHistory')) {
    $('penaltyRuleHistory').innerHTML = ruleRes.history
      .map(
        h => `
      <div class="preview-box" style="padding:8px 10px;font-size:0.82rem;">
        <strong>${Math.round(h.surcharge_rate * 100)}% / month</strong> • Effective ${escapeHtml(h.effective_from)}
        ${h.notes ? `<div class="muted">${escapeHtml(h.notes)}</div>` : ''}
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
  $('cancelEditCatBtn').classList.remove('hidden');
};

function resetCategoryForm() {
  $('editCategoryId').value = '';
  $('catFormTitle').textContent = 'Add New Business Category';
  $('catName').value = '';
  $('catFee').value = '600';
  $('catDocs').value = '';
  $('cancelEditCatBtn').classList.add('hidden');
}

async function refreshLiveCountdown() {
  const catId = Number($('bizCategoryInput').value);
  const expiry = $('bizExpiryInput').value;
  const box = $('liveCountdownBox');
  if (!catId || !expiry) {
    box.classList.add('hidden');
    return;
  }
  try {
    const data = await api('/api/compliance/preview', {
      method: 'POST',
      body: { category_id: catId, permit_expiry: expiry }
    });
    const c = data.compliance;
    if (!c) {
      box.classList.add('hidden');
      return;
    }
    const cls = c.complianceState === 'Overdue' ? 'overdue' : c.complianceState === 'Due Soon' ? 'due-soon' : 'compliant';
    box.className = `preview-box ${cls}`;
    box.classList.remove('hidden');

    if (c.complianceState === 'Overdue') {
      box.innerHTML = `
        <strong>Overdue by ${c.daysOverdue} day(s)</strong> (${c.monthsOverdue} month block${c.monthsOverdue > 1 ? 's' : ''})<br />
        Estimated Surcharge: <strong>${formatPhp(c.estimatedPenalty)}</strong>
        <span class="muted">(${formatPhp(c.baseFee)} &times; ${Math.round(c.surchargeRate * 100)}% &times; ${c.monthsOverdue} mo)</span>`;
    } else if (c.complianceState === 'Due Soon') {
      box.innerHTML = `<strong>Renewal Due Soon:</strong> ${c.daysRemaining} day(s) left before ${c.permitExpiryDate}. No penalty.`;
    } else {
      box.innerHTML = `<strong>Compliant Timeline:</strong> ${c.daysRemaining} day(s) left until ${c.permitExpiryDate}. No penalty.`;
    }
  } catch {
    box.classList.add('hidden');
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

  $('msmeKpis').innerHTML = `
    <div class="kpi-card"><div class="kpi-label">Registered Businesses</div><div class="kpi-value">${state.businesses.length}</div><div class="kpi-sub">Active profiles</div></div>
    <div class="kpi-card"><div class="kpi-label">Pre-Screened Valid</div><div class="kpi-value" style="color:var(--green)">${appRes.summary.pre_screened}</div><div class="kpi-sub">Printable QR slips</div></div>
    <div class="kpi-card"><div class="kpi-label">Due Soon / Overdue</div><div class="kpi-value" style="color:var(--amber)">${appRes.summary.due_soon_count + appRes.summary.overdue_count}</div><div class="kpi-sub">Renewal attention</div></div>
    <div class="kpi-card"><div class="kpi-label">Est. Surcharges</div><div class="kpi-value" style="color:var(--red)">${formatPhp(totalPenalty)}</div><div class="kpi-sub">Active rate: ${Math.round((appRes.activeRule?.surcharge_rate || 0.25) * 100)}%/mo</div></div>
  `;

  renderMsmeApplicationsList();

  if (state.activeDraft) {
    const refreshed = state.applications.find(a => a.application_id === state.activeDraft.application_id);
    if (refreshed && ['Draft', 'For Revision'].includes(refreshed.status)) {
      renderAttachmentWorkspace(refreshed);
    } else {
      state.activeDraft = null;
      $('attachmentWorkspaceCard').classList.add('hidden');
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
  $('attachmentWorkspaceCard').classList.remove('hidden');
  $('activeDraftLabel').textContent = `${app.reference_code} • ${app.business_name} (${app.status})`;
  $('checklistProgressBar').style.width = `${app.completeness_pct}%`;

  const pill = $('completenessPill');
  pill.textContent = `${app.matched_count}/${app.total_required} Attached (${app.completeness_pct}%)`;
  pill.className = `badge ${app.is_complete ? 'badge-success' : 'badge-warning'}`;

  const missingBox = $('missingItemsBanner');
  if (app.missing_items.length > 0) {
    missingBox.classList.remove('hidden');
    missingBox.innerHTML = `<strong>Missing Mandatory Requirements:</strong> ${app.missing_items.map(escapeHtml).join(', ')}`;
  } else {
    missingBox.classList.add('hidden');
  }

  $('docUploadRows').innerHTML = app.checklist
    .map(
      item => `
    <div class="doc-upload-row">
      <div class="doc-upload-top">
        <div>
          <strong>${escapeHtml(item.description)}</strong>
          ${item.is_mandatory ? '<span class="badge badge-neutral" style="margin-left:6px;">Mandatory</span>' : ''}
        </div>
        ${
          item.is_provided
            ? `<span class="badge badge-success">Attached</span>`
            : `<span class="badge badge-danger">Missing</span>`
        }
      </div>
      <div class="doc-upload-controls">
        <input type="file" class="doc-file-input" id="file_item_${item.item_id}" accept=".pdf,.jpg,.jpeg,.png,.txt" />
        <button type="button" class="btn btn-secondary btn-sm" onclick="uploadRequirementFile(${app.application_id}, ${item.item_id})">
          ${item.is_provided ? 'Replace File' : 'Attach File'}
        </button>
        ${
          item.document_id
            ? `<a href="/api/documents/${item.document_id}/file" target="_blank" class="link-btn" style="font-size:0.82rem;">View (${escapeHtml(item.original_name)})</a>`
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
    list.innerHTML = '<p class="muted">No applications yet. Save a business profile on the left and click <strong>Attach Docs for This Business</strong>.</p>';
    return;
  }

  list.innerHTML = state.applications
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
        <span>Docs: <strong>${app.matched_count}/${app.total_required} (${app.completeness_pct}%)</strong></span>
        <span>Expiry: <strong>${escapeHtml(app.permit_expiry)}</strong></span>
        <span>Est. Penalty: <strong>${formatPhp(app.compliance.estimatedPenalty)}</strong></span>
      </div>
      ${app.remarks ? `<div class="app-card-remarks"><strong>Remarks:</strong> ${escapeHtml(app.remarks)}</div>` : ''}
      <div class="app-card-actions">
        ${
          ['Draft', 'For Revision'].includes(app.status)
            ? `<button type="button" class="btn btn-primary btn-sm" onclick="openDraftEditor(${app.application_id})">Attach Docs &amp; Submit</button>`
            : ''
        }
        ${
          app.clearance_slip
            ? `<button type="button" class="btn btn-primary btn-sm" onclick="openSlipModal(${app.application_id})">Print QR Clearance Slip</button>`
            : `<span class="muted" style="font-size:0.8rem;">QR slip issued once marked Pre-Screened.</span>`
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

  $('staffKpis').innerHTML = `
    <div class="kpi-card"><div class="kpi-label">Filtered Applications</div><div class="kpi-value">${data.summary.total}</div><div class="kpi-sub">Queue records</div></div>
    <div class="kpi-card"><div class="kpi-label">Needs Review</div><div class="kpi-value" style="color:var(--blue)">${data.summary.submitted + data.summary.for_revision}</div><div class="kpi-sub">${data.summary.submitted} Submitted, ${data.summary.for_revision} Revision</div></div>
    <div class="kpi-card"><div class="kpi-label">Pre-Screened Valid</div><div class="kpi-value" style="color:var(--green)">${data.summary.pre_screened}</div><div class="kpi-sub">Active QR clearances</div></div>
    <div class="kpi-card"><div class="kpi-label">Overdue / Expired</div><div class="kpi-value" style="color:var(--red)">${data.summary.overdue_count}</div><div class="kpi-sub">Rate: ${Math.round((data.activeRule?.surcharge_rate || 0.25) * 100)}%/mo</div></div>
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
        <span class="muted">${escapeHtml(app.owner_name)} • ${escapeHtml(app.contact_no)}</span>
      </td>
      <td>
        Brgy. ${escapeHtml(app.barangay)}<br />
        <span class="muted">${escapeHtml(app.category_name)}</span>
      </td>
      <td><span class="badge ${app.is_complete ? 'badge-success' : 'badge-warning'}">${app.matched_count}/${app.total_required} Docs</span></td>
      <td>
        <div>${escapeHtml(app.permit_expiry)}</div>
        ${complianceBadge(app.compliance)}
      </td>
      <td class="mono"><strong>${formatPhp(app.compliance.estimatedPenalty)}</strong></td>
      <td>${statusBadge(app.status)}</td>
      <td>
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          <button type="button" class="btn btn-primary btn-sm" onclick="openReviewModal(${app.application_id})">Review</button>
          ${
            app.clearance_slip
              ? `<button type="button" class="btn btn-secondary btn-sm" onclick="openSlipModal(${app.application_id})">QR Slip</button>`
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
    <div class="field"><label>Attached Requirement Documents (${app.matched_count}/${app.total_required})</label></div>
    ${app.checklist
      .map(
        it => `
      <div class="doc-upload-top" style="padding:7px 10px;border:1px solid var(--border);border-radius:8px;">
        <span>${escapeHtml(it.description)}</span>
        ${
          it.document_id
            ? `<a href="/api/documents/${it.document_id}/file" target="_blank" class="link-btn" style="font-size:0.84rem;">Open (${escapeHtml(it.original_name)})</a>`
            : `<span class="badge badge-danger">Missing</span>`
        }
      </div>`
      )
      .join('')}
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
            <div><strong>Documents Verified:</strong> ${a.matched_count}/${a.total_required} Attached (${a.completeness_pct}%)</div>
            <div><strong>Valid Until / Expiry:</strong> ${escapeHtml(a.clearance_slip.valid_until)} ${complianceBadge(a.compliance)}</div>
            <div><strong>Estimated Surcharge:</strong> ${formatPhp(a.compliance.estimatedPenalty)}</div>
            <div><strong>Clearance Status:</strong> ${statusBadge(a.status)}</div>
            ${a.remarks ? `<div><strong>Remarks:</strong> ${escapeHtml(a.remarks)}</div>` : ''}
          </div>
          <div class="slip-qr">
            <img src="${data.qrDataUrl}" alt="Verification QR Code for ${escapeHtml(a.reference_code)}" />
            <div style="font-weight:700;font-size:0.84rem;color:var(--navy)">Scan to Verify Live Status</div>
            <div class="mono muted slip-url">${escapeHtml(data.verifyUrl)}</div>
          </div>
        </div>
        <div class="slip-footer">
          <span>Pre-screening verification only; does not replace official City BPLO Mayor's Permit.</span>
          <span>Reviewed By: ${escapeHtml(a.reviewed_by_name || 'Compliance Officer')}</span>
        </div>
      </div>`;
    $('slipModal').classList.remove('hidden');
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
    let bannerTitle = `STATUS: ${r.status.toUpperCase()} (NO CLEARANCE SLIP ISSUED)`;
    if (data.valid && r.status === 'Pre-Screened') {
      bannerClass = 'valid';
      bannerTitle = 'VALID PRE-SCREENED CLEARANCE SLIP';
    } else if (r.status === 'Expired' || (r.clearance_slip && !data.valid)) {
      bannerClass = 'expired';
      bannerTitle = 'EXPIRED OR INVALID CLEARANCE SLIP';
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
            <div><strong>Attachments Complete:</strong> ${r.completeness_pct}%</div>
            <div><strong>Permit Expiry Date:</strong> ${escapeHtml(r.permit_expiry)} ${complianceBadge(r.compliance)}</div>
            <div><strong>Estimated Renewal Surcharge:</strong> ${formatPhp(r.compliance.estimatedPenalty)}</div>
            <div><strong>Reviewed By:</strong> ${escapeHtml(r.reviewed_by_name || 'Pending Review')}</div>
            ${r.remarks ? `<div><strong>Remarks:</strong> ${escapeHtml(r.remarks)}</div>` : ''}
          </div>
          <div class="slip-qr">
            ${
              data.qrDataUrl
                ? `<img src="${data.qrDataUrl}" alt="QR Code" /><div class="mono muted slip-url">${escapeHtml(r.verification_token)}</div>`
                : `<div class="muted" style="padding:20px 8px;">No QR clearance slip issued yet.</div>`
            }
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
    $('toggleAdminPanelBtn').classList.toggle('hidden', !isAdmin);
    if (!isAdmin) $('adminManageCard').classList.add('hidden');
    await loadStaffQueue();
  }
}

// Event bindings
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
  btn.addEventListener('click', () => {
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
  if (!$('verifyResultContainer').innerHTML) runPublicVerify('MSME-2026-DEMO01');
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

document.querySelectorAll('[data-verify-key]').forEach(btn => {
  btn.addEventListener('click', () => runPublicVerify(btn.getAttribute('data-verify-key')));
});

// MSME Business Profile & Draft Workflow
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
    $('attachmentWorkspaceCard').classList.add('hidden');
    await loadMsmeWorkspace();
  } catch (err) {
    showToast(err.message, 'error');
  }
});

// Staff Filters & CSV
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

// Admin Rules & Checklists
$('toggleAdminPanelBtn').addEventListener('click', () => $('adminManageCard').classList.toggle('hidden'));
$('closeAdminPanelBtn').addEventListener('click', () => $('adminManageCard').classList.add('hidden'));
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
        permit_expiry: $('reviewExpiry').value,
        remarks: $('reviewRemarks').value
      }
    });
    $('reviewModal').classList.add('hidden');
    showToast('Compliance review saved!', 'success');
    await loadStaffQueue();
  } catch (err) {
    showToast(err.message, 'error');
  }
});

$('closeSlipModalBtn').addEventListener('click', () => $('slipModal').classList.add('hidden'));
$('printSlipBtn').addEventListener('click', () => window.print());

// Boot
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
      await runPublicVerify('MSME-2026-DEMO01');
      return;
    }

    await enterDashboard();
  } catch (err) {
    showToast(err.message, 'error');
  }
})();
