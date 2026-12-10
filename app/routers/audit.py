from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import HTMLResponse
from fastapi.templating import Jinja2Templates
from sqlalchemy.orm import Session

from app.auth import require_roles
from app.config import settings
from app.database import get_db
from app.models import AuditLog, User

router = APIRouter(prefix="/audit")
templates = Jinja2Templates(directory="app/templates")
templates.env.globals["lab"] = settings


@router.get("", response_class=HTMLResponse)
def audit_logs_page(
    request: Request,
    action: str = Query(""),
    table_name: str = Query(""),
    user: User = Depends(require_roles("Admin", "Supervisor")),
    db: Session = Depends(get_db),
):
    q = db.query(AuditLog)
    if action:
        q = q.filter(AuditLog.action == action)
    if table_name:
        q = q.filter(AuditLog.table_name == table_name)
    logs = q.order_by(AuditLog.created_at.desc()).limit(250).all()
    return templates.TemplateResponse(
        request,
        "audit_logs.html",
        {"user": user, "active_nav": "audit", "logs": logs, "action": action, "table_name": table_name},
    )
