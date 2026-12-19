"""Rule registry and release runner. CC0 1.0."""
from __future__ import annotations

from pathlib import Path

from ndh_quality.base import NdhRule, assert_not_dataless, open_engine
from ndh_quality.rules.rule_endpoint_org_linkage import EndpointOrgLinkage
from ndh_quality.rules.rule_endpoint_types_present import EndpointTypesPresent
from ndh_quality.rules.rule_fhir_rest_endpoint_share import FhirRestEndpointShare
from ndh_quality.rules.rule_npi_check_digit import NpiCheckDigit
from ndh_quality.rules.rule_organization_coded_type import OrganizationCodedType
from ndh_quality.rules.rule_payer_directory_endpoints import (PayerDirectoryEndpoints,
                                                             PayerDirectoryPathSignal)
from ndh_quality.rules.rule_practitioner_phone_reachability import PractitionerPhoneReachability
from ndh_quality.rules.rule_role_references_resolve import RoleReferencesResolve
from ndh_quality.rules.rule_role_specialty_agreement import RoleSpecialtyAgreement
from ndh_quality.rules.rule_ssn_exposures import SsnExposures
from ndh_quality.rules.rule_unresolved_references import UnresolvedReferences

_RULES = [EndpointOrgLinkage, EndpointTypesPresent, FhirRestEndpointShare,
          NpiCheckDigit, RoleReferencesResolve, OrganizationCodedType,
          PayerDirectoryEndpoints, PayerDirectoryPathSignal, PractitionerPhoneReachability,
          RoleSpecialtyAgreement, SsnExposures, UnresolvedReferences]


def all_rules() -> list[type[NdhRule]]:
    return sorted(_RULES, key=lambda r: r.rule_id)


def _inputs(release_dir) -> list[Path]:
    names = sorted({res for r in all_rules() for res in r.resources})
    return [p for p in (Path(release_dir) / f"{n}.parquet" for n in names) if p.exists()]


MSG_LIMIT = 200


def _msg(exc: Exception, redact=None) -> str:
    """First line of the error, redacted whole before it is cut to MSG_LIMIT.

    Redacting after the cut would leave a fragment of a secret that straddles
    the limit, because the fragment no longer matches the full value.
    """
    full = f"{type(exc).__name__}: {exc}"
    if redact:
        full = redact(full)
    return (full.splitlines() or [""])[0][:MSG_LIMIT]


def _error_row(rule: type[NdhRule], exc: Exception, note: str = "", redact=None) -> dict:
    return {
        "rule_id": rule.rule_id, "rule_version": rule.rule_version,
        "hypotheses": list(rule.hypotheses), "relation": rule.relation,
        "measure": rule.measure_name, "severity": rule.severity,
        "threshold": rule.threshold, "numerator": None, "denominator": None,
        "value": None, "control_count": None, "control_previous": None,
        "control_passed": False, "status": "error", "detail": _msg(exc, redact) + note,
    }


def run_rules(engine, settings, previous_settings=None, previous_controls=None,
              rules=None, redact=None, reset=None) -> list[dict]:
    """Run rules on one release.

    previous_settings: settings for the earlier release; each rule's control is
    re-measured there. previous_controls: {rule_id: control_count or None}
    already measured for the earlier release; a rule listed there is not
    re-run on it. redact: applied to every error message before it is stored.
    reset: called after any rule raises, before the next rule runs, so a
    connection left unusable by one failure (an interrupted read, an
    out-of-memory abort) does not turn every later rule into an error.
    """
    rows = []
    for rule in rules or all_rules():
        previous, note = None, ""
        if previous_controls is not None and rule.rule_id in previous_controls:
            previous = previous_controls[rule.rule_id]
        elif previous_settings is not None:
            try:
                previous = int(rule._row(engine, previous_settings)["control_count"] or 0)
            except Exception as exc:
                note = f" (previous release not measured: {_msg(exc, redact)})"
                if reset is not None:
                    reset()
        try:
            row = rule.measure(engine, settings, previous)
            if note:
                row["detail"] = f"{row['detail'] or ''}{note}".strip()
            rows.append(row)
        except Exception as exc:
            rows.append(_error_row(rule, exc, note, redact))
            if reset is not None:
                reset()
    return rows


def run_release(release_dir, previous_dir=None, extra=None, previous_extra=None) -> list[dict]:
    """Run every rule on a parquet release directory.

    extra: settings for this release, e.g. payer_contracts from its InsurancePlan
    file. previous_extra: the same for the previous release. Each release gets
    its own: one release's plans are never applied to another.
    """
    release_dir = Path(release_dir)
    assert_not_dataless(_inputs(release_dir))
    if previous_dir is not None:
        previous_dir = Path(previous_dir)
        assert_not_dataless(_inputs(previous_dir))
    extra = dict(extra or {})
    prev = ({"release_dir": str(previous_dir), **dict(previous_extra or {})}
            if previous_dir is not None else None)
    return run_rules(open_engine(), {"release_dir": str(release_dir), **extra}, prev)
