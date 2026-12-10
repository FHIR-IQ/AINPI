"""Tests for the npd-endpoint-feedback agent skill's helper script.

Offline: validation runs against the four complete examples in the proposal
(ftrotter-gov/NPD_EndpointFeedbackAPI, CC0, fixture copied verbatim), and the
HTTP path runs against a local mock of the published contract. Nothing here
calls CMS.
"""
from __future__ import annotations

import copy
import datetime as dt
import importlib.util
import json
import threading
import uuid
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "databricks/skills/npd-endpoint-feedback/scripts/npd_feedback.py"
EXAMPLES = json.loads((Path(__file__).parent / "fixtures/npd_feedback_examples.json").read_text())

spec = importlib.util.spec_from_file_location("npd_feedback", SCRIPT)
nf = importlib.util.module_from_spec(spec)
spec.loader.exec_module(nf)

EXAMPLE_NOW = dt.datetime(2026, 10, 29, 17, 0, tzinfo=dt.timezone.utc)
KEY = "test-key-not-real"


def fresh(now=None):
    now = now or nf.utcnow()
    r = copy.deepcopy(EXAMPLES[0])
    r["reportId"] = str(uuid.uuid4())
    r["interaction"]["startedAt"] = nf.iso(now - dt.timedelta(seconds=2))
    r["interaction"]["endedAt"] = nf.iso(now)
    return r


@pytest.mark.parametrize("i", range(len(EXAMPLES)))
def test_proposal_examples_are_valid(i):
    errors, warnings = nf.validate(EXAMPLES[i], now=EXAMPLE_NOW)
    assert errors == []
    assert warnings == []


def test_examples_age_out_after_thirty_days():
    errors, _ = nf.validate(EXAMPLES[0], now=EXAMPLE_NOW + dt.timedelta(days=31))
    assert any("30 days" in e for e in errors)
    errors, _ = nf.validate(EXAMPLES[0], now=EXAMPLE_NOW + dt.timedelta(days=31), check_time=False)
    assert errors == []


@pytest.mark.parametrize("mutate,needle", [
    (lambda r: r.pop("schemaVersion"), "schemaVersion"),
    (lambda r: r.__setitem__("reportId", "984fc279-674a-1f06-8a59-98135df762ca"), "UUID version 4"),
    (lambda r: r.__setitem__("reporterRole", "client"), "reporterRole"),
    (lambda r: r.__setitem__("outcome", "ok"), "outcome"),
    (lambda r: r.__setitem__("rating", 6), "rating"),
    (lambda r: r.__setitem__("rating", True), "rating"),
    (lambda r: r.__setitem__("counterpartyFpi", "urn:uuid:13e068e1-cd54-5baa-b7e3-79761afe7afc"), "bare"),
    (lambda r: r.__setitem__("endpointReference", "Organization/x"), "Endpoint/"),
    (lambda r: r.__setitem__("counterpartyReference", ["Organization/a"]), "one reference"),
    (lambda r: r.pop("issues"), "issues is required"),
    (lambda r: r["interaction"].__setitem__("httpStatus", 0), "never 0"),
    (lambda r: r["interaction"].__setitem__("endedAt", "2026-10-29 14:00:02"), "RFC 3339"),
    (lambda r: r["issues"][0].__setitem__("code", "timeout"), "does not belong"),
    (lambda r: r["issues"][0].__setitem__("stage", "network"), "vocabulary"),
    (lambda r: r["issues"][0].__setitem__("severity", "fatal"), "severity"),
    (lambda r: r["issues"].__setitem__(0, {"stage": "connection", "code": "other",
                                           "severity": "error"}), "required when code is 'other'"),
    (lambda r: r["issues"][0].__setitem__("description", "x" * 1001), "over 1000"),
    (lambda r: r.__setitem__("issues", [r["issues"][0]] * 51), "at most 50"),
])
def test_rejections(mutate, needle):
    r = fresh()
    mutate(r)
    errors, _ = nf.validate(r)
    assert any(needle in e for e in errors), errors


def test_time_rules():
    now = nf.utcnow()
    r = fresh(now)
    r["interaction"]["startedAt"] = nf.iso(now + dt.timedelta(minutes=10))
    r["interaction"]["endedAt"] = nf.iso(now + dt.timedelta(minutes=10))
    assert any("future" in e for e in nf.validate(r)[0])
    r = fresh(now)
    r["interaction"]["startedAt"], r["interaction"]["endedAt"] = (
        r["interaction"]["endedAt"], r["interaction"]["startedAt"])
    assert any("precede" in e for e in nf.validate(r)[0])
    r = fresh(now)
    r["interaction"]["startedAt"] = r["interaction"]["endedAt"]
    assert nf.validate(r)[0] == []  # equal times are allowed


def test_other_allowed_with_any_stage_and_offsets_accepted():
    r = fresh()
    r["issues"] = [{"stage": "connection", "code": "other", "severity": "warning",
                    "description": "Intermittent resets on the second request."}]
    end = nf.parse_time(r["interaction"]["endedAt"])
    r["interaction"]["endedAt"] = end.astimezone(dt.timezone(dt.timedelta(hours=-5))).isoformat()
    assert nf.validate(r)[0] == []


def test_warnings_unknown_property_and_sensitive_text():
    r = fresh()
    r["extra"] = 1
    r["issues"][0]["description"] = "Sent Authorization: Bearer eyJhbGciOiJIUzI1NiJ9 to jane@example.org"
    errors, warnings = nf.validate(r)
    assert errors == []
    joined = " ".join(warnings)
    assert "unknown property 'extra'" in joined
    assert "token" in joined and "email" in joined


def test_conformance_report_is_valid():
    errors, warnings = nf.validate(nf.conformance_report(nf.utcnow()))
    assert errors == [] and warnings == []


def test_new_omits_unknowns(tmp_path):
    out = tmp_path / "r.json"
    rc = nf.main(["new", "--role", "requester", "--outcome", "failure", "--issue",
                  "directory-discovery:endpoint-missing:error:No FHIR endpoint listed.",
                  "--out", str(out)])
    assert rc == 0
    r = json.loads(out.read_text())
    assert set(r) == {"schemaVersion", "reportId", "reporterRole", "interaction", "outcome", "issues"}
    assert set(r["interaction"]) == {"startedAt", "endedAt"}


# ---------------------------------------------------------------- mock server

class Mock:
    store: dict = {}
    script: list = []  # forced statuses for the next POSTs
    seen_keys: list = []


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _send(self, status, body, ctype="application/json", extra=None):
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _problem(self, status, title):
        self._send(status, {"type": "about:blank", "title": title, "status": status},
                   "application/problem+json")

    def do_POST(self):
        key = self.headers.get("X-API-Key")
        Mock.seen_keys.append(key)
        body = self.rfile.read(int(self.headers.get("Content-Length", 0)))
        if Mock.script:
            forced = Mock.script.pop(0)
            if forced == 429:
                return self._send(429, {"status": 429}, "application/problem+json", {"Retry-After": "0"})
            if forced == 503:
                return self._problem(503, "Service Unavailable")
        if not key:
            return self._problem(401, "Unauthorized")
        if len(body) > nf.MAX_BODY_BYTES:
            return self._problem(413, "Content Too Large")
        try:
            r = json.loads(body)
        except ValueError:
            return self._problem(400, "Bad Request")
        if nf.validate(r)[0]:
            return self._problem(400, "Bad Request")
        rid = r["reportId"].lower()
        if rid in Mock.store:
            stored, receipt = Mock.store[rid]
            if stored == r:
                return self._send(200, receipt)
            return self._problem(409, "Conflict")
        receipt = {"reportId": rid, "receivedAt": nf.iso(nf.utcnow()), "status": "recorded"}
        Mock.store[rid] = (r, receipt)
        self._send(201, receipt, extra={"Location": f"/api/v1/interaction-reports/{rid}"})

    def do_GET(self):
        if not self.headers.get("X-API-Key"):
            return self._problem(401, "Unauthorized")
        rid = self.path.rsplit("/", 1)[-1].lower()
        if rid in Mock.store:
            return self._send(200, Mock.store[rid][1])
        self._problem(404, "Not Found")


@pytest.fixture
def server(monkeypatch):
    Mock.store, Mock.script, Mock.seen_keys = {}, [], []
    httpd = HTTPServer(("127.0.0.1", 0), Handler)
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    monkeypatch.setenv("NPD_FEEDBACK_BASE_URL", f"http://127.0.0.1:{httpd.server_port}")
    monkeypatch.setenv("NPD_FEEDBACK_API_KEY", KEY)
    yield httpd
    httpd.shutdown()


def test_send_201_then_identical_retry_200(server):
    r = fresh()
    body = json.dumps(r).encode()
    s1, h1, _ = nf.send_report(body, r["reportId"], KEY, sleep=lambda s: None)
    s2, _, _ = nf.send_report(body, r["reportId"], KEY, sleep=lambda s: None)
    assert (s1, s2) == (201, 200)
    assert h1["location"].endswith(r["reportId"])
    assert Mock.seen_keys[0] == KEY


def test_send_backs_off_on_429(server):
    Mock.script = [429, 429]
    r = fresh()
    waits = []
    s, _, _ = nf.send_report(json.dumps(r).encode(), r["reportId"], KEY, sleep=waits.append)
    assert s == 201 and len(waits) == 2


def test_send_checks_with_get_after_server_error(server):
    Mock.script = [503]
    r = fresh()
    s, _, _ = nf.send_report(json.dumps(r).encode(), r["reportId"], KEY, sleep=lambda s: None)
    assert s == 201  # GET said 404, so the same bytes were resent


def test_conflict_and_missing_key(server):
    r = fresh()
    nf.send_report(json.dumps(r).encode(), r["reportId"], KEY, sleep=lambda s: None)
    changed = dict(r, rating=5)
    s, h, _ = nf.curl("POST", nf.feedback_base() + nf.REPORTS_PATH,
                      body=json.dumps(changed).encode(), key=KEY)
    assert s == 409 and "problem+json" in h["content-type"]
    s, _, _ = nf.curl("POST", nf.feedback_base() + nf.REPORTS_PATH, body=json.dumps(fresh()).encode())
    assert s == 401


def test_conformance_passes_against_contract_mock(server, capsys):
    assert nf.main(["conformance", "--confirm"]) == 0
    out = capsys.readouterr().out
    assert "FAIL" not in out
    assert KEY not in out


def test_send_without_confirm_is_dry_run(server, tmp_path, capsys):
    f = tmp_path / "r.json"
    f.write_text(json.dumps(fresh()))
    assert nf.main(["send", str(f)]) == 0
    assert Mock.store == {}
    assert "Dry run" in capsys.readouterr().out


def test_transport_failure_returns_none(monkeypatch):
    monkeypatch.setenv("NPD_FEEDBACK_BASE_URL", "http://127.0.0.1:9")
    s, _, _ = nf.curl("GET", nf.feedback_base() + "/x", timeout=3)
    assert s is None
