from datetime import date, datetime

from app.models import ReferenceRange


def compute_age_days(dob: date, at_dt: datetime | date | None = None) -> int:
    ref = at_dt.date() if isinstance(at_dt, datetime) else (at_dt or date.today())
    return max(0, (ref - dob).days)


def select_reference_range(
    ranges: list[ReferenceRange],
    sex: str,
    age_days: int,
) -> ReferenceRange | None:
    """Pick the most specific reference range: exact sex match & narrowest age span first."""
    candidates = [
        r for r in ranges
        if r.sex in (sex, "Any") and r.age_min_days <= age_days <= r.age_max_days
    ]
    if not candidates:
        return None
    candidates.sort(key=lambda r: (0 if r.sex == sex else 1, r.age_max_days - r.age_min_days))
    return candidates[0]


def evaluate_flag(
    result_type: str,
    value_numeric: float | None,
    value_text: str | None,
    ref: ReferenceRange | None,
) -> str:
    if result_type == "Numeric" and value_numeric is not None and ref is not None:
        if ref.critical_low is not None and value_numeric <= ref.critical_low:
            return "Critical_Low"
        if ref.critical_high is not None and value_numeric >= ref.critical_high:
            return "Critical_High"
        if ref.normal_min is not None and value_numeric < ref.normal_min:
            return "Low"
        if ref.normal_max is not None and value_numeric > ref.normal_max:
            return "High"
        return "Normal"

    if result_type == "Qualitative" and value_text is not None and ref is not None and ref.normal_text:
        if value_text.strip().lower() != ref.normal_text.strip().lower():
            return "Abnormal"
    return "Normal"


def format_reference_interval(ref: ReferenceRange | None, unit: str | None = None) -> str:
    if not ref:
        return "—"
    if ref.normal_min is not None and ref.normal_max is not None:
        u = f" {unit}" if unit else ""
        return f"{ref.normal_min:g} – {ref.normal_max:g}{u}"
    if ref.normal_text:
        return ref.normal_text
    return "—"
