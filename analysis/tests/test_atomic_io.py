"""Tests for analysis/atomic_io.py."""
import multiprocessing as mp
import os

import pytest

from analysis import atomic_io as A


def test_atomic_write_replaces_and_leaves_no_temp(tmp_path):
    p = tmp_path / "f.json"
    p.write_text("old")
    A.atomic_write_text(p, "new")
    assert p.read_text() == "new"
    assert [x.name for x in tmp_path.iterdir()] == ["f.json"]


def test_atomic_write_failure_keeps_old_file(tmp_path, monkeypatch):
    p = tmp_path / "f.json"
    p.write_text("old")

    def boom(*a, **k):
        raise OSError("disk full")

    monkeypatch.setattr(A.os, "replace", boom)
    with pytest.raises(OSError):
        A.atomic_write_text(p, "new")
    assert p.read_text() == "old"
    assert [x.name for x in tmp_path.iterdir()] == ["f.json"]


def _append_under_lock(path, lock_dir, n):
    for _ in range(n):
        with A.locked("t", lock_dir):
            v = int(open(path).read())
            A.atomic_write_text(path, str(v + 1))


def test_lock_serializes_read_modify_write(tmp_path):
    p = tmp_path / "count"
    p.write_text("0")
    ctx = mp.get_context("fork") if hasattr(os, "fork") else mp.get_context()
    procs = [ctx.Process(target=_append_under_lock, args=(str(p), tmp_path / "locks", 50))
             for _ in range(4)]
    for pr in procs:
        pr.start()
    for pr in procs:
        pr.join()
    assert p.read_text() == "200"
