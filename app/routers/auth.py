from fastapi import APIRouter, Depends, Form, Request, status
from fastapi.responses import HTMLResponse, RedirectResponse
from fastapi.templating import Jinja2Templates
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.audit import log_audit
from app.auth import get_current_user, verify_password
from app.config import settings
from app.database import get_db
from app.models import LabOrder, OrderItem, Specimen, TestResult, User

router = APIRouter()
templates = Jinja2Templates(directory="app/templates")
templates.env.globals["lab"] = settings


@router.get("/login", response_class=HTMLResponse)
def login_page(request: Request):
    return templates.TemplateResponse(request, "login.html", {"error": None})


@router.post("/login")
def login_submit(
    request: Request,
    username: str = Form(...),
    password: str = Form(...),
    db: Session = Depends(get_db),
):
    user = db.query(User).filter(User.username == username.strip()).first()
    if not user or not user.is_active or not verify_password(password, user.password_hash):
        return templates.TemplateResponse(
            request,
            "login.html",
            {"error": "Invalid username or password."},
            status_code=status.HTTP_401_UNAUTHORIZED,
        )
    request.session["user_id"] = user.id
    log_audit(db, table_name="users", record_id=user.id, action="LOGIN", user_id=user.id, request=request)
    db.commit()
    return RedirectResponse(url="/", status_code=status.HTTP_303_SEE_OTHER)


@router.post("/logout")
@router.get("/logout")
def logout(request: Request):
    request.session.clear()
    return RedirectResponse(url="/login", status_code=status.HTTP_303_SEE_OTHER)


@router.get("/", response_class=HTMLResponse)
def dashboard(request: Request, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    total_orders = db.query(func.count(LabOrder.id)).scalar() or 0
    pending_specimens = db.query(func.count(Specimen.id)).filter(Specimen.status == "Pending_Collection").scalar() or 0
    pending_results = db.query(func.count(OrderItem.id)).filter(OrderItem.status == "Pending").scalar() or 0
    awaiting_verify = db.query(func.count(OrderItem.id)).filter(OrderItem.status == "Entered").scalar() or 0
    critical_count = (
        db.query(func.count(TestResult.id))
        .filter(TestResult.flag.in_(["Critical_Low", "Critical_High"]))
        .scalar() or 0
    )
    recent_orders = db.query(LabOrder).order_by(LabOrder.created_at.desc()).limit(10).all()

    return templates.TemplateResponse(
        request,
        "dashboard.html",
        {
            "user": user,
            "active_nav": "dashboard",
            "stats": {
                "total_orders": total_orders,
                "pending_specimens": pending_specimens,
                "pending_results": pending_results,
                "awaiting_verify": awaiting_verify,
                "critical_count": critical_count,
            },
            "recent_orders": recent_orders,
        },
    )
