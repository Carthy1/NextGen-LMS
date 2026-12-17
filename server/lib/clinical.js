const { bad } = require('./http');

function ageDays(p, at = new Date()) {
  if (p.dob) return Math.max(0, Math.floor((at - new Date(p.dob + 'T00:00:00Z')) / 864e5));
  const rec = p.age_recorded_on ? new Date(p.age_recorded_on + 'T00:00:00Z') : at;
  return Math.max(0, Math.round(p.age_years * 365.25 + (at - rec) / 864e5));
}
function ageText(p) {
  const d = ageDays(p);
  if (d < 31) return `${d} day${d === 1 ? '' : 's'}`;
  if (d < 730) return `${Math.floor(d / 30.4375)} months`;
  return `${Math.floor(d / 365.25)} years`;
}
// Best matching range: sex-specific beats 'A'; narrower age band beats wider.
function pickRange(ranges, sex, days) {
  const m = ranges.filter((r) => (r.sex === 'A' || r.sex === sex) && days >= r.age_min_days && days <= r.age_max_days);
  m.sort((a, b) => (b.sex === sex) - (a.sex === sex) || (a.age_max_days - a.age_min_days) - (b.age_max_days - b.age_min_days));
  return m[0] || null;
}
function refText(range, param) {
  if (!range) return '';
  if (range.text_range) return range.text_range;
  if (range.low !== null && range.high !== null) return `${range.low} - ${range.high}`;
  if (range.low !== null) return `> ${range.low}`;
  if (range.high !== null) return `< ${range.high}`;
  return '';
}
// Returns {value, numeric_value, flag, ref_text}. Blank value -> null (not recorded).
function evaluate(param, raw, range) {
  const value = raw === undefined || raw === null ? '' : String(raw).trim();
  if (value === '') return null;
  const out = { value, numeric_value: null, flag: '', ref_text: refText(range, param) };
  if (param.result_type === 'numeric') {
    const n = Number(value);
    if (!Number.isFinite(n)) throw bad(`${param.name}: "${value}" is not a number`);
    out.numeric_value = n;
    if (param.critical_low !== null && n <= param.critical_low) out.flag = 'LL';
    else if (param.critical_high !== null && n >= param.critical_high) out.flag = 'HH';
    else if (range && range.low !== null && n < range.low) out.flag = 'L';
    else if (range && range.high !== null && n > range.high) out.flag = 'H';
  } else if (param.result_type === 'qualitative') {
    if (param.options.length && !param.options.includes(value)) throw bad(`${param.name}: "${value}" is not one of ${param.options.join(', ')}`);
    if (param.abnormal_options.includes(value)) out.flag = 'A';
  }
  return out;
}
module.exports = { ageDays, ageText, pickRange, evaluate, refText };
