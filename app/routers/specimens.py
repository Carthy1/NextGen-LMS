from datetime import datetime, timezone

from fastapi import APIRouter, Depends, Form, HTTPException, Request, status
from fastapi.responses import HTMLResponse, RedirectResponse
from fastapi.templating import Jinja2Templates
from sqlalchemy.orm import Session

from app.audit import log_audit
from app.auth import require_roles
from app.config import settings
from app.database import get_db
from app.models import Specimen, User

router = APIRouter(prefix="/specimens")
templates = Jinja2Templates(directory="app/templates")
templates.env.globals["lab"] = settings


@router.get("", response_class=HTMLResponse)
def list_specimens(
    request: Request,
    user: User = Depends(require_roles("Admin", "Reception", "Lab_Tech", "Supervisor")),
    db: Session = Depends(get_db),
):
    specimens = db.query(Specimen).order_by(Specimen.id.desc()).limit(150).all()
    return templates.TemplateResponse(
        request,
        "specimens.html",
        {"user": user, "active_nav": "specimens", "specimens": specimens},
    )


@router.post("/{specimen_id}/receive")
def receive_specimen(
    request: Request,
    specimen_id: int,
    user: User = Depends(require_roles("Admin", "Reception", "Lab_Tech")),
    db: Session = Depends(get_db),
):
    sp = db.get(Specimen, specimen_id)
    if not sp:
        raise HTTPException(status_code=404, detail="Specimen not found")
    now = datetime.now(timezone.utc)
    sp.collected_at = sp.collected_at or now
    sp.collected_by = sp.collected_by or user.id
    sp.received_at = now
    sp.status = "Received"
    if sp.order.status == "Registered":
        sp.order.status = "In_Progress"
    log_audit(
        db,
        table_name="specimens",
        record_id=sp.id,
        action="UPDATE",
        user_id=user.id,
        new_data={"status": "Received"},
        request=request,
    )
    db.commit()
    return RedirectResponse(url="/specimens", status_code=status.HTTP_303_SEE_OTHER)


@router.post("/{specimen_id}/reject")
def reject_specimen(
    request: Request,
    specimen_id: int,
    rejection_reason: str = Form(...),
    user: User = Depends(require_roles("Admin", "Lab_Tech", "Supervisor")),
    db: Session = Depends(get_db),
):
    sp = db.get(Specimen, specimen_id)
    if not sp:
        raise HTTPException(status_code=404, detail="Specimen not found")
    reason = rejection_reason.strip()
    if not reason:
        raise HTTPException(status_code=400, detail="Rejection reason is mandatory")
    sp.status = "Rejected"
    sp.rejection_reason = reason
    log_audit(
        db,
        table_name="specimens",
        record_id=sp.id,
        action="REJECT",
        user_id=user.id,
        new_data={"status": "Rejected", "rejection_reason": reason},
        request=request,
    )
    db.commit()
    return RedirectResponse(url="/specimens", status_code=status.HTTP_303_SEE_OTHER)


@router.get("/{specimen_id}/label", response_class=HTMLResponse)
def label_print(
    request: Request,
    specimen_id: int,
    user: User = Depends(require_roles("Admin", "Reception", "Lab_Tech", "Supervisor")),
    db: Session = Depends(get_db),
):
    sp = db.get(Specimen, specimen_id)
    if not sp:
        raise HTTPException(status_code=404, detail="Specimen not found")
    return templates.TemplateResponse(request, "label_print.html", {"user": user, "specimen": sp})
