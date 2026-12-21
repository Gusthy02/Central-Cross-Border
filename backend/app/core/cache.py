import logging
from typing import Any
from redis.asyncio import Redis
from app.core.config import get_settings

logger = logging.getLogger(__name__)
settings = get_settings()
redis_client: Redis | None = None
_memory_cache: dict[str, Any] = {}

async def init_cache() -> None:
    global redis_client
    try:
        client = Redis.from_url(settings.redis_url, decode_responses=True, socket_connect_timeout=2)
        await client.ping()
        redis_client = client
        logger.info("Redis conectado")
    except Exception as exc:
        redis_client = None
        logger.warning("Redis indisponível; usando cache em memória apenas para desenvolvimento: %s", exc)

async def close_cache() -> None:
    global redis_client
    if redis_client is not None:
        await redis_client.aclose()
        redis_client = None

async def cache_status() -> str:
    if redis_client is None:
        return "memory_fallback"
    try:
        await redis_client.ping()
        return "redis_connected"
    except Exception:
        return "redis_unavailable"

async def get_json(key: str) -> str | None:
    if redis_client is not None:
        return await redis_client.get(key)
    return _memory_cache.get(key)

async def set_json(key: str, value: str, ttl: int) -> None:
    if redis_client is not None:
        await redis_client.set(key, value, ex=ttl)
    else:
        _memory_cache[key] = value
