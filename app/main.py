from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException, Request, status
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates
from sqlalchemy import text
from starlette.middleware.sessions import SessionMiddleware

from app.config import settings
from app.database import engine, init_db
from app.routers import analytics, audit, auth, inventory, orders, patients, reports, results, specimens, tests_catalog, users


@asynccontextmanager
async def lifespan(_: FastAPI):
    init_db()
    from app.database import SessionLocal
    from app.models import User
    db = SessionLocal()
    try:
        if db.query(User).count() == 0:
            from scripts.seed_data import seed
            seed()
    finally:
        db.close()
    yield


app = FastAPI(title="Diagnostic LIMS", lifespan=lifespan)
app.add_middleware(
    SessionMiddleware,
    secret_key=settings.SECRET_KEY,
    max_age=settings.SESSION_MAX_AGE_SECONDS,
    same_site="lax",
)
app.mount("/static", StaticFiles(directory="app/static"), name="static")

templates = Jinja2Templates(directory="app/templates")
templates.env.globals["lab"] = settings


@app.exception_handler(HTTPException)
async def http_exception_handler(request: Request, exc: HTTPException):
    if exc.status_code == status.HTTP_401_UNAUTHORIZED:
        return RedirectResponse(url="/login", status_code=status.HTTP_303_SEE_OTHER)
    if exc.status_code == status.HTTP_403_FORBIDDEN:
        return HTMLResponse(
            content=f"<h2>403 Forbidden</h2><p>{exc.detail}</p><p><a href='/'>Return to Dashboard</a></p>",
            status_code=403,
        )
    return HTMLResponse(content=f"<h2>Error {exc.status_code}</h2><p>{exc.detail}</p>", status_code=exc.status_code)


@app.get("/health")
def health():
    with engine.connect() as conn:
        conn.execute(text("SELECT 1"))
    return JSONResponse({"status": "ok"})


app.include_router(auth.router)
app.include_router(patients.router)
app.include_router(orders.router)
app.include_router(specimens.router)
app.include_router(tests_catalog.router)
app.include_router(results.router)
app.include_router(reports.router)
app.include_router(audit.router)
app.include_router(users.router)
app.include_router(inventory.router)
app.include_router(analytics.router)
