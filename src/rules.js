const crypto = require('crypto');

/**
 * Return today's date as YYYY-MM-DD in Asia/Manila (UTC+8).
 */
function getManilaToday() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(new Date());
  const map = Object.fromEntries(parts.map(p => [p.type, p.value]));
  return `${map.year}-${map.month}-${map.day}`;
}

function parseUtcDate(yyyyMmDd) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(yyyyMmDd || '').trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const ts = Date.UTC(year, month, day);
  const d = new Date(ts);
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month || d.getUTCDate() !== day) {
    return null;
  }
  return ts;
}

/**
 * Check completeness against RequirementItem list and SubmittedDocument rows.
 * Supports either:
 *   - array of RequirementItem objects { item_id, description, is_mandatory }
 *     matched against submittedDocs [{ item_id, is_provided, file_path }]
 *   - OR simple string arrays for unit testing.
 */
function checkApplicationCompleteness(requirementItems, submittedDocs) {
  const items = Array.isArray(requirementItems) ? requirementItems : [];
  const docs = Array.isArray(submittedDocs) ? submittedDocs : [];

  const mandatoryItems = items.filter(it => (typeof it === 'object' ? it.is_mandatory !== 0 && it.is_mandatory !== false : true));
  const providedByItemId = new Map();
  const providedByDesc = new Set();

  for (const d of docs) {
    if (typeof d === 'string') {
      providedByDesc.add(d);
    } else if (d && d.is_provided && d.file_path) {
      providedByItemId.set(Number(d.item_id), d);
    }
  }

  const missingItems = [];
  let matchedCount = 0;

  for (const item of mandatoryItems) {
    if (typeof item === 'string') {
      if (providedByDesc.has(item)) matchedCount++;
      else missingItems.push(item);
    } else {
      if (providedByItemId.has(Number(item.item_id))) matchedCount++;
      else missingItems.push(item.description);
    }
  }

  const totalRequired = mandatoryItems.length;
  const completenessPct = totalRequired === 0 ? 100 : Math.round((matchedCount / totalRequired) * 100);

  return {
    totalRequired,
    matchedCount,
    missingItems,
    completenessPct,
    isComplete: totalRequired > 0 && missingItems.length === 0
  };
}

/**
 * RenewalCalculator service matching UML Class Diagram:
 *   + daysRemaining(): int
 *   + daysOverdue(): int
 *   + estimateSurcharge(): double
 */
function computeRenewalMetrics({
  permitExpiryDate,
  baseFee = 500,
  surchargeRate = 0.25,
  referenceDate = getManilaToday()
}) {
  const expiryTs = parseUtcDate(permitExpiryDate);
  const todayTs = parseUtcDate(referenceDate);
  if (expiryTs === null || todayTs === null) {
    throw new Error('Invalid date format; expected YYYY-MM-DD.');
  }

  const diffDays = Math.floor((expiryTs - todayTs) / 86400000);
  const daysRemaining = diffDays >= 0 ? diffDays : 0;
  const daysOverdue = diffDays < 0 ? Math.abs(diffDays) : 0;
  const monthsOverdue = daysOverdue > 0 ? Math.ceil(daysOverdue / 30) : 0;

  const fee = Number(baseFee) || 0;
  const rate = Number(surchargeRate) || 0;
  const estimatedPenalty = daysOverdue > 0 ? Number((fee * rate * monthsOverdue).toFixed(2)) : 0;

  let complianceState = 'Compliant';
  if (daysOverdue > 0) complianceState = 'Overdue';
  else if (daysRemaining <= 30) complianceState = 'Due Soon';

  return {
    referenceDate,
    permitExpiryDate,
    rawDaysDiff: diffDays,
    daysRemaining,
    daysOverdue,
    monthsOverdue,
    baseFee: fee,
    surchargeRate: rate,
    estimatedPenalty,
    complianceState
  };
}

/**
 * ClearanceSlip.isValid() logic matching UML Activity Diagram:
 * Valid only when stored status is 'Pre-Screened' and validUntil >= today.
 */
function isSlipValid(storedStatus, validUntil, referenceDate = getManilaToday()) {
  if (storedStatus !== 'Pre-Screened' || !validUntil) return false;
  const validTs = parseUtcDate(validUntil);
  const todayTs = parseUtcDate(referenceDate);
  if (validTs === null || todayTs === null) return false;
  return validTs >= todayTs;
}

function getEffectiveApplicationStatus(storedStatus, permitExpiryDate, referenceDate = getManilaToday()) {
  if (storedStatus === 'Pre-Screened') {
    const expiryTs = parseUtcDate(permitExpiryDate);
    const todayTs = parseUtcDate(referenceDate);
    if (expiryTs !== null && todayTs !== null && expiryTs < todayTs) {
      return 'Expired';
    }
  }
  return storedStatus;
}

function generateReferenceCode(year = new Date().getUTCFullYear()) {
  const suffix = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `MSME-${year}-${suffix}`;
}

function generateVerificationToken() {
  return crypto.randomUUID();
}

function toCsvCell(value) {
  const str = String(value ?? '');
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

module.exports = {
  getManilaToday,
  parseUtcDate,
  checkApplicationCompleteness,
  computeRenewalMetrics,
  isSlipValid,
  getEffectiveApplicationStatus,
  generateReferenceCode,
  generateVerificationToken,
  toCsvCell
};
