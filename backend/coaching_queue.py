import json
import os
from dataclasses import dataclass
from hashlib import sha256
from uuid import UUID, uuid4

from redis import Redis
from redis.backoff import NoBackoff
from redis.retry import Retry

_IDEMPOTENCY_RETENTION_MS = 5 * 60 * 1000
_PROBE_LEASE_MS = 60 * 1000
_DEFAULT_CIRCUIT_FAILURE_THRESHOLD = 3
_DEFAULT_CIRCUIT_PAUSE_SECONDS = 30
_DEFAULT_CIRCUIT_SLOW_RESPONSE_MS = 5000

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

_CIRCUIT_STATUS = """
local function circuit_status(circuit)
    local state = redis.call('HMGET', circuit, 'generation', 'blocked_until')
    return state[1] or 'initial', tonumber(state[2] or '0')
end
"""

_SUBMIT = _CLOCK + _STATUS + _PRUNE + _CIRCUIT_STATUS + """
local waiting, running, job, data, quota, circuit = unpack(KEYS)
local fingerprint, prompt, capacity, freshness, retention, quota_limit, quota_window = unpack(ARGV)
local now = now_ms()

local existing = redis.call('HGET', job, 'fingerprint')
if existing then
    if existing ~= fingerprint then return {'conflict', 0} end
    return job_status(job, data, now)
end

local _, blocked_until = circuit_status(circuit)
if blocked_until > now then return {'failed', 0} end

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

_CLAIM = _CLOCK + _PRUNE + _CIRCUIT_STATUS + """
local waiting, running, circuit = unpack(KEYS)
local claim, probe_lease = unpack(ARGV)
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

local generation, blocked_until = circuit_status(circuit)
if blocked_until > now then
    generation = ''
elseif blocked_until > 0 then
    -- The first claim after the pause becomes the sole recovery probe until its lease expires.
    generation = claim
    redis.call('HSET', circuit, 'generation', generation, 'blocked_until', now + tonumber(probe_lease))
end

-- A claim is never requeued. If a worker exits, the original deadline releases its slot.
redis.call('HSET', job, 'state', 'running', 'claim', claim)
redis.call('ZADD', running, deadline, job)
return {job, prompt, tonumber(deadline) - now, generation}
"""

_FINISH = _CLOCK + _CIRCUIT_STATUS + """
local function record_provider_health(circuit, now, generation, claim, health, threshold, pause)
    local current, blocked_until = circuit_status(circuit)
    if current ~= generation or (blocked_until > 0 and blocked_until <= now) then return end

    if health == 'healthy' then
        redis.call('HDEL', circuit, 'failures', 'blocked_until')
    elseif blocked_until > 0 or redis.call('HINCRBY', circuit, 'failures', 1) >= threshold then
        -- Changing the generation fences out results from calls already in flight.
        redis.call('HSET', circuit, 'generation', claim .. ':paused', 'blocked_until', now + pause)
    end
end

local job, data, running, circuit = unpack(KEYS)
local claim, feedback, generation, health, threshold, pause = unpack(ARGV)
local record = redis.call('HMGET', job, 'state', 'deadline', 'claim')
if record[3] ~= claim then return 'discarded' end

local now = now_ms()
if generation ~= '' and health ~= '' then
    record_provider_health(circuit, now, generation, claim, health, tonumber(threshold), tonumber(pause))
end
redis.call('HDEL', job, 'claim')
redis.call('ZREM', running, job)
if record[1] ~= 'running' then return 'discarded' end
local remaining = tonumber(record[2]) - now
if remaining <= 0 then return 'discarded' end

if feedback == '' then
    redis.call('HSET', job, 'state', 'failed')
else
    redis.call('SET', data, feedback, 'PX', remaining)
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
    provider_generation: str


def _positive_setting(name, default):
    value = int(os.getenv(name, str(default)))
    if value < 1:
        raise ValueError(f"{name} must be a positive integer")
    return value


class CoachingQueue:
    def __init__(self, redis_client, *, capacity, freshness_seconds, quota_limit,
                 quota_window_seconds, prefix="adaptiq:coaching", upstream_service="anthropic",
                 circuit_failure_threshold=_DEFAULT_CIRCUIT_FAILURE_THRESHOLD,
                 circuit_pause_seconds=_DEFAULT_CIRCUIT_PAUSE_SECONDS,
                 circuit_slow_response_ms=_DEFAULT_CIRCUIT_SLOW_RESPONSE_MS):
        self.redis_client = redis_client
        self.capacity = capacity
        self.freshness_ms = freshness_seconds * 1000
        self.quota_limit = quota_limit
        self.quota_window_ms = quota_window_seconds * 1000
        self.prefix = prefix
        self.waiting = f"{prefix}:waiting"
        self.running = f"{prefix}:running"
        self.circuit = f"{prefix}:circuit:{upstream_service}"
        self.circuit_failure_threshold = circuit_failure_threshold
        self.circuit_pause_ms = circuit_pause_seconds * 1000
        self.circuit_slow_response_ms = circuit_slow_response_ms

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
            circuit_failure_threshold=_positive_setting(
                "COACHING_CIRCUIT_FAILURE_THRESHOLD", _DEFAULT_CIRCUIT_FAILURE_THRESHOLD,
            ),
            circuit_pause_seconds=_positive_setting("COACHING_CIRCUIT_PAUSE_SECONDS", _DEFAULT_CIRCUIT_PAUSE_SECONDS),
            circuit_slow_response_ms=_positive_setting(
                "COACHING_CIRCUIT_SLOW_RESPONSE_MS", _DEFAULT_CIRCUIT_SLOW_RESPONSE_MS,
            ),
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
            _SUBMIT, 6, self.waiting, self.running, job, f"{job}:data", quota, self.circuit,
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
        claimed = self.redis_client.eval(_CLAIM, 3, self.waiting, self.running, self.circuit, claim_id, _PROBE_LEASE_MS)
        if claimed is None:
            return None
        job, prompt, remaining_ms, generation = claimed
        system, message = json.loads(prompt)
        return ClaimedCoachingJob(job, claim_id, system, message, remaining_ms, generation)

    def finish(self, job, feedback, *, provider_healthy=None):
        health = ""
        if provider_healthy is not None:
            health = "healthy" if provider_healthy else "unhealthy"
        return self.redis_client.eval(
            _FINISH, 4, job.key, f"{job.key}:data", self.running, self.circuit,
            job.claim_id, feedback or "", job.provider_generation, health,
            self.circuit_failure_threshold, self.circuit_pause_ms,
        )
