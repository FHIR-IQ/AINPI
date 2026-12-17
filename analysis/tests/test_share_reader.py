import json
import subprocess
from pathlib import Path

import pytest

from analysis import share_reader as r

F = Path(__file__).parent / "fixtures"
TOKEN = "SECRET-TOKEN-123"


def test_parses_parquet_shape():
    assert r.parse_field_comments((F / "share_metadata_parquet.ndjson").read_text()) == {"a": "first", "b": None}


def test_parses_delta_shape():
    assert r.parse_field_comments((F / "share_metadata_delta.ndjson").read_text()) == {"a": "first", "b": None}


def test_extra_live_column_is_a_problem():
    probs = r.compare_comments({"a": "x", "old": None}, {"a": "x"})
    assert any("old" in p for p in probs)


def test_missing_live_column_is_a_problem():
    assert any("gone" in p for p in r.compare_comments({"a": "x"}, {"a": "x", "gone": "y"}))


def test_differing_text_is_a_problem():
    assert r.compare_comments({"a": "x"}, {"a": "y"})


def test_matching_is_clean_and_sorted():
    assert r.compare_comments({"a": "x"}, {"a": "x"}) == []
    probs = r.compare_comments({"z": None, "m": None}, {})
    assert probs == sorted(probs)


def test_differing_text_truncated():
    probs = r.compare_comments({"a": "x" * 200}, {"a": "y" * 200})
    assert all(len(p) < 300 for p in probs)


@pytest.fixture
def profile(tmp_path):
    p = tmp_path / "p.share"
    p.write_text(json.dumps({"shareCredentialsVersion": 1, "endpoint": "https://h.example/api/", "bearerToken": TOKEN}))
    return str(p)


def _fake_run(calls, body, status="200"):
    def run(argv, **kw):
        calls.append((argv, kw))
        return subprocess.CompletedProcess(argv, 0, stdout=body + "\n__HTTP__" + status, stderr="")
    return run


def test_token_never_in_argv(monkeypatch, profile):
    calls = []
    body = (F / "share_metadata_delta.ndjson").read_text()
    monkeypatch.setattr(subprocess, "run", _fake_run(calls, body))
    out = r.table_field_comments(profile, "t")
    assert out == {"a": "first", "b": None}
    argv, kw = calls[0]
    assert TOKEN not in " ".join(argv)
    assert "https://h.example/api/shares/ainpi-ndh-archive/schemas/ainpi/tables/t/metadata" in argv


def test_non_200_raises_without_token(monkeypatch, profile):
    monkeypatch.setattr(subprocess, "run", _fake_run([], "denied " + TOKEN, "403"))
    with pytest.raises(RuntimeError) as e:
        r.table_field_comments(profile, "practitioner")
    msg = str(e.value)
    assert TOKEN not in msg and "practitioner" in msg and "403" in msg


def test_declares_deletion_vector_support(monkeypatch, profile):
    calls = []
    body = (F / "share_metadata_delta.ndjson").read_text()
    monkeypatch.setattr(subprocess, "run", _fake_run(calls, body))
    r.table_field_comments(profile, "t")
    argv, kw = calls[0]
    cfg = kw["input"]
    assert "delta-sharing-capabilities: responseformat=delta;readerfeatures=deletionvectors" in cfg
    assert f"Authorization: Bearer {TOKEN}" in cfg
    assert TOKEN not in " ".join(argv)
