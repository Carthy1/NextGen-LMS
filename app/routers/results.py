from datetime import datetime, timezone

from fastapi import APIRouter, Depends, Form, HTTPException, Query, Request, status
from fastapi.responses import HTMLResponse, RedirectResponse
from fastapi.templating import Jinja2Templates
from sqlalchemy.orm import Session

from app.audit import log_audit
from app.auth import require_roles
from app.config import settings
from app.database import get_db
from app.flags import compute_age_days, evaluate_flag, format_reference_interval, select_reference_range
from app.models import LabOrder, OrderItem, Test, TestResult, User

router = APIRouter()
templates = Jinja2Templates(directory="app/templates")
templates.env.globals["lab"] = settings


def _recompute_order_status(order: LabOrder):
    statuses = [it.status for it in order.items]
    if not statuses:
        return
    if all(s in ("Verified", "Amended") for s in statuses):
        order.status = "Completed"
    elif any(s in ("Verified", "Amended") for s in statuses):
        order.status = "Partially_Verified"
    elif any(s == "Entered" for s in statuses):
        order.status = "In_Progress"


@router.get("/worklist", response_class=HTMLResponse)
def worklist(
    request: Request,
    department: str = Query(""),
    user: User = Depends(require_roles("Admin", "Lab_Tech", "Supervisor")),
    db: Session = Depends(get_db),
):
    q = db.query(OrderItem).join(Test).filter(OrderItem.status.in_(["Pending", "Entered"]))
    if department:
        q = q.filter(Test.department == department)
    items = q.order_by(OrderItem.order_id.desc(), OrderItem.id).limit(200).all()
    return templates.TemplateResponse(
        request,
        "worklist.html",
        {"user": user, "active_nav": "worklist", "items": items, "department": department},
    )


@router.get("/orders/{order_id}/results", response_class=HTMLResponse)
def result_entry_page(
    request: Request,
    order_id: int,
    user: User = Depends(require_roles("Admin", "Lab_Tech", "Supervisor")),
    db: Session = Depends(get_db),
):
    order = db.get(LabOrder, order_id)
    if not order:
        raise HTTPException(status_code=404, detail="Order not found")

    age_days = compute_age_days(order.patient.date_of_birth, order.created_at)
    rows = []
    has_critical = False
    for it in order.items:
        ref = select_reference_range(it.test.reference_ranges, order.patient.sex, age_days)
        if it.result and it.result.flag in ("Critical_Low", "Critical_High"):
            has_critical = True
        rows.append({
            "item": it,
            "ref": ref,
            "ref_text": format_reference_interval(ref, it.test.unit),
        })

    return templates.TemplateResponse(
        request,
        "result_entry.html",
        {
            "user": user,
            "active_nav": "worklist",
            "order": order,
            "age_days": age_days,
            "rows": rows,
            "has_critical": has_critical,
        },
    )


@router.post("/orders/{order_id}/results")
async def save_results(
    request: Request,
    order_id: int,
    user: User = Depends(require_roles("Admin", "Lab_Tech", "Supervisor")),
    db: Session = Depends(get_db),
):
    order = db.get(LabOrder, order_id)
    if not order:
        raise HTTPException(status_code=404, detail="Order not found")

    form = await request.form()
    age_days = compute_age_days(order.patient.date_of_birth, order.created_at)
    now = datetime.now(timezone.utc)

    for it in order.items:
        raw_val = form.get(f"val_{it.id}")
        if raw_val is None or str(raw_val).strip() == "":
            continue
        val_str = str(raw_val).strip()

        if it.result and it.result.is_locked:
            raise HTTPException(status_code=409, detail=f"Result for {it.test.code} is locked; use Amend.")

        num_val = None
        txt_val = None
        if it.test.result_type == "Numeric":
            try:
                num_val = float(val_str)
            except ValueError:
                raise HTTPException(status_code=400, detail=f"Invalid numeric value for {it.test.code}: {val_str}")
        else:
            txt_val = val_str

        ref = select_reference_range(it.test.reference_ranges, order.patient.sex, age_days)
        flag = evaluate_flag(it.test.result_type, num_val, txt_val, ref)

        if it.result:
            old = {"value_numeric": it.result.value_numeric, "value_text": it.result.value_text, "flag": it.result.flag}
            it.result.value_numeric = num_val
            it.result.value_text = txt_val
            it.result.flag = flag
            it.result.entered_by = user.id
            it.result.entered_at = now
            log_audit(db, table_name="test_results", record_id=it.result.id, action="UPDATE", user_id=user.id, old_data=old, new_data={"value_numeric": num_val, "value_text": txt_val, "flag": flag}, request=request)
        else:
            res = TestResult(
                order_item_id=it.id,
                value_numeric=num_val,
                value_text=txt_val,
                flag=flag,
                entered_by=user.id,
                entered_at=now,
            )
            db.add(res)
            db.flush()
            log_audit(db, table_name="test_results", record_id=res.id, action="CREATE", user_id=user.id, new_data={"value_numeric": num_val, "value_text": txt_val, "flag": flag}, request=request)

        it.status = "Entered"

    _recompute_order_status(order)
    db.commit()
    return RedirectResponse(url=f"/orders/{order.id}/results", status_code=status.HTTP_303_SEE_OTHER)


@router.get("/verification", response_class=HTMLResponse)
def verification_queue(
    request: Request,
    user: User = Depends(require_roles("Admin", "Supervisor")),
    db: Session = Depends(get_db),
):
    items = db.query(OrderItem).filter(OrderItem.status == "Entered").order_by(OrderItem.order_id.desc()).all()
    return templates.TemplateResponse(
        request,
        "verification.html",
        {"user": user, "active_nav": "verification", "items": items},
    )


@router.post("/verification/{order_item_id}/verify")
def verify_item(
    request: Request,
    order_item_id: int,
    user: User = Depends(require_roles("Admin", "Supervisor")),
    db: Session = Depends(get_db),
):
    it = db.get(OrderItem, order_item_id)
    if not it or not it.result:
        raise HTTPException(status_code=404, detail="Result not found")

    now = datetime.now(timezone.utc)
    it.result.is_locked = True
    it.result.verified_by = user.id
    it.result.verified_at = now
    it.status = "Verified"
    _recompute_order_status(it.order)
    log_audit(db, table_name="test_results", record_id=it.result.id, action="VERIFY", user_id=user.id, new_data={"is_locked": True}, request=request)
    db.commit()
    return RedirectResponse(url="/verification", status_code=status.HTTP_303_SEE_OTHER)


@router.post("/results/{order_item_id}/amend")
def amend_result(
    request: Request,
    order_item_id: int,
    new_value: str = Form(...),
    amendment_reason: str = Form(...),
    user: User = Depends(require_roles("Admin", "Supervisor")),
    db: Session = Depends(get_db),
):
    it = db.get(OrderItem, order_item_id)
    if not it or not it.result:
        raise HTTPException(status_code=404, detail="Result not found")
    reason = amendment_reason.strip()
    if not reason:
        raise HTTPException(status_code=400, detail="Amendment reason is required")

    age_days = compute_age_days(it.order.patient.date_of_birth, it.order.created_at)
    ref = select_reference_range(it.test.reference_ranges, it.order.patient.sex, age_days)

    num_val = float(new_value) if it.test.result_type == "Numeric" else None
    txt_val = None if it.test.result_type == "Numeric" else new_value.strip()
    flag = evaluate_flag(it.test.result_type, num_val, txt_val, ref)

    old = {"value_numeric": it.result.value_numeric, "value_text": it.result.value_text, "flag": it.result.flag}
    it.result.value_numeric = num_val
    it.result.value_text = txt_val
    it.result.flag = flag
    it.result.amendment_reason = reason
    it.result.amended_by = user.id
    it.result.amended_at = datetime.now(timezone.utc)
    it.status = "Amended"
    _recompute_order_status(it.order)

    log_audit(
        db,
        table_name="test_results",
        record_id=it.result.id,
        action="AMEND",
        user_id=user.id,
        old_data=old,
        new_data={"value_numeric": num_val, "value_text": txt_val, "flag": flag, "reason": reason},
        request=request,
    )
    db.commit()
    return RedirectResponse(url=f"/orders/{it.order_id}/results", status_code=status.HTTP_303_SEE_OTHER)
