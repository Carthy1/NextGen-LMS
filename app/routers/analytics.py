from decimal import Decimal

from fastapi import APIRouter, Depends, Request
from fastapi.responses import HTMLResponse
from fastapi.templating import Jinja2Templates
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.auth import require_roles
from app.config import settings
from app.database import get_db
from app.models import LabOrder, OrderItem, Test, TestResult, User

router = APIRouter(prefix="/analytics")
templates = Jinja2Templates(directory="app/templates")
templates.env.globals["lab"] = settings


@router.get("", response_class=HTMLResponse)
def analytics_page(
    request: Request,
    user: User = Depends(require_roles("Admin", "Supervisor")),
    db: Session = Depends(get_db),
):
    total_billed = db.query(func.coalesce(func.sum(LabOrder.total_amount), 0)).filter(LabOrder.status != "Cancelled").scalar() or Decimal("0.00")
    total_collected = db.query(func.coalesce(func.sum(LabOrder.amount_paid), 0)).filter(LabOrder.status != "Cancelled").scalar() or Decimal("0.00")
    outstanding = Decimal(str(total_billed)) - Decimal(str(total_collected))

    by_status = db.query(LabOrder.status, func.count(LabOrder.id)).group_by(LabOrder.status).all()
    by_dept = (
        db.query(Test.department, func.count(OrderItem.id))
        .join(OrderItem, OrderItem.test_id == Test.id)
        .group_by(Test.department)
        .order_by(func.count(OrderItem.id).desc())
        .all()
    )
    top_tests = (
        db.query(Test.code, Test.name, func.count(OrderItem.id))
        .join(OrderItem, OrderItem.test_id == Test.id)
        .group_by(Test.id, Test.code, Test.name)
        .order_by(func.count(OrderItem.id).desc())
        .limit(10)
        .all()
    )
    by_flag = db.query(TestResult.flag, func.count(TestResult.id)).group_by(TestResult.flag).all()

    return templates.TemplateResponse(
        request,
        "analytics.html",
        {
            "user": user,
            "active_nav": "analytics",
            "total_billed": total_billed,
            "total_collected": total_collected,
            "outstanding": outstanding,
            "by_status": by_status,
            "by_dept": by_dept,
            "top_tests": top_tests,
            "by_flag": by_flag,
        },
    )
