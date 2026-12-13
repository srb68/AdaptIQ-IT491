"""Run queued coaching independently of Flask's HTTP workers."""

import logging
import os
from time import monotonic, sleep

import httpx
from dotenv import load_dotenv
from redis.exceptions import RedisError

from coaching_queue import CoachingQueue

logger = logging.getLogger(__name__)


def _feedback(client, api_key, job):
    timeout = min(25.0, job.remaining_ms / 1000)
    response = client.post(
        "https://api.anthropic.com/v1/messages",
        headers={"x-api-key": api_key, "anthropic-version": "2023-06-01"},
        json={
            "model": "claude-haiku-4-5",
            "max_tokens": 150,
            "system": job.system,
            "messages": [{"role": "user", "content": job.message}],
        },
        timeout=httpx.Timeout(timeout, connect=min(timeout, 5.0)),
    )
    response.raise_for_status()
    data = response.json()
    blocks = data.get("content") if isinstance(data, dict) else None
    text = ""
    if isinstance(blocks, list):
        text = "\n".join(
            block["text"] for block in blocks
            if isinstance(block, dict) and block.get("type") == "text" and isinstance(block.get("text"), str)
        ).strip()
    if not text:
        raise ValueError("Provider returned no coaching text")
    return text[:3000]


def process_next(queue, client, api_key):
    job = queue.claim()
    if job is None:
        return False
    started_at = monotonic()
    feedback = None
    outcome = "provider_paused"
    try:
        if job.provider_generation:
            feedback = _feedback(client, api_key, job)
            outcome = "completed"
    except httpx.TimeoutException:
        outcome = "provider_timeout"
    except (httpx.HTTPError, ValueError):
        outcome = "provider_failed"

    duration_ms = (monotonic() - started_at) * 1000
    provider_healthy = None
    if job.provider_generation:
        provider_healthy = feedback is not None and duration_ms < queue.circuit_slow_response_ms
        if outcome == "completed" and not provider_healthy:
            outcome = "provider_slow"

    try:
        if queue.finish(job, feedback, provider_healthy=provider_healthy) == "discarded":
            outcome = "discarded"
    except RedisError:
        outcome = "queue_unavailable"
        raise
    finally:
        logger.info("Coaching job outcome=%s duration_ms=%d", outcome, round(duration_ms))
    return True


def main():
    load_dotenv()
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    queue = CoachingQueue.from_env()
    api_key = os.getenv("ANTHROPIC_API_KEY", "").strip()
    if queue is None or not api_key:
        raise SystemExit("Set REDIS_URL and ANTHROPIC_API_KEY before starting the coaching worker.")

    logger.info("Coaching worker started")
    try:
        with httpx.Client() as client:
            while True:
                try:
                    if not process_next(queue, client, api_key):
                        sleep(0.25)
                except RedisError:
                    logger.warning("Coaching queue unavailable, retrying Redis")
                    sleep(2)
    except KeyboardInterrupt:
        logger.info("Coaching worker stopped")
    finally:
        queue.redis_client.close()


if __name__ == "__main__":
    main()
