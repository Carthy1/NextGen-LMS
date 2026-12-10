from datetime import date
from decimal import Decimal
from pydantic import BaseModel


class PatientCreate(BaseModel):
    full_name: str
    date_of_birth: date
    sex: str
    phone: str | None = None
    address: str | None = None


class OrderCreate(BaseModel):
    patient_id: int
    referring_clinician: str | None = None
    referring_facility: str | None = None
    test_ids: list[int]
    amount_paid: Decimal = Decimal("0.00")
