const crypto = require('crypto');

/**
 * Return today's date as YYYY-MM-DD in Asia/Manila (UTC+8) so local
 * Philippine business renewal cutoffs stay consistent across servers.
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
 * Deterministic Document-Completeness Checker.
 * Validates submitted checklist items against the business category's requirements.
 */
function evaluateDocumentCompleteness(requiredDocs, checkedDocs) {
  const required = Array.isArray(requiredDocs) ? requiredDocs.map(String) : [];
  const checkedSet = new Set(Array.isArray(checkedDocs) ? checkedDocs.map(String) : []);
  const matchedDocs = required.filter(doc => checkedSet.has(doc));
  const missingDocs = required.filter(doc => !checkedSet.has(doc));
  const totalRequired = required.length;
  const matchedCount = matchedDocs.length;
  const completenessPct = totalRequired === 0 ? 100 : Math.round((matchedCount / totalRequired) * 100);

  return {
    totalRequired,
    matchedCount,
    matchedDocs,
    missingDocs,
    completenessPct,
    isComplete: totalRequired > 0 && missingDocs.length === 0
  };
}

/**
 * Deterministic Renewal Deadline & Penalty Countdown Calculator.
 * Formula when overdue:
 *   days_overdue = |days_remaining|
 *   months_overdue = ceil(days_overdue / 30)
 *   estimated_penalty = base_fee * monthly_penalty_rate * months_overdue
 */
function computeComplianceMetrics({
  permitExpiryDate,
  baseFee = 500,
  monthlyPenaltyRate = 0.25,
  referenceDate = getManilaToday()
}) {
  const expiryTs = parseUtcDate(permitExpiryDate);
  const todayTs = parseUtcDate(referenceDate);
  if (expiryTs === null || todayTs === null) {
    throw new Error('Invalid date format; expected YYYY-MM-DD.');
  }

  const daysRemaining = Math.floor((expiryTs - todayTs) / 86400000);
  const fee = Number(baseFee) || 0;
  const rate = Number(monthlyPenaltyRate) || 0;

  if (daysRemaining >= 0) {
    return {
      referenceDate,
      permitExpiryDate,
      daysRemaining,
      daysOverdue: 0,
      monthsOverdue: 0,
      baseFee: fee,
      monthlyPenaltyRate: rate,
      estimatedPenalty: 0,
      complianceState: daysRemaining <= 30 ? 'Due Soon' : 'Compliant'
    };
  }

  const daysOverdue = Math.abs(daysRemaining);
  const monthsOverdue = Math.ceil(daysOverdue / 30);
  const estimatedPenalty = Number((fee * rate * monthsOverdue).toFixed(2));

  return {
    referenceDate,
    permitExpiryDate,
    daysRemaining,
    daysOverdue,
    monthsOverdue,
    baseFee: fee,
    monthlyPenaltyRate: rate,
    estimatedPenalty,
    complianceState: 'Overdue'
  };
}

/**
 * Determine effective clearance status (auto-flags Pre-Screened clearances
 * whose permit expiry date has passed as Expired during verification).
 */
function getEffectiveStatus(storedStatus, daysRemaining) {
  if (storedStatus === 'Pre-Screened' && daysRemaining < 0) {
    return 'Expired';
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
  evaluateDocumentCompleteness,
  computeComplianceMetrics,
  getEffectiveStatus,
  generateReferenceCode,
  generateVerificationToken,
  toCsvCell
};
