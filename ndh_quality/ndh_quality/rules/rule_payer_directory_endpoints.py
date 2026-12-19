"""FHIR REST endpoints that are payer provider directories (H49). CC0 1.0.

Ports the classification in AINPI's analysis/payer_directory.py, carried in
this package as ndh_quality.payer_directory. Every hl7-fhir-rest address is
classified in Python by a URL-path signal or a host signal. Part of the host
signal is CMS contract IDs read from the release's own InsurancePlan
resources, which are not in the six resource tables. They are passed in
settings["payer_contracts"]:

  a dict (contract ID -> owner id)  the release's plans were read;
  {} with no plans                  the release had no InsurancePlan file;
  missing or None                   not known. If no address carries a
                                    contract-ID-shaped token at all, the signal is
                                    empty whatever the plans say, and the rule
                                    measures with no contracts (detail says so).
                                    Otherwise it raises: the row is an error, never
                                    a count without that signal.

The classifier's own control (check_controls: known directories classify, known
non-directories do not) runs first and raises on failure.

`payer-directory-path-signal` counts the URL-path signal alone. It needs no
plans, so it is measured for every release and is comparable with H49's first
counts.
"""
import sqlalchemy

from ndh_quality import payer_directory as pd
from ndh_quality.base import NdhRule, source


def _addresses(engine, settings) -> list:
    src = source(settings, "endpoint")
    with engine.connect() as c:
        return [r[0] for r in c.execute(sqlalchemy.text(
            f"select _address from {src} where _connection_type = 'hl7-fhir-rest'")).fetchall()]


class PayerDirectoryEndpoints(NdhRule):
    rule_id = "payer-directory-endpoints"
    rule_version = 1
    hypotheses = ["H49"]
    relation = "implements"
    measure_name = "payer-directory-endpoints"
    severity = "monitor"
    threshold = None
    resources = ["endpoint"]

    @classmethod
    def _row(cls, engine, settings) -> dict:
        contracts = (settings or {}).get("payer_contracts")
        addresses = _addresses(engine, settings)
        cbasis = "insurance_plan" if contracts else "no_plans_in_release"
        if contracts is None:
            if any(pd.CONTRACT_ID_RE.search(a or "") for a in addresses):
                raise LookupError("InsurancePlan contract IDs for this release are not available "
                                  "and addresses carry contract-shaped IDs; the host signal "
                                  "cannot be measured")
            contracts, cbasis = {}, "no_contract_ids_in_addresses"
        pd.check_controls(contracts, plans_present=bool((settings or {}).get("payer_plans_present")))
        hosts = pd.contract_hosts([a or "" for a in addresses], contracts)
        rows = [pd.classify(a or "", contracts, hosts) for a in addresses]
        s = pd.summarize(rows)
        sig, basis = s["by_signal"], s["host_signal_by_basis"]
        return {
            "numerator": s["total"],
            "denominator": len(addresses),
            "control_count": sum(1 for a in addresses if a),
            "detail": (f"path_only={sig['path_only']} host_only={sig['host_only']} both={sig['both']} "
                       f"contract={basis['contract']} curated={basis['curated']} "
                       f"payer_name={basis['payer-name']} bulk={s['bulk_mpf_index']} "
                       f"api={s['fhir_api_base']} placeholder={s['placeholder_template']} "
                       f"inherited_only={s['inherited_only']} contract_ids={len(contracts)} "
                       f"contract_basis={cbasis}"),
        }


class PayerDirectoryPathSignal(NdhRule):
    rule_id = "payer-directory-path-signal"
    rule_version = 1
    hypotheses = ["H49"]
    relation = "partial"  # URL-path signal only
    measure_name = None
    severity = "monitor"
    threshold = None
    resources = ["endpoint"]

    @classmethod
    def _row(cls, engine, settings) -> dict:
        addresses = _addresses(engine, settings)
        rows = [pd.classify(a or "", {}, {}) for a in addresses]
        path = sum(1 for c in rows if c["path"])
        return {
            "numerator": path,
            "denominator": len(addresses),
            "control_count": sum(1 for a in addresses if a),
            "detail": f"patient_access={sum(1 for c in rows if c['url_kind'] == 'patient-access')}",
        }
