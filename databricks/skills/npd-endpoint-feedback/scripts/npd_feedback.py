#!/usr/bin/env python3
"""Build, check and send reports to the proposed NPD Endpoint Feedback API.

Independent AINPI tooling (https://ainpi.dev), not produced or endorsed by CMS.
It follows the published proposal (version 0.2) in
https://github.com/ftrotter-gov/NPD_EndpointFeedbackAPI, which describes a
proposed API, not an existing NPD API contract.

Python 3.9+ standard library and curl only. The API key is read from the
NPD_FEEDBACK_API_KEY environment variable, handed to curl on stdin, and never
printed, logged or written to disk.

Commands (run with -h for options):
  find-org        search the public NPD FHIR API for an Organization
  find-endpoints  list the Endpoints an Organization points to or manages
  vocab           print the allowed issue stages and codes
  new             write a report file from flags
  validate        check a report file against the proposal
  send            POST a report file (needs --confirm and a key)
  get             GET a stored report by reportId (needs a key)
  conformance     run a short contract test against the API (needs --confirm)
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import subprocess
import sys
import tempfile
import time
import urllib.parse
import uuid
from pathlib import Path

DEFAULT_FEEDBACK_BASE = "https://directory.cms.gov"
DEFAULT_FHIR_BASE = "https://directory.cms.gov/fhir"
REPORTS_PATH = "/api/v1/interaction-reports"
MAX_BODY_BYTES = 256 * 1024
MAX_DESCRIPTION = 1000
MAX_ISSUES = 50
SKEW = dt.timedelta(minutes=5)
MAX_AGE = dt.timedelta(days=30)

VOCAB = {
    "directory-discovery": ["organization-not-found", "endpoint-missing", "directory-data-mismatch"],
    "documentation": ["documentation-missing", "documentation-unreachable", "documentation-inaccurate"],
    "connection": ["dns-failure", "tls-failure", "connection-refused", "timeout"],
    "authentication": ["credentials-rejected", "token-endpoint-unreachable"],
    "authorization": ["insufficient-scope", "organization-not-authorized", "identity-unverifiable"],
    "fhir-processing": ["unsupported-operation", "unsupported-fhir-version", "invalid-resource",
                        "unexpected-response"],
    "service-operation": ["rate-limited", "service-unavailable"],
    "other": ["other"],
}
ROLES = ("requester", "responder")
OUTCOMES = ("success", "partial-success", "failure", "unknown")
SEVERITIES = ("error", "warning", "information")
TOP_KEYS = {"schemaVersion", "reportId", "reporterRole", "counterpartyReference", "counterpartyFpi",
            "endpointReference", "interaction", "outcome", "rating", "issues"}
INTERACTION_KEYS = {"startedAt", "endedAt", "fhirVersion", "operation", "resourceType",
                    "httpMethod", "httpStatus"}
ISSUE_KEYS = {"stage", "code", "severity", "description"}

UUID4_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$", re.I)
UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.I)
REF_RE = re.compile(r"^[A-Z][A-Za-z]+/[A-Za-z0-9\-.]{1,64}$")
RFC3339_RE = re.compile(
    r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$")
# Things that should never be in a report: a reminder, not a guarantee.
SENSITIVE_RES = [
    (re.compile(r"\b\d{3}-\d{2}-\d{4}\b"), "something shaped like an SSN"),
    (re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}"), "an email address"),
    (re.compile(r"\b(bearer|eyJ[A-Za-z0-9_-]{10,})", re.I), "something shaped like a token"),
    (re.compile(r"(api[_-]?key|password|secret)\s*[=:]", re.I), "a credential label"),
    (re.compile(r"https?://\S*\?\S+"), "a URL with a query string"),
]


def utcnow() -> dt.datetime:
    return dt.datetime.now(dt.timezone.utc)


def iso(t: dt.datetime) -> str:
    return t.astimezone(dt.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def parse_time(value: str) -> dt.datetime | None:
    if not isinstance(value, str) or not RFC3339_RE.match(value):
        return None
    try:
        return dt.datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None


# ---------------------------------------------------------------- validation

def validate(report, now: dt.datetime | None = None, check_time: bool = True):
    """Return (errors, warnings) for a report dict.

    Errors are what the proposal says the server rejects with 400 or 413.
    Warnings are things the proposal asks reporters not to do, or does not
    settle (unknown properties), and are left to the reporter.
    """
    errors: list[str] = []
    warnings: list[str] = []
    if not isinstance(report, dict):
        return ["the body must be a JSON object"], warnings
    now = now or utcnow()

    size = len(json.dumps(report).encode("utf-8"))
    if size > MAX_BODY_BYTES:
        errors.append(f"body is {size} bytes; the limit is {MAX_BODY_BYTES} (413)")

    for key in sorted(set(report) - TOP_KEYS):
        warnings.append(f"unknown property '{key}': the proposal does not say whether "
                        "servers accept it; remove it unless you are testing that")

    if report.get("schemaVersion") != "1.0":
        errors.append("schemaVersion must be the string \"1.0\"")
    rid = report.get("reportId")
    if not isinstance(rid, str) or not UUID4_RE.match(rid):
        errors.append("reportId must be a UUID version 4 in 8-4-4-4-12 form")
    if report.get("reporterRole") not in ROLES:
        errors.append(f"reporterRole must be one of {', '.join(ROLES)}")
    if report.get("outcome") not in OUTCOMES:
        errors.append(f"outcome must be one of {', '.join(OUTCOMES)}")

    if "counterpartyReference" in report:
        ref = report["counterpartyReference"]
        if not isinstance(ref, str) or not REF_RE.match(ref):
            errors.append("counterpartyReference must be one reference such as Organization/<id>")
    if "counterpartyFpi" in report:
        fpi = report["counterpartyFpi"]
        if not isinstance(fpi, str) or not UUID_RE.match(fpi):
            errors.append("counterpartyFpi must be a bare canonical UUID (no urn:uuid: prefix)")
    if "endpointReference" in report:
        ref = report["endpointReference"]
        if not isinstance(ref, str) or not REF_RE.match(ref) or not ref.startswith("Endpoint/"):
            errors.append("endpointReference must look like Endpoint/<id>")
    if "rating" in report:
        r = report["rating"]
        if not isinstance(r, int) or isinstance(r, bool) or not 1 <= r <= 5:
            errors.append("rating must be an integer from 1 to 5")

    inter = report.get("interaction")
    if not isinstance(inter, dict):
        errors.append("interaction is required and must be an object")
    else:
        for key in sorted(set(inter) - INTERACTION_KEYS):
            warnings.append(f"unknown property 'interaction.{key}'")
        start = parse_time(inter.get("startedAt"))
        end = parse_time(inter.get("endedAt"))
        if start is None:
            errors.append("interaction.startedAt must be an RFC 3339 timestamp, e.g. 2026-12-10T15:04:05Z")
        if end is None:
            errors.append("interaction.endedAt must be an RFC 3339 timestamp")
        if start and end:
            if end < start:
                errors.append("interaction.endedAt must not precede startedAt")
            if check_time:
                if start > now + SKEW or end > now + SKEW:
                    errors.append("timestamps may not be more than 5 minutes in the future")
                if end < now - MAX_AGE:
                    errors.append("endedAt is more than 30 days old; the server rejects it")
        if "httpStatus" in inter:
            s = inter["httpStatus"]
            if not isinstance(s, int) or isinstance(s, bool) or not 100 <= s <= 599:
                errors.append("interaction.httpStatus must be an HTTP status code; omit it when "
                              "there was no response (never 0)")
        for key in ("fhirVersion", "operation", "resourceType", "httpMethod"):
            if key in inter and not (isinstance(inter[key], str) and inter[key]):
                errors.append(f"interaction.{key} must be a non-empty string; omit it if unknown")

    issues = report.get("issues")
    if not isinstance(issues, list):
        errors.append("issues is required; use [] when there are none")
    else:
        if len(issues) > MAX_ISSUES:
            errors.append(f"at most {MAX_ISSUES} issues per report")
        for i, issue in enumerate(issues):
            where = f"issues[{i}]"
            if not isinstance(issue, dict):
                errors.append(f"{where} must be an object")
                continue
            for key in sorted(set(issue) - ISSUE_KEYS):
                warnings.append(f"unknown property '{where}.{key}'")
            stage, code = issue.get("stage"), issue.get("code")
            if stage not in VOCAB:
                errors.append(f"{where}.stage '{stage}' is not in the vocabulary (run: vocab)")
            elif code != "other" and code not in VOCAB[stage]:
                errors.append(f"{where}.code '{code}' does not belong to stage '{stage}'")
            if issue.get("severity") not in SEVERITIES:
                errors.append(f"{where}.severity must be one of {', '.join(SEVERITIES)}")
            desc = issue.get("description")
            if code == "other" and not (isinstance(desc, str) and desc.strip()):
                errors.append(f"{where}.description is required when code is 'other'")
            if desc is not None:
                if not isinstance(desc, str):
                    errors.append(f"{where}.description must be a string")
                elif len(desc) > MAX_DESCRIPTION:
                    errors.append(f"{where}.description is over {MAX_DESCRIPTION} characters")
                else:
                    for rx, what in SENSITIVE_RES:
                        if rx.search(desc):
                            warnings.append(f"{where}.description contains {what}; reports must "
                                            "not carry patient data, secrets or sensitive URLs")
        if report.get("outcome") == "failure" and not issues:
            warnings.append("outcome is failure but issues is empty; say what went wrong")
    return errors, warnings


# ---------------------------------------------------------------- build

def parse_issue(text: str) -> dict:
    parts = text.split(":", 3)
    if len(parts) < 3:
        raise SystemExit(f"--issue '{text}': use stage:code:severity[:description]")
    issue = {"stage": parts[0], "code": parts[1], "severity": parts[2]}
    if len(parts) == 4 and parts[3]:
        issue["description"] = parts[3]
    return issue


def build_report(args) -> dict:
    now = utcnow()
    started = args.started or iso(now)
    ended = args.ended or started
    report = {
        "schemaVersion": "1.0",
        "reportId": str(uuid.uuid4()),
        "reporterRole": args.role,
    }
    if args.counterparty:
        report["counterpartyReference"] = args.counterparty
    if args.fpi:
        report["counterpartyFpi"] = args.fpi
    if args.endpoint:
        report["endpointReference"] = args.endpoint
    inter = {"startedAt": started, "endedAt": ended}
    for key, val in (("fhirVersion", args.fhir_version), ("operation", args.operation),
                     ("resourceType", args.resource_type), ("httpMethod", args.http_method)):
        if val:
            inter[key] = val
    if args.http_status is not None:
        inter["httpStatus"] = args.http_status
    report["interaction"] = inter
    report["outcome"] = args.outcome
    if args.rating is not None:
        report["rating"] = args.rating
    report["issues"] = [parse_issue(i) for i in (args.issue or [])]
    return report


# ---------------------------------------------------------------- HTTP

def feedback_base() -> str:
    return os.environ.get("NPD_FEEDBACK_BASE_URL", DEFAULT_FEEDBACK_BASE).rstrip("/")


def fhir_base() -> str:
    return os.environ.get("NPD_FHIR_BASE_URL", DEFAULT_FHIR_BASE).rstrip("/")


def api_key(required: bool = True) -> str | None:
    key = os.environ.get("NPD_FEEDBACK_API_KEY", "").strip()
    if not key and required:
        raise SystemExit(
            "NPD_FEEDBACK_API_KEY is not set. Ask for a beta reporter key as the "
            "proposal's ClientImplementation.md describes, then set it in your own shell "
            "(do not paste it into the chat).")
    return key or None


def curl(method: str, url: str, body: bytes | None = None, key: str | None = None,
         timeout: int = 30) -> tuple[int | None, dict, bytes]:
    """Run curl. Returns (status or None on transport failure, headers, body).

    The key travels to curl in a config read from stdin, so it is never on the
    command line (visible in ps) or in a file.
    """
    with tempfile.TemporaryDirectory() as tmp:
        hdr_file = Path(tmp) / "h"
        out_file = Path(tmp) / "b"
        cmd = ["curl", "-sS", "-X", method, url, "-m", str(timeout), "-D", str(hdr_file),
               "-o", str(out_file), "-w", "%{http_code}", "-H", "Accept: application/json"]
        config = ""
        if key:
            safe = key.replace("\\", "\\\\").replace('"', '\\"')
            config = f'header = "X-API-Key: {safe}"\n'
            cmd += ["-K", "-"]
        if body is not None:
            body_file = Path(tmp) / "req"
            body_file.write_bytes(body)
            cmd += ["-H", "Content-Type: application/json", "--data-binary", f"@{body_file}"]
        proc = subprocess.run(cmd, input=config.encode(), capture_output=True)
        code = proc.stdout.decode().strip()
        headers: dict[str, str] = {}
        if hdr_file.exists():
            for line in hdr_file.read_text(errors="replace").splitlines():
                if ":" in line:
                    k, v = line.split(":", 1)
                    headers[k.strip().lower()] = v.strip()
        data = out_file.read_bytes() if out_file.exists() else b""
        if proc.returncode != 0 or not code.isdigit() or code == "000":
            return None, headers, data
        return int(code), headers, data


def fhir_get(path: str, params: dict) -> dict:
    url = f"{fhir_base()}/{path}"
    if params:
        url += "?" + urllib.parse.urlencode(params, quote_via=urllib.parse.quote)
    status, _, data = curl("GET", url, timeout=60)
    if status != 200:
        raise SystemExit(f"NPD FHIR API returned {status} for {url}")
    return json.loads(data)


def show_problem(status, headers, data) -> None:
    print(f"HTTP {status}")
    ctype = headers.get("content-type", "")
    try:
        parsed = json.loads(data) if data else None
    except ValueError:
        parsed = None
    if parsed is not None:
        print(json.dumps(parsed, indent=2))
    elif data:
        print(data[:2000].decode(errors="replace"))
    if status and status >= 400 and "problem+json" not in ctype:
        print("note: the proposal says errors are application/problem+json; this was "
              f"'{ctype or 'none'}'")


def get_report(report_id: str, key: str):
    url = f"{feedback_base()}{REPORTS_PATH}/{urllib.parse.quote(report_id)}"
    return curl("GET", url, key=key)


def send_report(body: bytes, report_id: str, key: str, attempts: int = 5,
                sleep=time.sleep) -> tuple[int | None, dict, bytes]:
    """POST the same bytes until a final answer, as the proposal asks.

    429: wait Retry-After (or back off exponentially) and resend. Transport
    failure or 5xx: GET the reportId first, because the first POST may have
    been stored; resend unless the GET returns the stored receipt (200).
    """
    url = f"{feedback_base()}{REPORTS_PATH}"
    delay = 2.0
    result: tuple[int | None, dict, bytes] = (None, {}, b"")
    for attempt in range(1, attempts + 1):
        result = curl("POST", url, body=body, key=key)
        status, headers, _ = result
        if status == 429:
            wait = headers.get("retry-after", "")
            sleep(float(wait) if wait.isdigit() else delay)
            delay *= 2
            continue
        if status is None or status >= 500:
            g = get_report(report_id, key)
            if g[0] == 200:
                return g
            sleep(delay)
            delay *= 2
            continue
        return result
    return result


# ---------------------------------------------------------------- commands

def cmd_find_org(args) -> int:
    params: dict[str, str] = {"_count": str(args.count)}
    if args.npi:
        params["identifier"] = args.npi
    if args.name:
        params["name"] = args.name
    if args.state:
        params["address-state"] = args.state
    if args.city:
        params["address-city"] = args.city
    if len(params) == 1:
        raise SystemExit("give --name, --npi, --state or --city")
    bundle = fhir_get("Organization", params)
    rows = 0
    for entry in bundle.get("entry", []):
        r = entry.get("resource", {})
        addr = next(iter(r.get("address", [])), {})
        types = [c.get("code") for t in r.get("type", []) for c in t.get("coding", [])]
        print(json.dumps({
            "reference": f"Organization/{r.get('id')}",
            "name": r.get("name"),
            "city": addr.get("city"), "state": addr.get("state"),
            "type": [t for t in types if t],
            "identifiers": [i.get("value") for i in r.get("identifier", []) if i.get("value")][:5],
            # A payer's Federated Payer Identifier, when the NPD record carries one.
            "fpi": next((i.get("value") for i in r.get("identifier", [])
                         if str(i.get("system", "")).endswith("/fpi")), None),
            "endpoints": [e.get("reference") for e in r.get("endpoint", [])][:10],
        }))
        rows += 1
    more = any(l.get("relation") == "next" for l in bundle.get("link", []))
    print(f"# {rows} shown{'; more on the next page, narrow the search' if more else ''}",
          file=sys.stderr)
    return 0


def cmd_find_endpoints(args) -> int:
    ref = args.org if args.org.startswith("Organization/") else f"Organization/{args.org}"
    org = fhir_get(ref, {})
    listed = [e.get("reference") for e in org.get("endpoint", []) if e.get("reference")]
    bundle = fhir_get("Endpoint", {"organization": ref, "_count": "50"})
    managed = [f"Endpoint/{e['resource']['id']}" for e in bundle.get("entry", [])]
    seen = []
    for r in listed + managed:
        if r not in seen:
            seen.append(r)
    for r in seen:
        ep = fhir_get(r, {})
        ctype = [c.get("code") for c in [ep.get("connectionType", {})] if c]
        print(json.dumps({"reference": r, "address": ep.get("address"),
                          "connectionType": ctype, "status": ep.get("status"),
                          "via": ("Organization.endpoint" if r in listed else "") +
                                 (" Endpoint.managingOrganization" if r in managed else "")}))
    if not seen:
        print(f"# {ref} lists no Endpoint and manages none in the NPD. Omit endpointReference, "
              "or report directory-discovery:endpoint-missing if that blocked you.", file=sys.stderr)
    return 0


def cmd_vocab(_args) -> int:
    for stage, codes in VOCAB.items():
        print(f"{stage}: {', '.join(codes)}")
    print("('other' is allowed with any stage and then needs a description)")
    return 0


def cmd_new(args) -> int:
    report = build_report(args)
    errors, warnings = validate(report)
    out = Path(args.out or f"npd-report-{report['reportId'][:8]}.json")
    out.write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps(report, indent=2))
    print(f"# written to {out}", file=sys.stderr)
    for w in warnings:
        print(f"warning: {w}", file=sys.stderr)
    for e in errors:
        print(f"error: {e}", file=sys.stderr)
    return 1 if errors else 0


def load(path: str) -> tuple[dict, bytes]:
    raw = Path(path).read_bytes()
    try:
        return json.loads(raw), raw
    except ValueError as exc:
        raise SystemExit(f"{path} is not valid JSON: {exc}")


def cmd_validate(args) -> int:
    report, _ = load(args.file)
    now = parse_time(args.now) if args.now else None
    errors, warnings = validate(report, now=now, check_time=not args.no_time)
    for w in warnings:
        print(f"warning: {w}")
    for e in errors:
        print(f"error: {e}")
    print("valid" if not errors else f"{len(errors)} error(s)")
    return 1 if errors else 0


def cmd_send(args) -> int:
    report, raw = load(args.file)
    errors, warnings = validate(report)
    for w in warnings:
        print(f"warning: {w}")
    if errors:
        for e in errors:
            print(f"error: {e}")
        print("not sent")
        return 1
    if not args.confirm:
        print("Dry run. This report would be filed under your organization, and the proposal "
              "defines no way to delete or amend it. Re-run with --confirm to send it.")
        return 0
    key = api_key()
    status, headers, data = send_report(raw, report["reportId"], key)
    show_problem(status, headers, data)
    if headers.get("location"):
        print(f"Location: {headers['location']}")
    if status in (200, 201):
        print("stored (201 = new, 200 = identical retry or retrieved after an uncertain send)")
        return 0
    if status == 409:
        print("409: this reportId was already used with different content. Do not edit and "
              "resend a sent report; run 'get' to see what is stored, or build a new report.")
    return 1


def cmd_get(args) -> int:
    status, headers, data = get_report(args.report_id, api_key())
    show_problem(status, headers, data)
    return 0 if status == 200 else 1


def conformance_report(now: dt.datetime) -> dict:
    return {
        "schemaVersion": "1.0",
        "reportId": str(uuid.uuid4()),
        "reporterRole": "requester",
        "interaction": {"startedAt": iso(now - dt.timedelta(seconds=2)), "endedAt": iso(now)},
        "outcome": "unknown",
        "issues": [{"stage": "other", "code": "other", "severity": "information",
                    "description": "Conformance test of the reporting API itself, "
                                   "not a report on a real exchange."}],
    }


def cmd_conformance(args) -> int:
    if not args.confirm:
        print("This stores at least one test report under your organization (the proposal "
              "defines no way to delete it) and sends seven more requests: an identical retry "
              "and a GET that should return 200, four that should be rejected, and one with an "
              "unknown property, which may store a second report. Re-run with --confirm.")
        return 0
    key = api_key()
    url = f"{feedback_base()}{REPORTS_PATH}"
    report = conformance_report(utcnow())
    body = json.dumps(report).encode()
    rows = []

    def check(name, expected, status, note=""):
        ok = status in expected
        rows.append((name, "/".join(map(str, expected)), status, "pass" if ok else "FAIL", note))

    s1, h1, d1 = curl("POST", url, body=body, key=key)
    check("POST valid report", (201,), s1, "Location header present" if h1.get("location") else
          "no Location header")
    s2, _, d2 = curl("POST", url, body=body, key=key)
    same = ""
    try:
        same = ("same receivedAt" if json.loads(d1).get("receivedAt") ==
                json.loads(d2).get("receivedAt") else "receivedAt differs")
    except ValueError:
        pass
    check("POST identical retry", (200,), s2, same)
    s3, _, _ = get_report(report["reportId"], key)
    check("GET own report", (200,), s3)
    changed = dict(report, rating=3)
    s4, h4, _ = curl("POST", url, body=json.dumps(changed).encode(), key=key)
    check("POST same reportId, different content", (409,), s4,
          h4.get("content-type", ""))
    s5, h5, _ = curl("POST", url, body=json.dumps(conformance_report(utcnow())).encode())
    check("POST without key", (401,), s5, h5.get("content-type", ""))
    missing = conformance_report(utcnow())
    missing.pop("schemaVersion")
    s6, h6, _ = curl("POST", url, body=json.dumps(missing).encode(), key=key)
    check("POST without schemaVersion", (400,), s6, h6.get("content-type", ""))
    s7, _, _ = get_report(str(uuid.uuid4()), key)
    check("GET unknown reportId", (404,), s7)
    extra = dict(conformance_report(utcnow()), connectathonProbe=True)
    s8, _, _ = curl("POST", url, body=json.dumps(extra).encode(), key=key)
    rows.append(("POST with an unknown property", "not specified", s8, "observed",
                 "the proposal does not say; a 201 here stores a second test report"))

    print(f"Conformance against {feedback_base()} (proposal v0.2)")
    print(f"test reportId: {report['reportId']}")
    for name, expected, status, verdict, note in rows:
        print(f"- {verdict:8} {name}: expected {expected}, got {status} {note}".rstrip())
    return 1 if any(r[3] == "FAIL" for r in rows) else 0


def main(argv=None) -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)

    f = sub.add_parser("find-org", help="search NPD Organizations (public, no key)")
    f.add_argument("--name")
    f.add_argument("--npi", help="searched as an identifier value")
    f.add_argument("--state", help="two-letter state")
    f.add_argument("--city")
    f.add_argument("--count", type=int, default=10)
    f.set_defaults(fn=cmd_find_org)

    e = sub.add_parser("find-endpoints", help="Endpoints for an Organization (public, no key)")
    e.add_argument("org", help="Organization/<id> or the bare id")
    e.set_defaults(fn=cmd_find_endpoints)

    sub.add_parser("vocab", help="print issue stages and codes").set_defaults(fn=cmd_vocab)

    n = sub.add_parser("new", help="write a report file")
    n.add_argument("--role", choices=ROLES, required=True)
    n.add_argument("--outcome", choices=OUTCOMES, required=True)
    n.add_argument("--started", help="RFC 3339, default now")
    n.add_argument("--ended", help="RFC 3339, default = --started")
    n.add_argument("--counterparty", help="e.g. Organization/<id> copied from find-org")
    n.add_argument("--fpi", help="the payer's registered Federated Payer Identifier; never derive one")
    n.add_argument("--endpoint", help="e.g. Endpoint/<id> copied from find-endpoints")
    n.add_argument("--fhir-version")
    n.add_argument("--operation", help="read, search-type, create, update, transaction ...")
    n.add_argument("--resource-type")
    n.add_argument("--http-method")
    n.add_argument("--http-status", type=int)
    n.add_argument("--rating", type=int)
    n.add_argument("--issue", action="append", help="stage:code:severity[:description]; repeatable")
    n.add_argument("--out", help="file to write; default npd-report-<id>.json")
    n.set_defaults(fn=cmd_new)

    v = sub.add_parser("validate", help="check a report file")
    v.add_argument("file")
    v.add_argument("--now", help="evaluate time rules as of this RFC 3339 time")
    v.add_argument("--no-time", action="store_true", help="skip the future and 30-day checks")
    v.set_defaults(fn=cmd_validate)

    s = sub.add_parser("send", help="POST a report file")
    s.add_argument("file")
    s.add_argument("--confirm", action="store_true", help="actually send")
    s.set_defaults(fn=cmd_send)

    g = sub.add_parser("get", help="GET a stored report")
    g.add_argument("report_id")
    g.set_defaults(fn=cmd_get)

    c = sub.add_parser("conformance", help="contract test (stores one test report)")
    c.add_argument("--confirm", action="store_true")
    c.set_defaults(fn=cmd_conformance)

    args = p.parse_args(argv)
    return args.fn(args)


if __name__ == "__main__":
    sys.exit(main())
