from functools import lru_cache
from google.cloud import bigquery
from google.api_core.exceptions import GoogleAPIError
from app.core.config import get_settings

@lru_cache
def get_bigquery_client() -> bigquery.Client:
    """Cria cliente usando ADC; localmente, gcloud auth application-default login."""
    settings = get_settings()
    return bigquery.Client(project=settings.google_cloud_project, location=settings.bq_location)

def run_connectivity_check() -> dict:
    settings = get_settings()
    client = get_bigquery_client()
    query = "SELECT CURRENT_DATE(@timezone) AS business_date, @@project_id AS project_id"
    job_config = bigquery.QueryJobConfig(
        query_parameters=[bigquery.ScalarQueryParameter("timezone", "STRING", settings.panel_timezone)]
    )
    row = next(iter(client.query(query, job_config=job_config, location=settings.bq_location).result(timeout=30)))
    tables = {}
    for key, table_id in (("daily", settings.daily_table_id), ("intraday", settings.intraday_table_id)):
        table = client.get_table(table_id)
        tables[key] = {
            "table_id": table.full_table_id,
            "num_rows": table.num_rows,
            "last_modified": table.modified.isoformat() if table.modified else None,
        }
    return {
        "connected": True,
        "project_id": row.project_id,
        "business_date": row.business_date.isoformat(),
        "location": settings.bq_location,
        "tables": tables,
    }
