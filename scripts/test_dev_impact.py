"""Select local Rust development tests from Git changes and Cargo's workspace graph."""
from collections import defaultdict
from dataclasses import dataclass, field
from functools import lru_cache
import json
import os
from pathlib import Path
import re
import subprocess


def git(root, *args, optional=False):
    result = subprocess.run(["git", *args], cwd=root, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    if result.returncode and not optional:
        raise ValueError("Git could not resolve the change set")
    return result.stdout if not result.returncode else None


def changed_files(root, base):
    if base:
        revision = git(root, "rev-parse", "--verify", "--end-of-options", base + "^{commit}").strip()
        revision = git(root, "merge-base", "HEAD", revision.decode()).strip()
    else:
        branch = git(root, "symbolic-ref", "--quiet", "--short", "HEAD", optional=True)
        revision = None
        if branch and branch.strip() != b"main":
            revision = git(root, "merge-base", "HEAD", "refs/heads/main", optional=True)
        revision = (revision or git(root, "rev-parse", "--verify", "HEAD")).strip()
    base = revision.decode()
    tracked = git(root, "diff", "--name-only", "--no-renames", "-z", base, "--")
    untracked = git(root, "ls-files", "-z", "--others", "--exclude-standard")
    return base, sorted({Path(os.fsdecode(p)) for p in (tracked + untracked).split(b"\0") if p})


# Narrow production rules bind a specific function body to a regression suite.
# Changing its signature, adjacent code, or another function widens the run.
WORKFLOWS = {
    "hms-api/src/services/clinical/note_records.rs": (
        r"    pub async fn (?:record_note|amend_note|note_detail|note_receipt)\(",
        "hms-api/clinical_contracts", "clinical_notes_contract::"),
    "hms-api/src/services/clinical/note_previews.rs": (
        r"    pub async fn preview_note_template\(", "hms-api/clinical_contracts", "note_template_preview_contract::"),
    "hms-db/src/clinical/note_templates.rs": (
        r"pub async fn list\(", "hms-db/clinical_repository", "clinical_notes::"),
    "hms-domain/src/billing.rs": (
        r"impl From<BillingListGetQuery> for BillingListQuery \{\n    fn from\(",
        "hms-domain/lib", "billing::tests::billing_get_query_preserves_patient_filter"),
}

RUNNER_TESTS = {
    "test-dev": ("test_test_dev.py",),
    "scripts/test_dev_impact.py": ("test_test_dev.py",),
    "scripts/cargo_capture.py": ("test_cargo_capture.py", "test_test_dev.py"),
    "scripts/cargo-budget.py": ("test_cargo_budget.py", "test_cargo_capture.py", "test_test_dev.py"),
    "scripts/check_architecture.py": ("test_check_architecture.py",),
    "scripts/tests/test_check_architecture.py": ("test_check_architecture.py",),
}

# Recognize only rustfmt's ordinary free test functions. Anything outside
# these bodies (including helpers and module wiring) goes to a broader run.
TEST = re.compile(
    r"^(?P<indent> *)#\[(?:tokio::)?test(?:\([^\n]*\))?\]\n"
    r"(?:(?P=indent)#\[[^\n]*\]\n)*(?P=indent)(?:async )?fn (?P<name>\w+)\(\)"
    r"(?: -> [^\n{]+)?\s*\{\n.*?^(?P=indent)\}$\n?\n?", re.M | re.S)
UNIT_MODULE = re.compile(r"^#\[cfg\(test\)\]\nmod (\w+) \{\n(.*?)^\}", re.M | re.S)
MODULE = re.compile(r'^(?:#\[path\s*=\s*"([^"\n]+)"\]\s*\n)?'
                    r'(?:pub(?:\([^)]*\))? )?mod (\w+);', re.M)
INCLUDE = re.compile(r'^\s*include!\(\s*"([^"\n]+)"\s*\)\s*;', re.M)


def test_bodies(source):
    bodies = {}
    spans = []
    units = [(m.start(2), m.end(2), m[1]) for m in UNIT_MODULE.finditer(source)]
    for match in TEST.finditer(source):
        name = match["name"]
        if match["indent"]:
            owner = next((module for a, b, module in units if a <= match.start() < b), None)
            if match["indent"] != "    " or owner is None:
                continue
            name = owner + "::" + name
        if name in bodies:
            return {}, source
        bodies[name] = match[0]
        spans.append(match.span())
    # Preserve non-test source byte for byte, including embedded SQL literals.
    pieces = []
    start = 0
    for a, b in spans:
        pieces.append(source[start:a])
        start = b
    return bodies, "".join(pieces) + source[start:]


def changed_cases(before, after):
    old, rest = test_bodies(before)
    new, current = test_bodies(after)
    if rest == current and old.keys() <= new.keys():
        return {name for name in new if old.get(name) != new[name]}
    return set()


def only_workflow_body(before, after, header):
    # Match the signature through the opening brace, then the function's
    # closing brace at the declaration's indentation. Compare both snapshots.
    indent = "    " if header.startswith(("    ", "impl ")) else ""
    pattern = re.compile(r"^(" + header + r"[^{};]*?\{\n).*?^" + indent + r"\}$", re.M | re.S)
    old = pattern.sub(r"\1}", before)
    return old != before and old == pattern.sub(r"\1}", after)


@dataclass
class Plan:
    tools: set = field(default_factory=set)
    workspace: bool = False
    packages: set = field(default_factory=set)
    db_packages: set = field(default_factory=set)
    focused: dict = field(default_factory=dict)
    reasons: dict = field(default_factory=lambda: defaultdict(set))

    def focus(self, target, selectors, path):
        filters = self.focused.setdefault(target, set())
        filters.update(selectors or {""})
        self.reasons[target].add(path)

    def jobs(self):
        if self.workspace:
            return
        for target, selectors in sorted(self.focused.items()):
            if target.split("/")[0] in self.packages:
                continue
            if "" in selectors:
                yield target, ()
                continue
            modules = []
            for prefix in sorted(s for s in selectors if s.endswith("::")):
                if not any(prefix.startswith(p) for p in modules):
                    modules.append(prefix)
            exact = sorted(s for s in selectors if not s.endswith("::") and not any(s.startswith(p) for p in modules))
            for group in (modules, exact):
                if group:
                    yield target, tuple(group)


def workspace_metadata(root):
    proc = subprocess.run(["cargo", "metadata", "--offline", "--locked", "--no-deps", "--format-version=1"],
                          cwd=root / "backend-rs", stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    if proc.returncode:
        raise ValueError("Cargo could not read the Rust workspace metadata")
    data = json.loads(proc.stdout)
    members = set(data["workspace_members"])
    return [p for p in data["packages"] if p["id"] in members]


def load_source(path, root):
    if not path.resolve().is_relative_to(root) or not path.is_file():
        return ""
    return path.read_text(encoding="utf-8")


def file_owners(package, root, read):
    owners = defaultdict(set)

    def visit(file, directory, prefix, target, ancestors):
        file = file.resolve()
        if file in ancestors or not file.is_relative_to(root) or not file.is_file():
            return
        owners[file].add((target, prefix))
        source = read(file)
        ancestors = ancestors | {file}
        for include in INCLUDE.findall(source):
            visit(file.parent / include, directory, prefix, target, ancestors)
        for path, name in MODULE.findall(source):
            if path:
                child = file.parent / path
                child_dir = child.parent if child.name == "mod.rs" else child.with_suffix("")
            else:
                child_dir = directory / name
                child = child_dir.with_suffix(".rs")
                if not child.is_file():
                    child = child_dir / "mod.rs"
            visit(child, child_dir, prefix + name + "::", target, ancestors)

    for target in package["targets"]:
        if target["kind"] not in (["lib"], ["bin"], ["test"]) or not target.get("test", True):
            continue
        file = Path(target["src_path"])
        binary = {"lib": "lib", "bin": "bin:" + target["name"]}.get(target["kind"][0], target["name"])
        visit(file, file.parent, "", package["name"] + "/" + binary, set())
    return owners


def affected_packages(packages, changed):
    selected = set(changed)
    while True:
        dependents = {p["name"] for p in packages if any(
            d.get("path") and d["name"] in selected for d in p["dependencies"])}
        if dependents <= selected:
            return selected
        selected.update(dependents)


def selector_exists(owners, read, target, selector):
    for path, entries in owners.items():
        for binary, prefix in entries:
            if binary != target or not (selector.startswith(prefix) or prefix.startswith(selector)):
                continue
            for case in test_bodies(read(path))[0]:
                name = prefix + case
                if name == selector or (selector.endswith("::") and name.startswith(selector)):
                    return True
    return False


def select(root, base=None):
    base, files = changed_files(root, base)
    plan = Plan()
    rust = []
    for path in files:
        name = path.as_posix()
        if name in RUNNER_TESTS:
            plan.tools.update(RUNNER_TESTS[name])
            plan.reasons["tooling"].add(path)
        elif path.parent == Path("scripts/tests") and path.name in {
                test for tests in RUNNER_TESTS.values() for test in tests}:
            if (root / path).is_file():
                plan.tools.add(path.name)
                plan.reasons["tooling"].add(path)
            else:
                raise ValueError("a test-runner regression suite was removed")
        elif path.suffix == ".md":
            continue
        elif path.is_relative_to("backend-rs/crates") and path.name != "Cargo.toml":
            rust.append(path)
        elif (path.is_relative_to("backend-rs") or path.is_relative_to(".cargo")
              or path.is_relative_to("docker/postgres")
              or name in {"compose.yml", "rust-toolchain", "rust-toolchain.toml", "scripts/test-rust.py",
                          "ops/compose-v2/runtime-schema-epoch"}):
            plan.workspace = True
            plan.reasons["workspace"].add(path)
    if plan.workspace or not rust:
        return plan
    packages = workspace_metadata(root)
    plan.db_packages = affected_packages(packages, {"hms-db", "hms-api"})
    roots = {Path(p["manifest_path"]).parent.relative_to(root): p for p in packages}
    read = lru_cache(None)(lambda p: load_source(p, root))
    graphs = {}
    broad = set()
    for path in rust:
        crate = next((d for d in roots if path.is_relative_to(d)), None)
        if crate is None:
            plan.workspace = True
            plan.reasons["workspace"].add(path)
            continue
        package = roots[crate]
        name = package["name"]
        file = root / path
        if file.is_file() and path.suffix == ".rs":
            after = read(file)
            old = git(root, "show", base + ":" + path.as_posix(), optional=True)
            before = old.decode("utf-8") if old is not None else ""
            rule = WORKFLOWS.get(path.relative_to("backend-rs/crates").as_posix())
            workflow = rule and only_workflow_body(before, after, rule[0])
            cases = changed_cases(before, after)
            unit_only = bool(UNIT_MODULE.search(before)) and (
                UNIT_MODULE.sub(r"mod \1 {}", before) == UNIT_MODULE.sub(r"mod \1 {}", after))
            if workflow or cases or unit_only or path.is_relative_to(crate / "tests"):
                if name not in graphs:
                    graphs[name] = file_owners(package, root, read)
                if workflow and selector_exists(graphs[name], read, rule[1], rule[2]):
                    plan.focus(rule[1], {rule[2]}, path)
                    continue
                owners = graphs[name].get(file)
                if owners and (cases or unit_only or path.is_relative_to(crate / "tests")):
                    for target, prefix in owners:
                        plan.focus(target, {prefix + case for case in cases}, path)
                    continue
        if path.is_relative_to(crate / "tests"):
            plan.packages.add(name)
        else:
            broad.add(name)
        plan.reasons["packages"].add(path)
    if broad:
        plan.packages.update(affected_packages(packages, broad))
        if plan.packages == {p["name"] for p in packages}:
            plan.workspace = True
            plan.reasons["workspace"].update(plan.reasons["packages"])
    return plan
