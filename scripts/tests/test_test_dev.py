"""Exercise the developer entry point through the real guard using the fake Cargo fixture."""
import json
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
        for filename in ("cargo-budget.py", "cargo_capture.py"):
            shutil.copy2(fixtures.SCRIPT.with_name(filename), scripts)
        self.command = self.repo / "test-dev"
        shutil.copy2(fixtures.SCRIPT.parents[1] / "test-dev", self.command)
        self.env["HMS_CARGO_TARGET"] = str(self.target)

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
