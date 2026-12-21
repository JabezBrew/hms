from pathlib import Path
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))

import check_architecture as arch


class CheckArchitectureTests(unittest.TestCase):
    def test_real_repository_passes(self):
        violations = arch.run_all_checks(ROOT)
        self.assertEqual(violations, [], "\n".join(v.format() for v in violations))

    def test_catches_rust_crate_dag_violation(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)
            cargo = repo / "backend-rs/crates/hms-domain/Cargo.toml"
            cargo.parent.mkdir(parents=True)
            cargo.write_text('[package]\nname = "hms-domain"\n[dependencies]\nsqlx = "0.8"\n', encoding="utf-8")
            violations = arch.check_crate_dag(repo)
            self.assertEqual(len(violations), 1)
            self.assertEqual(violations[0].rule, "rust-crate-dag")

    def test_catches_sql_in_handler_and_route(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)
            route = repo / "backend-rs/crates/hms-api/src/routes/bad.rs"
            route.parent.mkdir(parents=True)
            route.write_text('pub fn r() { let _ = hms_db::patients::list(); }\n', encoding="utf-8")
            handler = repo / "backend-rs/crates/hms-api/src/handlers/bad.rs"
            handler.parent.mkdir(parents=True)
            handler.write_text('pub async fn h() { let _ = sqlx::query("SELECT id FROM patients"); }\n', encoding="utf-8")
            violations = arch.check_backend_layers(repo)
            rules = {v.rule for v in violations}
            self.assertIn("rust-routes-thin", rules)
            self.assertIn("rust-handlers-no-sql", rules)

    def test_catches_sql_date_function_in_hms_db(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)
            f = repo / "backend-rs/crates/hms-db/src/visits.rs"
            f.parent.mkdir(parents=True)
            f.write_text('const Q: &str = "SELECT id FROM visits WHERE DATE(created_at) = $1";\n', encoding="utf-8")
            violations = arch.check_sql_hygiene(repo)
            self.assertEqual([v.rule for v in violations], ["sql-no-date-fn"])

    def test_catches_phi_in_rust_tracing(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)
            f = repo / "backend-rs/crates/hms-api/src/services/bad.rs"
            f.parent.mkdir(parents=True)
            f.write_text('pub fn f(mrn: &str) { tracing::info!(mrn = %mrn, "loaded"); }\n', encoding="utf-8")
            violations = arch.check_rust_phi_logging(repo)
            self.assertEqual([v.rule for v in violations], ["rust-phi-safe-logging"])

    def test_catches_frontend_chronicle_placement_and_pages_bloat(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)
            page = repo / "frontend/src/pages/FluidBalancePage.jsx"
            page.parent.mkdir(parents=True)
            page.write_text("export default function FluidBalancePage() { return null }\n", encoding="utf-8")
            routes = repo / "frontend/src/features/nursing/routes.js"
            routes.parent.mkdir(parents=True)
            routes.write_text("export const r = [{ path: '/nursing/fluid-balance/:patientId' }]\n", encoding="utf-8")
            violations = arch.check_frontend_contracts(repo)
            rules = {v.rule for v in violations}
            self.assertIn("frontend-pages-thin", rules)
            self.assertIn("frontend-chronicle-placement", rules)

    def test_rejects_local_slide_over_geometry_but_allows_shared_panels_and_floating_controls(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)
            panel = repo / "frontend/src/features/example/Work.jsx"
            panel.parent.mkdir(parents=True)
            panel.write_text("""<div className="fixed inset-y-0 right-0 flex" />
<aside className={cn('right-0 fixed top-0 bottom-0')} />
<SlideOver title="Work" open />
<button className="fixed bottom-0 right-0" />""", encoding="utf-8")
            violations = arch.check_frontend_contracts(repo)
            self.assertEqual([(v.rule, v.line) for v in violations], [
                ("frontend-shared-slide-over", 1), ("frontend-shared-slide-over", 2),
            ])

    def test_catches_broken_agents_md_reference(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)
            (repo / "AGENTS.md").write_text("Read `docs/does-not-exist.md` first.\n", encoding="utf-8")
            violations = arch.check_agents_md_links(repo)
            self.assertEqual([v.rule for v in violations], ["agents-md-valid-paths"])


if __name__ == "__main__":
    unittest.main()
