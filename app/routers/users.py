from fastapi import APIRouter, Depends, Form, HTTPException, Request, status
from fastapi.responses import HTMLResponse, RedirectResponse
from fastapi.templating import Jinja2Templates
from sqlalchemy.orm import Session

from app.audit import log_audit
from app.auth import hash_password, require_roles
from app.config import settings
from app.database import get_db
from app.models import User

router = APIRouter(prefix="/users")
templates = Jinja2Templates(directory="app/templates")
templates.env.globals["lab"] = settings


@router.get("", response_class=HTMLResponse)
def list_users(
    request: Request,
    user: User = Depends(require_roles("Admin")),
    db: Session = Depends(get_db),
):
    users = db.query(User).order_by(User.id).all()
    return templates.TemplateResponse(request, "users.html", {"user": user, "active_nav": "users", "users": users})


@router.post("")
def create_user(
    request: Request,
    username: str = Form(...),
    full_name: str = Form(...),
    role: str = Form(...),
    password: str = Form(...),
    user: User = Depends(require_roles("Admin")),
    db: Session = Depends(get_db),
):
    uname = username.strip().lower()
    if db.query(User).filter(User.username == uname).first():
        raise HTTPException(status_code=400, detail=f"Username '{uname}' already exists")
    u = User(username=uname, full_name=full_name.strip(), role=role, password_hash=hash_password(password), is_active=True)
    db.add(u)
    db.flush()
    log_audit(db, table_name="users", record_id=u.id, action="CREATE", user_id=user.id, new_data={"username": uname, "role": role}, request=request)
    db.commit()
    return RedirectResponse(url="/users", status_code=status.HTTP_303_SEE_OTHER)


@router.post("/{target_id}/toggle")
def toggle_user(
    request: Request,
    target_id: int,
    user: User = Depends(require_roles("Admin")),
    db: Session = Depends(get_db),
):
    target = db.get(User, target_id)
    if not target:
        raise HTTPException(status_code=404, detail="User not found")
    if target.id == user.id:
        raise HTTPException(status_code=400, detail="Cannot deactivate your own account")
    target.is_active = not target.is_active
    log_audit(db, table_name="users", record_id=target.id, action="UPDATE", user_id=user.id, new_data={"is_active": target.is_active}, request=request)
    db.commit()
    return RedirectResponse(url="/users", status_code=status.HTTP_303_SEE_OTHER)


@router.post("/{target_id}/reset-password")
def reset_password(
    request: Request,
    target_id: int,
    new_password: str = Form(...),
    user: User = Depends(require_roles("Admin")),
    db: Session = Depends(get_db),
):
    target = db.get(User, target_id)
    if not target:
        raise HTTPException(status_code=404, detail="User not found")
    target.password_hash = hash_password(new_password)
    log_audit(db, table_name="users", record_id=target.id, action="UPDATE", user_id=user.id, new_data={"password_reset": True}, request=request)
    db.commit()
    return RedirectResponse(url="/users", status_code=status.HTTP_303_SEE_OTHER)
