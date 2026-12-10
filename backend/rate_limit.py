from dataclasses import dataclass
from math import ceil
from threading import Lock
from time import monotonic


@dataclass
class Bucket:
    tokens: float
    updated_at: float


class TokenBucketLimiter:
    def __init__(self, capacity: int, refill_per_second: float):
        self.capacity = capacity
        self.refill_per_second = refill_per_second
        self.buckets: dict[str, Bucket] = {}
        self.lock = Lock()

    def consume(self, key: str) -> int | None:
        """Spend one token or return the seconds until one is available."""
        with self.lock:
            now = monotonic()
            bucket = self.buckets.get(key)
            if bucket is None:
                bucket = self.buckets[key] = Bucket(self.capacity, now)

            elapsed = now - bucket.updated_at
            bucket.tokens = min(self.capacity, bucket.tokens + elapsed * self.refill_per_second)
            bucket.updated_at = now

            if bucket.tokens < 1:
                return ceil((1 - bucket.tokens) / self.refill_per_second)

            bucket.tokens -= 1
            return None


class RedisCoachingLimiter:
    _consume_script = """
local count = tonumber(redis.call('GET', KEYS[1]) or '0')
if count >= tonumber(ARGV[1]) then
    return math.max(1, redis.call('PTTL', KEYS[1]))
end
if count == 0 then
    redis.call('SET', KEYS[1], 1, 'PX', ARGV[2])
else
    redis.call('INCR', KEYS[1])
end
return 0
"""

    def __init__(self, redis_client, limit: int, window_seconds: int):
        self.redis_client = redis_client
        self.limit = limit
        self.window_ms = window_seconds * 1000

    def consume(self, user_id: str) -> int | None:
        """Reserve one request or return the seconds until the window expires."""
        key = f"adaptiq:coaching:quota:{user_id}"
        retry_ms = self.redis_client.eval(self._consume_script, 1, key, self.limit, self.window_ms)
        return ceil(retry_ms / 1000) if retry_ms else None
