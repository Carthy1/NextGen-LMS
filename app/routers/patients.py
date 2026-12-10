from datetime import date, datetime

from fastapi import APIRouter, Depends, Form, Query, Request, status
from fastapi.responses import HTMLResponse, RedirectResponse
from fastapi.templating import Jinja2Templates
from sqlalchemy import or_
from sqlalchemy.orm import Session

from app.audit import log_audit
from app.auth import require_roles
from app.config import settings
from app.database import get_db
from app.models import Patient, User

router = APIRouter(prefix="/patients")
templates = Jinja2Templates(directory="app/templates")
templates.env.globals["lab"] = settings


def _next_patient_code(db: Session) -> str:
    year = datetime.now().year
    count = db.query(Patient).count() + 1
    while db.query(Patient).filter(Patient.patient_code == f"PT-{year}-{count:04d}").first():
        count += 1
    return f"PT-{year}-{count:04d}"


@router.get("", response_class=HTMLResponse)
def list_patients(
    request: Request,
    q: str = Query("", alias="q"),
    user: User = Depends(require_roles("Admin", "Reception", "Lab_Tech", "Supervisor")),
    db: Session = Depends(get_db),
):
    query = db.query(Patient)
    if q.strip():
        like = f"%{q.strip()}%"
        query = query.filter(
            or_(
                Patient.patient_code.ilike(like),
                Patient.full_name.ilike(like),
                Patient.phone.ilike(like),
            )
        )
    patients = query.order_by(Patient.created_at.desc()).limit(100).all()
    return templates.TemplateResponse(
        request,
        "patients.html",
        {"user": user, "active_nav": "patients", "patients": patients, "q": q, "dup_warning": None},
    )


@router.post("")
def create_patient(
    request: Request,
    full_name: str = Form(...),
    date_of_birth: date = Form(...),
    sex: str = Form(...),
    phone: str = Form(""),
    address: str = Form(""),
    confirm_duplicate: str = Form(""),
    user: User = Depends(require_roles("Admin", "Reception")),
    db: Session = Depends(get_db),
):
    clean_name = full_name.strip()
    clean_phone = phone.strip() or None

    if confirm_duplicate != "yes":
        dup_query = db.query(Patient).filter(
            or_(
                (Patient.full_name.ilike(clean_name)) & (Patient.date_of_birth == date_of_birth),
                (Patient.phone == clean_phone) if clean_phone else False,
            )
        )
        dups = dup_query.all()
        if dups:
            patients = db.query(Patient).order_by(Patient.created_at.desc()).limit(100).all()
            return templates.TemplateResponse(
                request,
                "patients.html",
                {
                    "user": user,
                    "active_nav": "patients",
                    "patients": patients,
                    "q": "",
                    "dup_warning": dups,
                    "form_data": {
                        "full_name": clean_name,
                        "date_of_birth": date_of_birth.isoformat(),
                        "sex": sex,
                        "phone": phone,
                        "address": address,
                    },
                },
            )

    pt = Patient(
        patient_code=_next_patient_code(db),
        full_name=clean_name,
        date_of_birth=date_of_birth,
        sex=sex,
        phone=clean_phone,
        address=address.strip() or None,
    )
    db.add(pt)
    db.flush()
    log_audit(
        db,
        table_name="patients",
        record_id=pt.id,
        action="CREATE",
        user_id=user.id,
        new_data={"patient_code": pt.patient_code, "full_name": pt.full_name},
        request=request,
    )
    db.commit()
    return RedirectResponse(url="/patients", status_code=status.HTTP_303_SEE_OTHER)
