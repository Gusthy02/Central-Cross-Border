from concurrent.futures import ThreadPoolExecutor
from fastapi import APIRouter, HTTPException
from google.api_core.exceptions import GoogleAPIError
from app.core.cache import cache_status
from app.database.bigquery import run_connectivity_check

router = APIRouter(tags=["health"])
_executor = ThreadPoolExecutor(max_workers=2)

@router.get("/health")
async def health():
    cache = await cache_status()
    return {"status": "ok", "cache": cache}

@router.get("/health/bigquery")
async def bigquery_health():
    """Executa SQL leve e confere metadados das tabelas configuradas."""
    import asyncio
    loop = asyncio.get_running_loop()
    try:
        result = await loop.run_in_executor(_executor, run_connectivity_check)
        return result
    except Exception as exc:
        raise HTTPException(status_code=502, detail={"connected": False, "error": str(exc)}) from exc
