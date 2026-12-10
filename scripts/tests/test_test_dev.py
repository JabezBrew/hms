"""Exercise the developer entry point through the real guard using the fake Cargo fixture."""
import json
import os
import shutil
import subprocess
import unittest

import test_cargo_budget as fixtures


class TestDevTests(unittest.TestCase):
    git = fixtures.CargoBudgetTests.git
    fake_cargo = fixtures.CargoBudgetTests.fake_cargo

    def setUp(self):
        fixtures.CargoBudgetTests.setUp(self)
        scripts = self.repo / "scripts"
        scripts.mkdir()
        for filename in ("cargo-budget.py", "cargo_capture.py", "test_dev_impact.py"):
            shutil.copy2(fixtures.SCRIPT.with_name(filename), scripts)
        self.command = self.repo / "test-dev"
        shutil.copy2(fixtures.SCRIPT.parents[1] / "test-dev", self.command)
        self.env["HMS_CARGO_TARGET"] = str(self.target)
        self.env["PYTHONDONTWRITEBYTECODE"] = "1"

    def invoke(self, *args):
        return subprocess.run([str(self.command), *args], env=self.env, cwd=self.repo,
                              capture_output=True, text=True, timeout=30)

    def output(self, lines, status=0):
        self.fake_cargo(f"print({lines!r})\nsys.exit({status})")

    def test_exact_library_case(self):
        self.output("    Finished `test` profile [unoptimized] target(s) in 1m 02s\n"
                    "test billing::tests::scope ... ok\n"
                    "test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 9 filtered out; finished in 0.01s")
        run = self.invoke("hms-domain/lib", "billing::tests::scope")
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertIn("1 passed", run.stdout)
        self.assertIn("Cargo build 1m 02s, test execution 0.01s", run.stdout)
        argv = json.loads(self.record.read_text())["argv"]
        self.assertIn("--lib", argv)
        self.assertEqual(argv[-2:], ["billing::tests::scope", "--exact"])

    def test_module_runs_one_integration_target(self):
        self.output("test notes::a ... ok\ntest notes::b - should panic ... ok\n"
                    "test result: ok. 2 passed; 0 failed; 0 ignored;")
        run = self.invoke("hms-api/clinical_contracts", "notes::")
        self.assertEqual(run.returncode, 0, run.stderr)
        argv = json.loads(self.record.read_text())["argv"]
        index = argv.index("--test")
        self.assertEqual(argv[index + 1], "clinical_contracts")
        self.assertEqual(argv[-1], "notes::")

    def test_empty_or_ambiguous_selection_fails(self):
        for text in ("test result: ok. 0 passed; 0 failed; 0 ignored;",
                     "test other_notes::x ... ok\ntest result: ok. 1 passed; 0 failed; 0 ignored;"):
            with self.subTest(text=text):
                self.output(text)
                self.assertNotEqual(self.invoke("hms-db/clinical_repository", "notes::").returncode, 0)

    def test_failure_preserves_exit_and_test_name(self):
        self.output("test notes::bad ... FAILED\nfixture assertion private sentinel", 101)
        run = self.invoke("hms-api/clinical_contracts", "notes::bad")
        self.assertEqual(run.returncode, 101, run.stderr)
        self.assertIn("notes::bad", run.stderr)
        self.assertNotIn("private sentinel", run.stdout + run.stderr)

    def test_whole_executable_reports_ignored_cases(self):
        self.output("test result: ok. 3 passed; 0 failed; 1 ignored;")
        run = self.invoke("hms-db/clinical_repository")
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertIn("3 passed, 1 ignored", run.stdout)
        self.assertEqual(json.loads(self.record.read_text())["argv"][-3:], ["--", "--format", "pretty"])

    def test_invalid_input_never_launches_cargo(self):
        for target in ("--workspace", "-p/clinical_contracts", "hms-domain/--lib", "hms-api"):
            self.assertNotEqual(self.invoke(target).returncode, 0)
        self.env["HMS_TEST_DATABASE_URL"] = "fixture"
        self.assertNotEqual(self.invoke("hms-db/clinical_repository").returncode, 0)
        self.env.pop("HMS_TEST_DATABASE_URL")
        self.env.pop("HMS_CARGO_TARGET")
        self.assertNotEqual(self.invoke("hms-domain/lib").returncode, 0)
        self.assertFalse(self.record.exists())


class AutomaticSelectionTests(unittest.TestCase):
    git = TestDevTests.git
    fake_cargo = TestDevTests.fake_cargo
    invoke = TestDevTests.invoke

    def setUp(self):
        TestDevTests.setUp(self)
        self.file("backend-rs/Cargo.toml", '[workspace]\nmembers = ["crates/*"]\nresolver = "2"\n')
        for name, dep in (("core", ""), ("client", 'core = {path = "../core"}\n'), ("other", "")):
            self.file(f"backend-rs/crates/{name}/Cargo.toml",
                      f'[package]\nname="{name}"\nversion="0.1.0"\nedition="2021"\n[dependencies]\n{dep}')
            self.file(f"backend-rs/crates/{name}/src/lib.rs", "pub fn number() -> u32 { 1 }\n")
        self.tests = "backend-rs/crates/client/tests/"
        self.file(self.tests + "contracts/support.rs", "pub fn helper() {}\n")
        self.case = "#[test]\nfn one() {\n    assert!(true);\n}\n"
        self.file(self.tests + "cases/mod.rs", self.case)
        self.file(self.tests + "contracts/main.rs", '#[path = "../cases/mod.rs"]\nmod renamed;\nmod support;\n')
        self.commit()

    def file(self, name, contents):
        path = self.repo / name
        path.parent.mkdir(exist_ok=True, parents=True)
        path.write_text(contents)
        return path

    def commit(self):
        self.git("add", "-A")
        self.git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
                 "commit", "-qm", "snapshot")

    def metadata_then_fake_tests(self, lines=""):
        # Metadata is non-building. Let Cargo itself discover native test roots,
        # target names and dependencies in the disposable workspace.
        real = shutil.which("cargo", path=os.environ["PATH"])
        self.assertIsNotNone(real)
        self.fake_cargo(f"print({lines!r})\n")
        cargo = self.bin / "cargo"
        preamble, body = cargo.read_text().split("\n", 1)
        cargo.write_text(preamble + "\nimport sys, os\nif sys.argv[1:2] == ['metadata']:\n"
                         + f"    os.execv({real!r}, [{real!r}, *sys.argv[1:]])\n" + body)

    def test_staged_and_unstaged_cases_run_together_through_the_guard(self):
        two = self.case.replace("fn one", "fn two")
        path = self.file(self.tests + "cases/mod.rs", self.case + two)
        self.commit()
        path.write_text(self.case.replace("true", "1 == 1") + two)
        self.git("add", str(path))
        path.write_text(path.read_text().replace("assert!(true)", "assert!(2 == 2)"))
        self.metadata_then_fake_tests("test renamed::one ... ok\ntest renamed::two ... ok\n"
                                      "test result: ok. 2 passed; 0 failed; 0 ignored;")
        del self.env["HMS_CARGO_TARGET"]
        self.git("config", "--local", "hms.cargoTarget", str(self.target))
        run = self.invoke()
        self.assertEqual(run.returncode, 0, run.stderr)
        argv = json.loads(self.record.read_text())["argv"]
        self.assertEqual(argv[argv.index("--test") + 1:], ["contracts", "--", "--format", "pretty",
                                                          "renamed::one", "renamed::two", "--exact"])

    def test_untracked_target_and_shared_helper_select_every_owner(self):
        self.file(self.tests + "new.rs", '#[path = "contracts/support.rs"]\nmod support;\n' + self.case)
        self.file(self.tests + "contracts/support.rs", "pub fn helper() { println!(); }\n")
        self.metadata_then_fake_tests()
        run = self.invoke("--plan")
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertIn("cargo: -p client --test contracts --test new", run.stdout)
        self.assertFalse(self.record.exists())

    def test_unmapped_source_selects_dependents_and_excludes_unrelated_crates(self):
        self.file("backend-rs/crates/core/src/lib.rs", "pub fn number() -> u32 { 2 }\n")
        self.metadata_then_fake_tests()
        run = self.invoke("--plan")
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertIn("cargo: -p client -p core", run.stdout)
        self.assertNotIn("-p other", run.stdout)

    def test_inline_unit_test_and_test_only_helper_stay_in_the_library(self):
        name = "backend-rs/crates/core/src/lib.rs"
        source = "#[cfg(test)]\nmod tests {\n    fn helper() {}\n    #[test]\n    fn scope() {\n        helper();\n    }\n}\n"
        self.file(name, source)
        self.commit()
        self.metadata_then_fake_tests()
        self.file(name, source.replace("        helper();", "        helper(); helper();"))
        run = self.invoke("--plan")
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertIn("focused: core/lib tests::scope", run.stdout)
        self.file(name, source.replace("fn helper() {}", "fn helper() { assert!(true); }"))
        run = self.invoke("--plan")
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertIn("focused: core/lib ", run.stdout)
        self.assertNotIn("tests::scope", run.stdout)

    def test_known_production_body_selects_its_contract_and_other_changes_widen(self):
        crate = "backend-rs/crates/hms-api/"
        self.file(crate + "Cargo.toml", '[package]\nname="hms-api"\nversion="0.1.0"\nedition="2021"\n')
        self.file(crate + "src/lib.rs", "")
        self.file(crate + "tests/clinical_contracts/main.rs", "mod clinical_notes_contract;\n")
        self.file(crate + "tests/clinical_contracts/clinical_notes_contract.rs", self.case)
        module = crate + "src/services/clinical/note_records.rs"
        source = "impl Notes {\n    pub async fn record_note(\n        &self,\n    ) {\n        record();\n    }\n}\n"
        self.file(module, source)
        self.commit()
        self.metadata_then_fake_tests()
        self.file(module, source.replace("record();", "updated();"))
        run = self.invoke("--plan")
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertIn("focused: hms-api/clinical_contracts clinical_notes_contract::", run.stdout)
        self.file(module, source.replace("&self", "&mut self"))
        run = self.invoke("--plan")
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertIn("suite: -p hms-api", run.stdout)
        self.file(module, source.replace("record();", "updated();"))
        self.file(crate + "tests/clinical_contracts/clinical_notes_contract.rs", "")
        run = self.invoke("--plan")
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertIn("suite: -p hms-api", run.stdout)
        self.assertNotIn("focused:", run.stdout)

    def test_literal_include_selects_the_qualified_case(self):
        name = self.tests + "cases/nested.rs"
        self.file(self.tests + "cases/mod.rs", 'include!("nested.rs");\n')
        self.file(name, self.case)
        self.commit()
        self.file(name, self.case.replace("true", "false"))
        self.metadata_then_fake_tests()
        run = self.invoke("--plan")
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertIn("focused: client/contracts renamed::one", run.stdout)

    def test_package_run_executes_without_postgres_and_propagates_failure(self):
        self.file("backend-rs/crates/core/src/lib.rs", "pub fn number() -> u32 { 7 }\n")
        self.metadata_then_fake_tests("test result: ok. 1 passed; 0 failed; 0 ignored;\n"
                                      "test result: ok. 2 passed; 0 failed; 1 ignored;")
        run = self.invoke()
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertIn("3 passed, 1 ignored", run.stdout)
        cargo = self.bin / "cargo"
        cargo.write_text(cargo.read_text() + "\nsys.exit(101)\n")
        run = self.invoke()
        self.assertEqual(run.returncode, 101, run.stderr)

    def test_deleted_test_and_workspace_fallback_dispatch(self):
        (self.repo / (self.tests + "cases/mod.rs")).unlink()
        self.metadata_then_fake_tests()
        run = self.invoke("--plan")
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertIn("cargo: -p client", run.stdout)
        self.file("backend-rs/migrations/new.sql", "-- fixture")
        self.file("scripts/test-rust.py", "import sys\nprint('dispatch', *sys.argv[1:])\nsys.exit(17)\n")
        run = self.invoke()
        self.assertEqual(run.returncode, 17, run.stderr)
        self.assertIn(f"dispatch --target-dir {self.target} -- --workspace --no-fail-fast", run.stdout)

    def test_clean_tree_docs_and_committed_branch_changes(self):
        self.git("branch", "-M", "main")
        self.git("switch", "-qc", "fixture-branch")
        self.file("docs/example.md", "documentation")
        run = self.invoke()
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertIn("No tests selected", run.stdout)
        self.file(self.tests + "cases/mod.rs", self.case.replace("true", "false"))
        self.commit()
        self.metadata_then_fake_tests()
        for flags in (["--plan"], ["--plan", "--base", "main"]):
            run = self.invoke(*flags)
            self.assertEqual(run.returncode, 0, run.stderr)
            self.assertIn("focused: client/contracts renamed::one", run.stdout)
        self.assertNotEqual(self.invoke("--plan", "--base", "nonexistent").returncode, 0)
