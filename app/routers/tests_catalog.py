import csv
import io
from decimal import Decimal

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile, status
from fastapi.responses import HTMLResponse, RedirectResponse, StreamingResponse
from fastapi.templating import Jinja2Templates
from sqlalchemy.orm import Session

from app.audit import log_audit
from app.auth import require_roles
from app.config import settings
from app.database import get_db
from app.models import ReferenceRange, Test, User

router = APIRouter(prefix="/catalog")
templates = Jinja2Templates(directory="app/templates")
templates.env.globals["lab"] = settings


@router.get("", response_class=HTMLResponse)
def catalog_page(
    request: Request,
    user: User = Depends(require_roles("Admin", "Supervisor", "Lab_Tech", "Reception")),
    db: Session = Depends(get_db),
):
    tests = db.query(Test).order_by(Test.department, Test.code).all()
    return templates.TemplateResponse(
        request,
        "tests_catalog.html",
        {"user": user, "active_nav": "catalog", "tests": tests},
    )


@router.post("/tests")
def create_test(
    request: Request,
    code: str = Form(...),
    name: str = Form(...),
    department: str = Form(...),
    unit: str = Form(""),
    result_type: str = Form("Numeric"),
    default_specimen_type: str = Form("Serum"),
    price: Decimal = Form(Decimal("0.00")),
    user: User = Depends(require_roles("Admin", "Supervisor")),
    db: Session = Depends(get_db),
):
    t = Test(
        code=code.strip().upper(),
        name=name.strip(),
        department=department,
        unit=unit.strip() or None,
        result_type=result_type,
        default_specimen_type=default_specimen_type,
        price=price,
        is_active=True,
    )
    db.add(t)
    db.flush()
    log_audit(db, table_name="tests", record_id=t.id, action="CREATE", user_id=user.id, new_data={"code": t.code}, request=request)
    db.commit()
    return RedirectResponse(url="/catalog", status_code=status.HTTP_303_SEE_OTHER)


@router.post("/ranges")
def add_reference_range(
    request: Request,
    test_id: int = Form(...),
    sex: str = Form("Any"),
    age_min_days: int = Form(0),
    age_max_days: int = Form(43800),
    normal_min: str = Form(""),
    normal_max: str = Form(""),
    critical_low: str = Form(""),
    critical_high: str = Form(""),
    normal_text: str = Form(""),
    user: User = Depends(require_roles("Admin", "Supervisor")),
    db: Session = Depends(get_db),
):
    if not db.get(Test, test_id):
        raise HTTPException(status_code=404, detail="Test not found")

    def _f(val: str) -> float | None:
        return float(val) if val.strip() else None

    rr = ReferenceRange(
        test_id=test_id,
        sex=sex,
        age_min_days=age_min_days,
        age_max_days=age_max_days,
        normal_min=_f(normal_min),
        normal_max=_f(normal_max),
        critical_low=_f(critical_low),
        critical_high=_f(critical_high),
        normal_text=normal_text.strip() or None,
    )
    db.add(rr)
    db.flush()
    log_audit(db, table_name="reference_ranges", record_id=rr.id, action="CREATE", user_id=user.id, new_data={"test_id": test_id}, request=request)
    db.commit()
    return RedirectResponse(url="/catalog", status_code=status.HTTP_303_SEE_OTHER)


@router.get("/export.csv")
def export_csv(
    user: User = Depends(require_roles("Admin", "Supervisor")),
    db: Session = Depends(get_db),
):
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["code", "name", "department", "unit", "result_type", "default_specimen_type", "price", "is_active"])
    for t in db.query(Test).order_by(Test.code).all():
        w.writerow([t.code, t.name, t.department, t.unit or "", t.result_type, t.default_specimen_type, str(t.price), t.is_active])
    buf.seek(0)
    return StreamingResponse(iter([buf.getvalue()]), media_type="text/csv", headers={"Content-Disposition": "attachment; filename=tests_catalog.csv"})


@router.post("/import")
async def import_csv(
    request: Request,
    file: UploadFile = File(...),
    user: User = Depends(require_roles("Admin", "Supervisor")),
    db: Session = Depends(get_db),
):
    raw = (await file.read()).decode("utf-8-sig")
    reader = csv.DictReader(io.StringIO(raw))
    for row in reader:
        code = (row.get("code") or "").strip().upper()
        if not code:
            continue
        existing = db.query(Test).filter(Test.code == code).first()
        if existing:
            existing.name = (row.get("name") or existing.name).strip()
            existing.department = (row.get("department") or existing.department).strip()
            existing.unit = (row.get("unit") or "").strip() or None
            existing.price = Decimal(row.get("price") or str(existing.price))
        else:
            db.add(Test(
                code=code,
                name=(row.get("name") or code).strip(),
                department=(row.get("department") or "General").strip(),
                unit=(row.get("unit") or "").strip() or None,
                result_type=(row.get("result_type") or "Numeric").strip(),
                default_specimen_type=(row.get("default_specimen_type") or "Serum").strip(),
                price=Decimal(row.get("price") or "0.00"),
                is_active=True,
            ))
    db.commit()
    return RedirectResponse(url="/catalog", status_code=status.HTTP_303_SEE_OTHER)
