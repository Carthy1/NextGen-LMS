from datetime import datetime
from decimal import Decimal

from fastapi import APIRouter, Depends, Form, HTTPException, Request, status
from fastapi.responses import HTMLResponse, RedirectResponse
from fastapi.templating import Jinja2Templates
from sqlalchemy.orm import Session

from app.audit import log_audit
from app.auth import require_roles
from app.config import settings
from app.database import get_db
from app.models import LabOrder, OrderItem, Patient, Specimen, Test, User

router = APIRouter(prefix="/orders")
templates = Jinja2Templates(directory="app/templates")
templates.env.globals["lab"] = settings


def _next_order_number(db: Session) -> str:
    year = datetime.now().year
    count = db.query(LabOrder).count() + 1
    while db.query(LabOrder).filter(LabOrder.order_number == f"ORD-{year}-{count:04d}").first():
        count += 1
    return f"ORD-{year}-{count:04d}"


def _next_specimen_code(db: Session) -> str:
    count = db.query(Specimen).count() + 101
    while db.query(Specimen).filter(Specimen.specimen_code == f"SP-{count:06d}").first():
        count += 1
    return f"SP-{count:06d}"


@router.get("", response_class=HTMLResponse)
def list_orders(
    request: Request,
    user: User = Depends(require_roles("Admin", "Reception", "Lab_Tech", "Supervisor")),
    db: Session = Depends(get_db),
):
    orders = db.query(LabOrder).order_by(LabOrder.created_at.desc()).limit(100).all()
    patients = db.query(Patient).order_by(Patient.full_name).all()
    tests = db.query(Test).filter(Test.is_active.is_(True)).order_by(Test.department, Test.name).all()
    return templates.TemplateResponse(
        request,
        "orders.html",
        {"user": user, "active_nav": "orders", "orders": orders, "patients": patients, "tests": tests},
    )


@router.post("")
def create_order(
    request: Request,
    patient_id: int = Form(...),
    referring_clinician: str = Form(""),
    referring_facility: str = Form(""),
    test_ids: list[int] = Form(...),
    amount_paid: Decimal = Form(Decimal("0.00")),
    user: User = Depends(require_roles("Admin", "Reception")),
    db: Session = Depends(get_db),
):
    selected_tests = db.query(Test).filter(Test.id.in_(test_ids), Test.is_active.is_(True)).all()
    if not selected_tests:
        raise HTTPException(status_code=400, detail="Select at least one active test.")

    total = sum((Decimal(str(t.price)) for t in selected_tests), Decimal("0.00"))
    paid = max(Decimal("0.00"), min(amount_paid, total))
    pay_status = "Paid" if paid >= total else ("Partial" if paid > 0 else "Unpaid")

    order = LabOrder(
        order_number=_next_order_number(db),
        patient_id=patient_id,
        referring_clinician=referring_clinician.strip() or None,
        referring_facility=referring_facility.strip() or None,
        status="Registered",
        payment_status=pay_status,
        total_amount=total,
        amount_paid=paid,
        created_by=user.id,
    )
    db.add(order)
    db.flush()

    # Group tests by default_specimen_type so one specimen per sample type is generated
    specimens_by_type: dict[str, Specimen] = {}
    for t in selected_tests:
        stype = t.default_specimen_type or "Serum"
        if stype not in specimens_by_type:
            sp = Specimen(
                order_id=order.id,
                specimen_code=_next_specimen_code(db),
                specimen_type=stype,
                status="Pending_Collection",
            )
            db.add(sp)
            db.flush()
            specimens_by_type[stype] = sp

        db.add(OrderItem(order_id=order.id, specimen_id=specimens_by_type[stype].id, test_id=t.id, status="Pending"))

    log_audit(
        db,
        table_name="lab_orders",
        record_id=order.id,
        action="CREATE",
        user_id=user.id,
        new_data={"order_number": order.order_number, "total": str(total), "paid": str(paid)},
        request=request,
    )
    db.commit()
    return RedirectResponse(url=f"/orders/{order.id}/receipt", status_code=status.HTTP_303_SEE_OTHER)


@router.get("/{order_id}/receipt", response_class=HTMLResponse)
def receipt_print(
    request: Request,
    order_id: int,
    user: User = Depends(require_roles("Admin", "Reception", "Supervisor")),
    db: Session = Depends(get_db),
):
    order = db.get(LabOrder, order_id)
    if not order:
        raise HTTPException(status_code=404, detail="Order not found")
    log_audit(db, table_name="lab_orders", record_id=order.id, action="PRINT", user_id=user.id, request=request)
    db.commit()
    return templates.TemplateResponse(request, "receipt_print.html", {"user": user, "order": order})


@router.post("/{order_id}/pay")
def record_payment(
    request: Request,
    order_id: int,
    amount: Decimal = Form(...),
    user: User = Depends(require_roles("Admin", "Reception")),
    db: Session = Depends(get_db),
):
    order = db.get(LabOrder, order_id)
    if not order:
        raise HTTPException(status_code=404, detail="Order not found")
    new_paid = min(order.total_amount, order.amount_paid + max(Decimal("0.00"), amount))
    order.amount_paid = new_paid
    order.payment_status = "Paid" if new_paid >= order.total_amount else ("Partial" if new_paid > 0 else "Unpaid")
    log_audit(db, table_name="lab_orders", record_id=order.id, action="UPDATE", user_id=user.id, new_data={"amount_paid": str(new_paid), "payment_status": order.payment_status}, request=request)
    db.commit()
    return RedirectResponse(url="/orders", status_code=status.HTTP_303_SEE_OTHER)


@router.post("/{order_id}/cancel")
def cancel_order(
    request: Request,
    order_id: int,
    user: User = Depends(require_roles("Admin", "Reception", "Supervisor")),
    db: Session = Depends(get_db),
):
    order = db.get(LabOrder, order_id)
    if not order:
        raise HTTPException(status_code=404, detail="Order not found")
    if any(it.status in ("Verified", "Amended") for it in order.items):
        raise HTTPException(status_code=409, detail="Cannot cancel an order with verified results")
    order.status = "Cancelled"
    log_audit(db, table_name="lab_orders", record_id=order.id, action="UPDATE", user_id=user.id, new_data={"status": "Cancelled"}, request=request)
    db.commit()
    return RedirectResponse(url="/orders", status_code=status.HTTP_303_SEE_OTHER)
