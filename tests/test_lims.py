from datetime import date, datetime, timezone
from decimal import Decimal

from app.flags import compute_age_days, evaluate_flag, select_reference_range
from app.models import ReferenceRange


def test_age_days_and_reference_range_selection():
    dob = date(2000, 1, 1)
    at = datetime(2026, 1, 1, tzinfo=timezone.utc)
    age_days = compute_age_days(dob, at)
    assert age_days >= 9496

    r_any = ReferenceRange(test_id=1, sex="Any", age_min_days=0, age_max_days=43800, normal_min=10.0, normal_max=18.0)
    r_female = ReferenceRange(test_id=1, sex="F", age_min_days=4380, age_max_days=43800, normal_min=12.0, normal_max=15.5, critical_low=7.0, critical_high=20.0)

    picked = select_reference_range([r_any, r_female], "F", age_days)
    assert picked is r_female

    assert evaluate_flag("Numeric", 6.5, None, picked) == "Critical_Low"
    assert evaluate_flag("Numeric", 11.0, None, picked) == "Low"
    assert evaluate_flag("Numeric", 13.5, None, picked) == "Normal"
    assert evaluate_flag("Numeric", 17.0, None, picked) == "High"
    assert evaluate_flag("Numeric", 21.0, None, picked) == "Critical_High"


def test_qualitative_flagging():
    r_qual = ReferenceRange(test_id=2, sex="Any", age_min_days=0, age_max_days=43800, normal_text="Negative")
    assert evaluate_flag("Qualitative", None, "Negative", r_qual) == "Normal"
    assert evaluate_flag("Qualitative", None, "Positive", r_qual) == "Abnormal"
