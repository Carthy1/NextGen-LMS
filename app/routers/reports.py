import hashlib
from collections import defaultdict

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import HTMLResponse
from fastapi.templating import Jinja2Templates
from sqlalchemy.orm import Session

from app.audit import log_audit
from app.auth import require_roles
from app.config import settings
from app.database import get_db
from app.flags import compute_age_days, format_reference_interval, select_reference_range
from app.models import LabOrder, User

router = APIRouter(prefix="/reports")
templates = Jinja2Templates(directory="app/templates")
templates.env.globals["lab"] = settings


@router.get("/orders/{order_id}", response_class=HTMLResponse)
def report_a4(
    request: Request,
    order_id: int,
    user: User = Depends(require_roles("Admin", "Reception", "Lab_Tech", "Supervisor")),
    db: Session = Depends(get_db),
):
    order = db.get(LabOrder, order_id)
    if not order:
        raise HTTPException(status_code=404, detail="Order not found")

    age_days = compute_age_days(order.patient.date_of_birth, order.created_at)
    age_years = age_days // 365

    grouped = defaultdict(list)
    for it in order.items:
        ref = select_reference_range(it.test.reference_ranges, order.patient.sex, age_days)
        grouped[it.test.department].append({
            "item": it,
            "ref_text": format_reference_interval(ref, it.test.unit),
        })

    ver_code = hashlib.sha256(f"{order.id}:{order.order_number}:{settings.SECRET_KEY}".encode()).hexdigest()[:12].upper()
    log_audit(db, table_name="lab_orders", record_id=order.id, action="PRINT", user_id=user.id, new_data={"verification_code": ver_code}, request=request)
    db.commit()

    return templates.TemplateResponse(
        request,
        "report_a4.html",
        {
            "user": user,
            "order": order,
            "age_years": age_years,
            "grouped": dict(grouped),
            "verification_code": ver_code,
        },
    )
