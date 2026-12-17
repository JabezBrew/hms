from pathlib import Path

import pytest


OPS = Path(__file__).resolve().parents[1]


@pytest.mark.parametrize("kit", ["free-testing", "hospital-edge"])
def test_metrics_and_operations_paths_blocked_before_application_proxy(kit):
    caddy = (OPS / kit / "Caddyfile").read_text()
    private = next(line.split()[2:] for line in caddy.splitlines() if line.strip().startswith("@private path "))
    assert {"/api/v2/metrics", "/metrics", "/prometheus", "/prometheus/*",
            "/api/v2/ops", "/api/v2/ops/*", "/system/ops", "/system/ops/*"} <= set(private)
    assert caddy.index("respond @private 404") < caddy.index("reverse_proxy @api hms-api:8080")
    assert "request delete" in caddy
    assert "reverse_proxy frontend:80" in caddy


def test_tunnel_origin_uses_http1_and_http2_only():
    caddy = (OPS / "free-testing" / "Caddyfile").read_text()
    assert "protocols h1 h2" in caddy
    assert "protocols h1 h2 h3" not in caddy
