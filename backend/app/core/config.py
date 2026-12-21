from functools import lru_cache
from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict

class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")
    app_env: str = "development"
    google_cloud_project: str = "maga-bigdata"
    bq_location: str = "US"
    bq_dataset: str = "crossborder_analytics"
    bq_daily_table: str = "tb_painel_seller_diario"
    bq_intraday_table: str = "tb_painel_seller_intraday"
    panel_timezone: str = "America/Sao_Paulo"
    redis_url: str = "redis://localhost:6379/0"
    cache_ttl_seconds: int = 21600
    intraday_cache_ttl_seconds: int = 600
    api_host: str = "127.0.0.1"
    api_port: int = 8000
    cors_origins_raw: str = Field(default="http://localhost:5173", validation_alias="CORS_ORIGINS")

    @property
    def cors_origins(self) -> list[str]:
        return [origin.strip() for origin in self.cors_origins_raw.split(",") if origin.strip()]

    @property
    def daily_table_id(self) -> str:
        return f"{self.google_cloud_project}.{self.bq_dataset}.{self.bq_daily_table}"

    @property
    def intraday_table_id(self) -> str:
        return f"{self.google_cloud_project}.{self.bq_dataset}.{self.bq_intraday_table}"

@lru_cache
def get_settings() -> Settings:
    return Settings()
