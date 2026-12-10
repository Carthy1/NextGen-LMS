from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    DATABASE_URL: str = "sqlite:///./lims_local.db"
    HOST: str = "0.0.0.0"
    PORT: int = 8000
    SECRET_KEY: str = "dev-insecure-secret-key-change-in-production"
    SESSION_MAX_AGE_SECONDS: int = 28800

    LAB_NAME: str = "Diagnostic Medical Laboratory"
    LAB_SUBTITLE: str = "Clinical Pathology & Diagnostics"
    LAB_ADDRESS: str = "123 Health Avenue, Medical District"
    LAB_PHONE: str = "+1 (555) 234-5678"
    LAB_EMAIL: str = "lab@example.local"
    LAB_LICENSE: str = "LIC-2026-001"
    CURRENCY_SYMBOL: str = "$"


settings = Settings()
