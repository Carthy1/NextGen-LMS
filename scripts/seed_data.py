"""Idempotent seed script for default LIMS users, tests, and reference ranges."""
import os
import sys
from decimal import Decimal

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from app.auth import hash_password
from app.database import SessionLocal, init_db
from app.models import ReferenceRange, Test, User


def seed():
    init_db()
    db = SessionLocal()
    try:
        default_users = [
            ("admin", "System Administrator", "Admin", "Admin@123!"),
            ("reception", "Front Desk Reception", "Reception", "Reception@123!"),
            ("tech", "Laboratory Technician", "Lab_Tech", "Tech@123!"),
            ("supervisor", "Lab Supervisor", "Supervisor", "Supervisor@123!"),
        ]
        for username, full_name, role, pw in default_users:
            if not db.query(User).filter(User.username == username).first():
                db.add(User(username=username, full_name=full_name, role=role, password_hash=hash_password(pw)))

        default_tests = [
            ("HB", "Hemoglobin", "Hematology", "g/dL", "Numeric", "Whole_Blood", Decimal("15.00"), [
                ("M", 4380, 43800, 13.5, 17.5, 7.0, 20.0, None),
                ("F", 4380, 43800, 12.0, 15.5, 7.0, 20.0, None),
                ("Any", 0, 4379, 11.0, 14.5, 6.5, 19.0, None),
            ]),
            ("FBS", "Fasting Blood Sugar", "Biochemistry", "mg/dL", "Numeric", "Serum", Decimal("12.00"), [
                ("Any", 0, 43800, 70.0, 99.0, 45.0, 400.0, None),
            ]),
            ("CREAT", "Serum Creatinine", "Biochemistry", "mg/dL", "Numeric", "Serum", Decimal("18.00"), [
                ("M", 0, 43800, 0.7, 1.3, 0.3, 6.0, None),
                ("F", 0, 43800, 0.6, 1.1, 0.3, 6.0, None),
            ]),
            ("MALARIA", "Malaria RDT / Smear", "Microbiology", None, "Qualitative", "Whole_Blood", Decimal("10.00"), [
                ("Any", 0, 43800, None, None, None, None, "Negative"),
            ]),
            ("WIDAL", "Widal Agglutination", "Serology", None, "Qualitative", "Serum", Decimal("14.00"), [
                ("Any", 0, 43800, None, None, None, None, "Non-Reactive"),
            ]),
            ("URINE_PROT", "Urine Protein", "Urinalysis", None, "Qualitative", "Urine", Decimal("8.00"), [
                ("Any", 0, 43800, None, None, None, None, "Negative"),
            ]),
        ]

        for code, name, dept, unit, rtype, stype, price, ranges in default_tests:
            t = db.query(Test).filter(Test.code == code).first()
            if not t:
                t = Test(code=code, name=name, department=dept, unit=unit, result_type=rtype, default_specimen_type=stype, price=price)
                db.add(t)
                db.flush()
                for sex, amin, amax, nmin, nmax, clow, chigh, ntxt in ranges:
                    db.add(ReferenceRange(
                        test_id=t.id, sex=sex, age_min_days=amin, age_max_days=amax,
                        normal_min=nmin, normal_max=nmax, critical_low=clow, critical_high=chigh, normal_text=ntxt,
                    ))

        db.commit()
        print("Seed completed successfully.")
    finally:
        db.close()


if __name__ == "__main__":
    seed()
