from fastapi import Request
from sqlalchemy.orm import Session

from app.models import AuditLog


def log_audit(
    db: Session,
    *,
    table_name: str,
    record_id: int,
    action: str,
    user_id: int | None = None,
    old_data: dict | None = None,
    new_data: dict | None = None,
    request: Request | None = None,
) -> AuditLog:
    ip = request.client.host if request and request.client else None
    entry = AuditLog(
        table_name=table_name,
        record_id=record_id,
        action=action,
        old_data=old_data,
        new_data=new_data,
        user_id=user_id,
        ip_address=ip,
    )
    db.add(entry)
    return entry
