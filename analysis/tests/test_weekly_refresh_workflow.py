"""The change test of weekly-refresh.yml, run as written in a scratch repository."""
from __future__ import annotations

import pathlib
import subprocess

import pytest
import yaml

ROOT = pathlib.Path(__file__).resolve().parents[2]
PUBLISHED = "frontend/public/api/v1"


def steps() -> list[dict]:
    flow = yaml.safe_load((ROOT / ".github/workflows/weekly-refresh.yml").read_text())
    return [s for job in flow["jobs"].values() for s in job["steps"]]


def git(repo: pathlib.Path, *args: str) -> str:
    return subprocess.run(["git", *args], cwd=repo, check=True, capture_output=True, text=True).stdout


@pytest.fixture
def repo(tmp_path: pathlib.Path) -> pathlib.Path:
    git(tmp_path, "init", "-q")
    git(tmp_path, "config", "user.name", "t")
    git(tmp_path, "config", "user.email", "t@example.test")
    (tmp_path / PUBLISHED).mkdir(parents=True)
    (tmp_path / PUBLISHED / "stats.json").write_text("{}\n")
    (tmp_path / "other.txt").write_text("a\n")
    git(tmp_path, "add", "-A")
    git(tmp_path, "commit", "-qm", "base")
    return tmp_path


def detect(repo: pathlib.Path) -> str:
    out = repo / ".git" / "gh-output"
    script = next(s for s in steps() if s.get("id") == "diff")["run"]
    subprocess.run(["bash", "-eo", "pipefail", "-c", script], cwd=repo, check=True, capture_output=True, env={"PATH": "/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin", "GITHUB_OUTPUT": str(out)})
    return out.read_text().strip()


def test_nothing_new_is_no_change(repo):
    assert detect(repo) == "changed=false"


def test_a_first_time_file_on_its_own_is_a_change(repo):
    (repo / PUBLISHED / "exclusions-index.csv").write_text("npi\n")
    assert detect(repo) == "changed=true"


def test_an_edit_is_a_change_and_only_published_files_are_staged(repo):
    (repo / PUBLISHED / "stats.json").write_text('{"a": 1}\n')
    (repo / "other.txt").write_text("b\n")
    (repo / "stray.txt").write_text("c\n")
    assert detect(repo) == "changed=true"
    assert git(repo, "diff", "--cached", "--name-only").split() == [f"{PUBLISHED}/stats.json"]


def test_a_change_elsewhere_is_not_a_change(repo):
    (repo / "other.txt").write_text("b\n")
    (repo / "stray.txt").write_text("c\n")
    assert detect(repo) == "changed=false"


def test_no_step_stages_anything_wider():
    adds = [line.strip() for s in steps() for line in str(s.get("run", "")).splitlines() if line.strip().startswith("git add")]
    assert adds and set(adds) == {f"git add {PUBLISHED}/"}
