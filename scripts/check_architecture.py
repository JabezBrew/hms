#!/usr/bin/env python3
"""Executable architecture, security, and hygiene checks for HMS.

Replaces prose-only rules formerly duplicated across AGENTS.md, CONTEXT.md,
docs/architecture/*.md, frontend/CHRONICLE_DESIGN_SYSTEM.md, and skills.
"""
from __future__ import annotations

import argparse
from dataclasses import dataclass
from pathlib import Path
import re
import sys
import tomllib


@dataclass(frozen=True)
class Violation:
    rule: str
    path: str
    line: int
    message: str

    def format(self) -> str:
        loc = f"{self.path}:{self.line}" if self.line > 0 else self.path
        return f"[{self.rule}] {loc}: {self.message}"


# Rust crate dependency DAG: inner/policy/domain crates must not depend on HTTP or DB layers,
# and hms-db must not depend on HTTP server or external HTTP client crates.
FORBIDDEN_CRATE_DEPS: dict[str, set[str]] = {
    "hms-domain": {"sqlx", "axum", "reqwest", "hms-db", "hms-api", "hms-access"},
    "hms-access": {"sqlx", "axum", "reqwest", "hms-db", "hms-api"},
    "hms-auth": {"sqlx", "axum", "reqwest", "hms-db", "hms-api"},
    "hms-events": {"sqlx", "axum", "reqwest", "hms-db", "hms-api"},
    "hms-observability": {"sqlx", "axum", "reqwest", "hms-db", "hms-api"},
    "hms-db": {"axum", "reqwest", "hms-api"},
}

# Ratcheted allowlist for pre-existing direct hms_db:: calls in handlers (must not grow).
HANDLER_HMS_DB_CALL_ALLOWLIST: dict[str, int] = {
    "backend-rs/crates/hms-api/src/handlers/auth_factor.rs": 4,
}

ALLOWED_FRONTEND_PAGES = {"UnauthorizedPage.jsx", "FeatureUnavailablePage.jsx"}

STANDALONE_CLINICAL_PREFIXES = (
    "/nursing/",
    "/vitals/",
    "/fluid-balance/",
    "/mar/",
    "/medications/",
    "/clinical-notes/",
    "/lab-results/",
    "/allergies/",
    "/problems/",
)

SQL_DATE_FN_RE = re.compile(r"(?i)\bDATE\s*\(")
SQL_STATEMENT_RE = re.compile(r'(?i)"[^"]*\b(?:SELECT\s+.+\s+FROM|INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM)\b')
TRACING_CALL_RE = re.compile(r"tracing::(?:info|warn|error|debug|trace)!\s*\(([^;]{0,500})\)", re.S)
PHI_TRACING_FIELD_RE = re.compile(
    r"(?:^|[,(\s])(?:[%?])?(mrn|patient_name|full_name|date_of_birth|dob|phone_number|request_body|raw_url|note_body|clinical_text|password|access_token|refresh_token|secret)\s*(?:=|[,)])",
    re.I,
)
PHI_FORMAT_INTERP_RE = re.compile(
    r"\{(?:mrn|patient_name|full_name|date_of_birth|dob|phone_number|request_body|raw_url|note_body|clinical_text|password|access_token|refresh_token|secret)(?::[^}]*)?\}",
    re.I,
)
ROUTE_PATH_LITERAL_RE = re.compile(r"""path\s*:\s*['"]([^'"]+)['"]""")
LEGACY_API_IMPORT_RE = re.compile(r"""from\s+['"](?:@/lib/api(?:\.js)?|(?:\.\./)+lib/api(?:\.js)?)['"]""")
DANGEROUS_JS_RE = re.compile(r"\bdangerouslySetInnerHTML\b|\beval\s*\(|\bnew\s+Function\s*\(")
FIXED_PANEL_CLASSES = re.compile(r"""['"`]([^'"`]{0,320}\bfixed\b[^'"`]{0,320})['"`]""")
HMS_DB_CALL_RE = re.compile(r"\bhms_db::[a-z0-9_:]+::[a-z0-9_]+\s*\(")
SQLX_USE_RE = re.compile(r"\bsqlx::")
BACKTICK_PATH_RE = re.compile(r"`([A-Za-z0-9_./-]+/[A-Za-z0-9_./-]+)`")


def _line_of(text: str, offset: int) -> int:
    return text.count("\n", 0, offset) + 1


def _strip_rust_comments(text: str) -> str:
    # Preserve line counts while clearing line comments for SQL/tracing scans.
    return re.sub(r"//[^\n]*", "", text)


def check_crate_dag(root: Path) -> list[Violation]:
    violations: list[Violation] = []
    for crate, forbidden in FORBIDDEN_CRATE_DEPS.items():
        manifest = root / "backend-rs" / "crates" / crate / "Cargo.toml"
        if not manifest.is_file():
            continue
        data = tomllib.loads(manifest.read_text(encoding="utf-8"))
        deps = set((data.get("dependencies") or {}).keys())
        bad = sorted(deps & forbidden)
        for dep in bad:
            violations.append(
                Violation(
                    rule="rust-crate-dag",
                    path=manifest.relative_to(root).as_posix(),
                    line=0,
                    message=f"Crate {crate} must not depend on {dep}",
                )
            )
    return violations


def check_backend_layers(root: Path) -> list[Violation]:
    violations: list[Violation] = []
    routes_dir = root / "backend-rs" / "crates" / "hms-api" / "src" / "routes"
    handlers_dir = root / "backend-rs" / "crates" / "hms-api" / "src" / "handlers"

    if routes_dir.is_dir():
        for rs in sorted(routes_dir.rglob("*.rs")):
            rel = rs.relative_to(root).as_posix()
            text = _strip_rust_comments(rs.read_text(encoding="utf-8", errors="ignore"))
            for m in SQLX_USE_RE.finditer(text):
                violations.append(Violation("rust-routes-thin", rel, _line_of(text, m.start()), "Routes must be URL mounts only (no sqlx:: usage)"))
            for m in re.finditer(r"\bhms_db::", text):
                violations.append(Violation("rust-routes-thin", rel, _line_of(text, m.start()), "Routes must be URL mounts only (no hms_db:: usage)"))
            for m in SQL_STATEMENT_RE.finditer(text):
                violations.append(Violation("rust-routes-thin", rel, _line_of(text, m.start()), "Routes must not contain inline SQL"))

    if handlers_dir.is_dir():
        for rs in sorted(handlers_dir.rglob("*.rs")):
            rel = rs.relative_to(root).as_posix()
            text = _strip_rust_comments(rs.read_text(encoding="utf-8", errors="ignore"))
            for m in SQLX_USE_RE.finditer(text):
                violations.append(Violation("rust-handlers-no-sql", rel, _line_of(text, m.start()), "SQL lives in hms-db, not HTTP handlers (no sqlx:: usage)"))
            for m in SQL_STATEMENT_RE.finditer(text):
                violations.append(Violation("rust-handlers-no-sql", rel, _line_of(text, m.start()), "SQL lives in hms-db, not HTTP handlers"))
            calls = list(HMS_DB_CALL_RE.finditer(text))
            allowed = HANDLER_HMS_DB_CALL_ALLOWLIST.get(rel, 0)
            if len(calls) > allowed:
                first = calls[allowed]
                violations.append(
                    Violation(
                        rule="rust-handlers-via-services",
                        path=rel,
                        line=_line_of(text, first.start()),
                        message=f"Found {len(calls)} direct hms_db:: function calls in handler (allowed ratchet: {allowed}); route through services/*",
                    )
                )
    return violations


def check_sql_hygiene(root: Path) -> list[Violation]:
    violations: list[Violation] = []
    db_src = root / "backend-rs" / "crates" / "hms-db" / "src"
    if not db_src.is_dir():
        return violations
    for rs in sorted(db_src.rglob("*.rs")):
        rel = rs.relative_to(root).as_posix()
        text = _strip_rust_comments(rs.read_text(encoding="utf-8", errors="ignore"))
        for m in SQL_DATE_FN_RE.finditer(text):
            violations.append(
                Violation(
                    rule="sql-no-date-fn",
                    path=rel,
                    line=_line_of(text, m.start()),
                    message="Use indexed [start, end) timestamp ranges instead of DATE(column)",
                )
            )
    return violations


def check_rust_phi_logging(root: Path) -> list[Violation]:
    violations: list[Violation] = []
    crates_dir = root / "backend-rs" / "crates"
    if not crates_dir.is_dir():
        return violations
    for rs in sorted(crates_dir.rglob("*.rs")):
        if "/tests/" in rs.as_posix() or "/target/" in rs.as_posix():
            continue
        rel = rs.relative_to(root).as_posix()
        raw = rs.read_text(encoding="utf-8", errors="ignore")
        # Ignore #[cfg(test)] tails inside source files.
        text = raw.split("#[cfg(test)]", 1)[0]
        text = _strip_rust_comments(text)
        for m in TRACING_CALL_RE.finditer(text):
            body = m.group(1)
            if PHI_TRACING_FIELD_RE.search(body) or PHI_FORMAT_INTERP_RE.search(body):
                violations.append(
                    Violation(
                        rule="rust-phi-safe-logging",
                        path=rel,
                        line=_line_of(text, m.start()),
                        message="Structured tracing log references a forbidden PHI/secret field",
                    )
                )
    return violations


def check_frontend_contracts(root: Path) -> list[Violation]:
    violations: list[Violation] = []
    fe_src = root / "frontend" / "src"
    if not fe_src.is_dir():
        return violations

    # 1. src/pages restricted to compatibility wrappers
    pages_dir = fe_src / "pages"
    if pages_dir.is_dir():
        for f in sorted(pages_dir.rglob("*")):
            if f.is_file() and f.suffix in {".js", ".jsx", ".ts", ".tsx"}:
                rel_pages = f.relative_to(pages_dir).as_posix()
                if rel_pages not in ALLOWED_FRONTEND_PAGES:
                    violations.append(
                        Violation(
                            rule="frontend-pages-thin",
                            path=f.relative_to(root).as_posix(),
                            line=0,
                            message=f"Product workflow pages belong in frontend/src/features/<domain>/pages/, not src/pages/{rel_pages}",
                        )
                    )

    # 2. Overlay z-index defaults above slide-overs
    for rel_ui in (
        "frontend/src/components/ui/select.jsx",
        "frontend/src/components/ui/popover.jsx",
        "frontend/src/components/ui/dropdown-menu.jsx",
    ):
        ui_path = root / rel_ui
        if ui_path.is_file():
            txt = ui_path.read_text(encoding="utf-8", errors="ignore")
            if "UI_Z_INDEX.POPOVER_OVERLAY" not in txt and "z-[200]" not in txt:
                violations.append(
                    Violation(
                        rule="frontend-overlay-zindex",
                        path=rel_ui,
                        line=0,
                        message="Overlay content primitive must default to UI_Z_INDEX.POPOVER_OVERLAY (z-[200]) so it stacks above z-[100] slide-overs",
                    )
                )

    # 3. Legacy lib/api imports, unsafe eval/dangerouslySetInnerHTML, standalone clinical patient routes
    for f in sorted(fe_src.rglob("*")):
        if not f.is_file() or f.suffix not in {".js", ".jsx", ".ts", ".tsx"}:
            continue
        rel = f.relative_to(root).as_posix()
        is_test = "__tests__" in rel or ".test." in f.name or ".spec." in f.name
        if is_test:
            continue
        txt = f.read_text(encoding="utf-8", errors="ignore")
        if "fixed" in txt and rel != "frontend/src/components/ui/SlideOverSurface.jsx":
            for match in FIXED_PANEL_CLASSES.finditer(txt):
                classes = set(match.group(1).split())
                if {"fixed", "right-0"} <= classes and (
                    classes & {"inset-y-0", "h-dvh", "h-screen"} or {"top-0", "bottom-0"} <= classes
                ):
                    violations.append(Violation(
                        "frontend-shared-slide-over", rel, _line_of(txt, match.start()),
                        "Use the shared SlideOver from @/components/ui/SlideOver for right-hand work panels.",
                    ))
        for m in LEGACY_API_IMPORT_RE.finditer(txt):
            violations.append(Violation("frontend-no-legacy-api", rel, _line_of(txt, m.start()), "Import feature/shared API modules instead of legacy lib/api.js"))
        for m in DANGEROUS_JS_RE.finditer(txt):
            violations.append(Violation("frontend-no-unsafe-dom-eval", rel, _line_of(txt, m.start()), f"Forbidden unsafe construct: {m.group(0).strip()}"))
        if f.name == "routes.js" or "/routes/" in rel:
            for m in ROUTE_PATH_LITERAL_RE.finditer(txt):
                rp = m.group(1)
                if re.search(r":(?:patientId|patient_id|id)(?:/|$)", rp) and any(
                    rp.startswith(p) for p in STANDALONE_CLINICAL_PREFIXES
                ):
                    violations.append(
                        Violation(
                            rule="frontend-chronicle-placement",
                            path=rel,
                            line=_line_of(txt, m.start()),
                            message=f"Standalone clinical patient route {rp!r} violates Patient Chronicle placement",
                        )
                    )
    return violations


NONEXISTENT_FORBIDDEN_PATHS = {"backend-rs/target"}


def check_agents_md_links(root: Path) -> list[Violation]:
    violations: list[Violation] = []
    agents = root / "AGENTS.md"
    if not agents.is_file():
        return violations
    txt = agents.read_text(encoding="utf-8", errors="ignore")
    for m in BACKTICK_PATH_RE.finditer(txt):
        cand = m.group(1)
        if (
            cand.startswith(("/", "http", "api/", "v2/"))
            or "*" in cand
            or "<" in cand
            or cand.rstrip("/") in NONEXISTENT_FORBIDDEN_PATHS
        ):
            continue
        # Only verify paths anchored at known repo top-level roots.
        top = cand.split("/", 1)[0]
        if top not in {"backend-rs", "frontend", "ops", "scripts", "docs", "tests", "backend", ".github"}:
            continue
        target = root / cand.rstrip("/")
        if not target.exists():
            violations.append(
                Violation(
                    rule="agents-md-valid-paths",
                    path="AGENTS.md",
                    line=_line_of(txt, m.start()),
                    message=f"Broken repository path reference `{cand}` in AGENTS.md",
                )
            )
    return violations


def run_all_checks(root: Path) -> list[Violation]:
    violations: list[Violation] = []
    violations.extend(check_crate_dag(root))
    violations.extend(check_backend_layers(root))
    violations.extend(check_sql_hygiene(root))
    violations.extend(check_rust_phi_logging(root))
    violations.extend(check_frontend_contracts(root))
    violations.extend(check_agents_md_links(root))
    return violations


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Run HMS executable architecture and hygiene checks.")
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parent.parent)
    args = parser.parse_args(argv)
    violations = run_all_checks(args.root.resolve())
    if violations:
        for v in violations:
            print(v.format(), file=sys.stderr)
        print(f"\nArchitecture check FAILED ({len(violations)} violation(s)).", file=sys.stderr)
        return 1
    print("Architecture check PASSED (0 violations).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
