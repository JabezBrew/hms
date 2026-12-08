"""Measure native background work and time to the first notification subscription frame."""

import json
import time
from uuid import uuid4

import websocket

from rust_read import FACILITY
from system_benchmark import percentile


def start_workers(ctx):
    ctx.command(ctx.compose + ["exec", "-d", "-T", "rust", "hms-worker"])
    ctx.command(
        ctx.compose
        + [
            "exec",
            "-d",
            "-T",
            "django",
            "celery",
            "-A",
            "hms_backend",
            "worker",
            "--pool=solo",
            "-Q",
            "default",
            "--loglevel=WARNING",
        ]
    )


def jobs(ctx, fixtures):
    # TIMESTAMPTZ differences in the same PostgreSQL clock remove polling and
    # docker-exec transit from the Rust latency measurement.
    job = uuid4()
    ctx.sql(
        "rust",
        f"INSERT INTO jobs(id,kind,payload) VALUES ('{job}','dashboard_projection_refresh',"
        f"""'{{"facility_id":"{FACILITY}","deployment_profile":"hospital","snapshot_key":"operations"}}')""",
    )
    for _ in range(160):
        row = ctx.sql(
            "rust",
            f"SELECT status,round(extract(epoch FROM updated_at-created_at)*1000,2) FROM jobs WHERE id='{job}'",
        )
        state, ms = row.split("|")
        if state in ("completed", "failed"):
            break
        time.sleep(0.25)
    # Use Celery's normal producer and verify durable evidence for every
    # synthetic task individually. Measure enqueue through observation in one process.
    probe = """
import django, time, uuid, json
django.setup()
from apps.audit.tasks import log_audit_async
from apps.audit.models import AuditLog
from apps.core.models import Facility
from apps.users.models import User
f=Facility.objects.get(code='TRIAL')
u=User.objects.get(username='TRIAL-doctor')
times=[]
for i in range(12):
    marker=str(uuid.uuid4())
    start=time.perf_counter()
    log_audit_async.apply_async(args=[str(u.pk),'LAB_ORDER_CANCEL','LABORATORY','Benchmark',marker,'Synthetic worker measurement'],kwargs={'facility_id':str(f.pk)},queue='default')
    deadline=start+10
    while not AuditLog.objects.filter(facility=f,user=u,resource_type='Benchmark',resource_id=marker).exists():
        if time.perf_counter()>=deadline: raise RuntimeError('Synthetic audit completion timed out')
        time.sleep(.005)
    times.append((time.perf_counter()-start)*1000)
print(json.dumps(times))
"""
    times = json.loads(ctx.exec("django", ["python", "-c", probe]))
    return {
        "rust": {
            "kind": "dashboard projection refresh",
            "status": state,
            "queued_to_committed_ms": float(ms),
            "configured_poll_seconds": 30,
            "samples": 1,
        },
        "django": {
            "kind": "append audit event",
            "status": "persisted",
            "samples": len(times),
            "enqueue_to_observed_p50_ms": percentile(times, 0.5),
            "enqueue_to_observed_p95_ms": percentile(times, 0.95),
            "observation_interval_ms": 5,
        },
    }


def realtime(ctx, clients):
    # Ordinarily Daphne serves Django Channels separately. For this phase alone
    # it takes the API container's loopback-proxied port and the same CPU/RAM cap.
    clients["django"].refresh()
    clients["rust"].refresh()
    ctx.command(ctx.compose + ["restart", "-t", "1", "django"])
    ctx.command(
        ctx.compose
        + [
            "exec",
            "-d",
            "-T",
            "django",
            "daphne",
            "-b",
            "0.0.0.0",
            "-p",
            "8080",
            "hms_backend.asgi:application",
        ]
    )
    for _ in range(80):
        if ctx.http("django", "GET", "/api/health/alive/")[0] == 200:
            break
        time.sleep(0.25)
    results = {}
    for arm in ("rust", "django"):
        times = []
        first_type = "delta" if arm == "rust" else "connection.established"
        path = (
            "/api/v2/realtime/ws?channel_kind=notifications"
            if arm == "rust"
            else "/ws/notifications/"
        )
        token = clients[arm].token
        kwargs = (
            {"header": {"Authorization": "Bearer " + token}}
            if arm == "rust"
            else {"subprotocols": ["hms.jwt", token]}
        )
        for _ in range(120):
            start = time.perf_counter()
            ws = websocket.create_connection(
                f"ws://127.0.0.1:{ctx.ports[arm]}" + path,
                timeout=8,
                origin="http://127.0.0.1",
                **kwargs,
            )
            try:
                body = json.loads(ws.recv())
                latency = (time.perf_counter() - start) * 1000
                if body.get("message_type", body.get("type")) != first_type:
                    raise RuntimeError("Unexpected notification stream acknowledgement")
                times.append(latency)
            finally:
                ws.close(timeout=0.15)
        results[arm] = {
            "opens": len(times),
            "first_frame_p50_ms": percentile(times, 0.5),
            "first_frame_p95_ms": percentile(times, 0.95),
            "first_frame_p99_ms": percentile(times, 0.99),
        }
    return results
