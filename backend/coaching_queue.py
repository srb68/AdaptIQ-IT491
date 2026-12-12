import json
import os
from dataclasses import dataclass
from hashlib import sha256
from uuid import UUID, uuid4

from redis import Redis
from redis.backoff import NoBackoff
from redis.retry import Retry


_IDEMPOTENCY_RETENTION_MS = 5 * 60 * 1000

_CLOCK = """
local function now_ms()
    local clock = redis.call('TIME')
    return tonumber(clock[1]) * 1000 + math.floor(tonumber(clock[2]) / 1000)
end
"""

_STATUS = """
local function job_status(job, data, now)
    local record = redis.call('HMGET', job, 'state', 'deadline')
    if not record[1] then return {'missing', 0} end
    local remaining = tonumber(record[2]) - now
    if remaining <= 0 or record[1] == 'cancelled' then return {'expired', 0} end
    if record[1] == 'completed' then
        local text = redis.call('GET', data)
        if not text then return {'expired', 0} end
        return {'completed', text}
    end
    if record[1] == 'failed' then return {'failed', 0} end
    return {'pending', remaining}
end
"""

_PRUNE = """
local function prune(waiting, running, now)
    redis.call('ZREMRANGEBYSCORE', waiting, '-inf', now)
    redis.call('ZREMRANGEBYSCORE', running, '-inf', now)
end
"""

_SUBMIT = _CLOCK + _STATUS + _PRUNE + """
local waiting, running, job, data, quota = unpack(KEYS)
local fingerprint, prompt, capacity, freshness, retention, quota_limit, quota_window = unpack(ARGV)
local now = now_ms()

local existing = redis.call('HGET', job, 'fingerprint')
if existing then
    if existing ~= fingerprint then return {'conflict', 0} end
    return job_status(job, data, now)
end

local count = tonumber(redis.call('GET', quota) or '0')
if count >= tonumber(quota_limit) then
    return {'rate_limited', math.max(1, redis.call('PTTL', quota))}
end

prune(waiting, running, now)
if redis.call('ZCARD', waiting) + redis.call('ZCARD', running) >= tonumber(capacity) then
    return {'full', 0}
end

local deadline = now + tonumber(freshness)
redis.call('HSET', job, 'state', 'queued', 'deadline', deadline, 'fingerprint', fingerprint)
redis.call('PEXPIRE', job, tonumber(freshness) + tonumber(retention))
redis.call('SET', data, prompt, 'PX', freshness)
redis.call('ZADD', waiting, deadline, job)
if count == 0 then
    redis.call('SET', quota, 1, 'PX', quota_window)
else
    redis.call('INCR', quota)
end
return {'pending', tonumber(freshness)}
"""

_CLAIM = _CLOCK + _PRUNE + """
local waiting, running = unpack(KEYS)
local now = now_ms()
prune(waiting, running, now)
local next_job = redis.call('ZRANGE', waiting, 0, 0, 'WITHSCORES')
if #next_job == 0 then return nil end

local job, deadline = unpack(next_job)
local data = job .. ':data'
local prompt = redis.call('GET', data)
redis.call('ZREM', waiting, job)
redis.call('DEL', data)
if not prompt or redis.call('HGET', job, 'state') ~= 'queued' then return nil end

-- A claim is never requeued. If a worker exits, the original deadline releases its slot.
redis.call('HSET', job, 'state', 'running', 'claim', ARGV[1])
redis.call('ZADD', running, deadline, job)
return {job, prompt, tonumber(deadline) - now}
"""

_FINISH = _CLOCK + """
local job, data, running = unpack(KEYS)
local record = redis.call('HMGET', job, 'state', 'deadline', 'claim')
if record[3] ~= ARGV[1] then return 'discarded' end
redis.call('ZREM', running, job)
if record[1] ~= 'running' then return 'discarded' end
local remaining = tonumber(record[2]) - now_ms()
if remaining <= 0 then return 'discarded' end

if ARGV[2] == '' then
    redis.call('HSET', job, 'state', 'failed')
else
    redis.call('SET', data, ARGV[2], 'PX', remaining)
    redis.call('HSET', job, 'state', 'completed')
end
return 'stored'
"""

_READ = _CLOCK + _STATUS + """
local job, data, waiting = unpack(KEYS)
local status = job_status(job, data, now_ms())
if ARGV[1] == 'cancel' and status[1] ~= 'missing' and status[1] ~= 'expired' then
    redis.call('ZREM', waiting, job)
    redis.call('DEL', data)
    redis.call('HSET', job, 'state', 'cancelled')
    return {'expired', 0}
end
return status
"""


@dataclass(frozen=True)
class CoachingIdentity:
    student_id: str
    clerk_session_id: str
    interview_session_id: UUID
    request_id: UUID


@dataclass(frozen=True)
class ClaimedCoachingJob:
    key: str
    claim_id: str
    system: str
    message: str
    remaining_ms: int


def _positive_setting(name, default):
    value = int(os.getenv(name, str(default)))
    if value < 1:
        raise ValueError(f"{name} must be a positive integer")
    return value


class CoachingQueue:
    def __init__(self, redis_client, *, capacity, freshness_seconds, quota_limit,
                 quota_window_seconds, prefix="adaptiq:coaching"):
        self.redis_client = redis_client
        self.capacity = capacity
        self.freshness_ms = freshness_seconds * 1000
        self.quota_limit = quota_limit
        self.quota_window_ms = quota_window_seconds * 1000
        self.prefix = prefix
        self.waiting = f"{prefix}:waiting"
        self.running = f"{prefix}:running"

    @classmethod
    def from_env(cls):
        redis_url = os.getenv("REDIS_URL", "").strip()
        if not redis_url:
            return None
        redis_client = Redis.from_url(
            redis_url,
            decode_responses=True,
            socket_connect_timeout=1,
            socket_timeout=1,
            retry=Retry(NoBackoff(), 0),
        )
        return cls(
            redis_client,
            capacity=_positive_setting("COACHING_QUEUE_LIMIT", 50),
            freshness_seconds=_positive_setting("COACHING_JOB_TTL_SECONDS", 45),
            quota_limit=_positive_setting("COACHING_RATE_LIMIT_COUNT", 10),
            quota_window_seconds=_positive_setting("COACHING_RATE_LIMIT_WINDOW_SECONDS", 60),
        )

    def _job_key(self, identity):
        scope = json.dumps([
            identity.student_id, identity.clerk_session_id,
            str(identity.interview_session_id), str(identity.request_id),
        ])
        return f"{self.prefix}:job:{sha256(scope.encode()).hexdigest()}"

    def submit(self, identity, system, message):
        job = self._job_key(identity)
        prompt = json.dumps([system, message], ensure_ascii=False)
        fingerprint = sha256(prompt.encode()).hexdigest()
        quota = f"{self.prefix}:quota:{identity.student_id}"
        return self.redis_client.eval(
            _SUBMIT, 5, self.waiting, self.running, job, f"{job}:data", quota,
            fingerprint, prompt, self.capacity, self.freshness_ms, _IDEMPOTENCY_RETENTION_MS,
            self.quota_limit, self.quota_window_ms,
        )

    def read(self, identity, *, cancel=False):
        job = self._job_key(identity)
        return self.redis_client.eval(
            _READ, 3, job, f"{job}:data", self.waiting, "cancel" if cancel else "read",
        )

    def claim(self):
        claim_id = uuid4().hex
        claimed = self.redis_client.eval(_CLAIM, 2, self.waiting, self.running, claim_id)
        if claimed is None:
            return None
        job, prompt, remaining_ms = claimed
        system, message = json.loads(prompt)
        return ClaimedCoachingJob(job, claim_id, system, message, remaining_ms)

    def finish(self, job, feedback):
        return self.redis_client.eval(
            _FINISH, 3, job.key, f"{job.key}:data", self.running, job.claim_id, feedback or "",
        )
