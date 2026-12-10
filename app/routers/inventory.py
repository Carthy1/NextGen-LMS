from datetime import date

from fastapi import APIRouter, Depends, Form, HTTPException, Request, status
from fastapi.responses import HTMLResponse, RedirectResponse
from fastapi.templating import Jinja2Templates
from sqlalchemy.orm import Session

from app.audit import log_audit
from app.auth import require_roles
from app.config import settings
from app.database import get_db
from app.models import Reagent, User

router = APIRouter(prefix="/inventory")
templates = Jinja2Templates(directory="app/templates")
templates.env.globals["lab"] = settings


@router.get("", response_class=HTMLResponse)
def list_inventory(
    request: Request,
    user: User = Depends(require_roles("Admin", "Lab_Tech", "Supervisor")),
    db: Session = Depends(get_db),
):
    reagents = db.query(Reagent).order_by(Reagent.name, Reagent.expiry_date).all()
    today = date.today()
    return templates.TemplateResponse(
        request,
        "inventory.html",
        {"user": user, "active_nav": "inventory", "reagents": reagents, "today": today},
    )


@router.post("")
def add_reagent(
    request: Request,
    name: str = Form(...),
    lot_number: str = Form(...),
    quantity: float = Form(...),
    unit: str = Form("kits"),
    expiry_date: str = Form(""),
    min_threshold: float = Form(5.0),
    user: User = Depends(require_roles("Admin", "Lab_Tech", "Supervisor")),
    db: Session = Depends(get_db),
):
    exp = date.fromisoformat(expiry_date) if expiry_date.strip() else None
    r = Reagent(
        name=name.strip(),
        lot_number=lot_number.strip(),
        quantity=quantity,
        unit=unit.strip() or "kits",
        expiry_date=exp,
        min_threshold=min_threshold,
    )
    db.add(r)
    db.flush()
    log_audit(db, table_name="reagents", record_id=r.id, action="CREATE", user_id=user.id, new_data={"name": r.name, "lot": r.lot_number}, request=request)
    db.commit()
    return RedirectResponse(url="/inventory", status_code=status.HTTP_303_SEE_OTHER)


@router.post("/{reagent_id}/adjust")
def adjust_reagent(
    request: Request,
    reagent_id: int,
    delta: float = Form(...),
    user: User = Depends(require_roles("Admin", "Lab_Tech", "Supervisor")),
    db: Session = Depends(get_db),
):
    r = db.get(Reagent, reagent_id)
    if not r:
        raise HTTPException(status_code=404, detail="Reagent not found")
    r.quantity = max(0.0, r.quantity + delta)
    log_audit(db, table_name="reagents", record_id=r.id, action="UPDATE", user_id=user.id, new_data={"quantity": r.quantity, "delta": delta}, request=request)
    db.commit()
    return RedirectResponse(url="/inventory", status_code=status.HTTP_303_SEE_OTHER)
