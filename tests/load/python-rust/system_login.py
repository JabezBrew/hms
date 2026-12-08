"""Register an ephemeral authenticator for the synthetic Rust benchmark operator."""

import base64
from hashlib import sha256
import json
import secrets

import cbor2
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec

import rust_read


def b64(value):
    return base64.urlsafe_b64encode(value).decode().rstrip("=")


def login(ctx, fixture):
    def post(route, payload):
        status, body = ctx.http("rust", "POST", "/api/v2/auth/login" + route, body=payload)
        if status != 200:
            raise RuntimeError(f"Synthetic passkey ceremony {route} returned {status}")
        return body["data"]

    pending = post("", fixture)
    grant = pending["login_grant"]
    site = "paired-trial.invalid"
    setup = pending["status"] == "setup_required"
    if setup:
        ctx.benchmark_signer = (ec.generate_private_key(ec.SECP256R1()), secrets.token_bytes(32))
        ctx.benchmark_sign_count = 0
    key, credential_id = ctx.benchmark_signer
    ctx.benchmark_sign_count += 1
    pub = key.public_key().public_numbers()
    header = {
        "id": b64(credential_id),
        "rawId": b64(credential_id),
        "type": "public-key",
        "clientExtensionResults": {},
    }

    def client(opts, action):
        if opts.get("rp", {}).get("id", opts.get("rpId")) != site:
            raise RuntimeError("Unexpected test relying party")
        return json.dumps(
            {
                "type": "webauthn." + action,
                "challenge": opts["challenge"],
                "origin": "https://" + site,
                "crossOrigin": False,
            }
        ).encode()

    rp = sha256(site.encode()).digest()
    if setup:
        ctx.exec(
            "rust",
            [
                "hms-migrator",
                "bootstrap-factor",
                "--facility-code",
                "TRIAL",
                "--user-id",
                rust_read.ACTOR,
                "--identity-checked",
                "--token-file",
                "/tmp/benchmark-enrollment",
            ],
        )
        bootstrap = ctx.exec("rust", ["cat", "/tmp/benchmark-enrollment"])
        options = post("/setup/options", {"login_grant": grant, "bootstrap_token": bootstrap})
        cose = cbor2.dumps(
            {1: 2, 3: -7, -1: 1, -2: pub.x.to_bytes(32, "big"), -3: pub.y.to_bytes(32, "big")}
        )
        auth = (
            rp
            + bytes([0x45])
            + bytes(20)
            + len(credential_id).to_bytes(2, "big")
            + credential_id
            + cose
        )
        att = cbor2.dumps({"fmt": "none", "attStmt": {}, "authData": auth})
        reg = {
            **header,
            "response": {
                "clientDataJSON": b64(client(options, "create")),
                "attestationObject": b64(att),
                "transports": ["internal"],
            },
        }
        post(
            "/setup/verify",
            {"login_grant": grant, "challenge_id": options["challenge_id"], "credential": reg},
        )
    opts = post("/passkey/options", {"login_grant": grant})
    message = client(opts, "get")
    auth = rp + bytes([5]) + ctx.benchmark_sign_count.to_bytes(4, "big")
    response = {
        **header,
        "response": {
            "clientDataJSON": b64(message),
            "authenticatorData": b64(auth),
            "signature": b64(key.sign(auth + sha256(message).digest(), ec.ECDSA(hashes.SHA256()))),
            "userHandle": None,
        },
    }
    data = post(
        "/passkey/verify",
        {"login_grant": grant, "challenge_id": opts["challenge_id"], "credential": response},
    )
    if data["user"]["id"] != rust_read.ACTOR or data["user"]["facility_id"] != rust_read.FACILITY:
        raise RuntimeError("Benchmark login did not select the synthetic operator")
    return data["access_token"]
