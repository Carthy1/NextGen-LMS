from sqlalchemy import create_engine, text
from sqlalchemy.orm import DeclarativeBase, sessionmaker

from app.config import settings

connect_args = {"check_same_thread": False} if settings.DATABASE_URL.startswith("sqlite") else {}

engine = create_engine(
    settings.DATABASE_URL,
    connect_args=connect_args,
    pool_pre_ping=True,
)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)


class Base(DeclarativeBase):
    pass


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def init_db():
    """Create tables and install PostgreSQL integrity triggers when running on PostgreSQL."""
    import app.models  # noqa: F401

    Base.metadata.create_all(bind=engine)

    if engine.dialect.name == "postgresql":
        with engine.begin() as conn:
            # 1. Block direct edits to locked test_results unless explicitly amending
            conn.execute(text("""
                CREATE OR REPLACE FUNCTION prevent_locked_result_edit()
                RETURNS TRIGGER AS $$
                BEGIN
                    IF OLD.is_locked = TRUE AND NEW.amendment_reason IS NOT DISTINCT FROM OLD.amendment_reason THEN
                        RAISE EXCEPTION 'test_results row % is locked; use Amend workflow', OLD.id;
                    END IF;
                    RETURN NEW;
                END;
                $$ LANGUAGE plpgsql;
            """))
            conn.execute(text("""
                DROP TRIGGER IF EXISTS trg_prevent_locked_result_edit ON test_results;
                CREATE TRIGGER trg_prevent_locked_result_edit
                BEFORE UPDATE ON test_results
                FOR EACH ROW EXECUTE FUNCTION prevent_locked_result_edit();
            """))

            # 2. Make audit_logs append-only (block UPDATE and DELETE)
            conn.execute(text("""
                CREATE OR REPLACE FUNCTION prevent_audit_log_mutation()
                RETURNS TRIGGER AS $$
                BEGIN
                    RAISE EXCEPTION 'audit_logs is append-only; % is not allowed', TG_OP;
                END;
                $$ LANGUAGE plpgsql;
            """))
            conn.execute(text("""
                DROP TRIGGER IF EXISTS trg_audit_logs_immutable ON audit_logs;
                CREATE TRIGGER trg_audit_logs_immutable
                BEFORE UPDATE OR DELETE ON audit_logs
                FOR EACH ROW EXECUTE FUNCTION prevent_audit_log_mutation();
            """))
