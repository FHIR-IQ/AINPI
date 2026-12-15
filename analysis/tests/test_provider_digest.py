import json
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))

import pyarrow as pa  # noqa: E402
import pyarrow.parquet as pq  # noqa: E402
import pytest  # noqa: E402

from export_parquet import schema_for  # noqa: E402
from fast_ingest_ndh import (  # noqa: E402
    extract_location, extract_organization, extract_practitioner,
    extract_practitioner_role)
from provider_digest import (  # noqa: E402
    build, build_batches, digest_organization, digest_practitioner, without_ssn, write_digest, Dac)

IND = "1234567893"
ORG = "2000000002"
NPI_SYS = "http://terminology.hl7.org/NamingSystem/npi"
EXT = "http://hl7.org/fhir/us/ndh/StructureDefinition/"


def _write(path, extractor, resources):
    schema = schema_for(extractor)
    rows = []
    for r in resources:
        row = {"resource": json.dumps(r)}
        for k, v in extractor(r).items():
            row[k] = v if (v is None or k == "_active") else str(v)
        rows.append(row)
    cols = {f.name: [row.get(f.name) for row in rows] for f in schema}
    pq.write_table(pa.table(cols, schema=schema), path)


def make_dir(tmp_path, practitioner=None, role=None, org=None, location=None, name="pq"):
    d = tmp_path / name
    d.mkdir()
    _write(d / "practitioner.parquet", extract_practitioner, practitioner or [])
    _write(d / "practitioner_role.parquet", extract_practitioner_role, role or [])
    _write(d / "organization.parquet", extract_organization, org or [])
    _write(d / "location.parquet", extract_location, location or [])
    return d


def prac(exts=None, **kw):
    r = {
        "resourceType": "Practitioner", "id": f"Practitioner-{IND}", "active": True,
        "identifier": [{"system": NPI_SYS, "value": IND}],
        "name": [{"use": "official", "family": "Doe", "given": ["Jane"]},
                 {"use": "official", "family": "Smith", "given": ["Jane"]}],
        "gender": "female",
        "address": [{"use": "work", "type": "postal", "line": ["1 Billing Way"],
                     "city": "Mailtown", "state": "RI", "postalCode": "02895"},
                    {"use": "work", "type": "physical", "line": ["2 Main St", "Ste 3"],
                     "city": "Harrisburg", "state": "PA", "postalCode": "17101-1234"}],
        "qualification": [
            {"code": {"coding": [{"system": "http://nucc.org/provider-taxonomy", "code": "207R00000X"}]}},
            {"code": {"coding": [{"system": "http://hl7.org/fhir/us/ndh/CodeSystem/FaCeT-credentialCS",
                                  "code": "MD"}]}}],
    }
    if exts:
        r["extension"] = exts
    r.update(kw)
    return r


def role(exts=None):
    r = {"resourceType": "PractitionerRole", "id": "PractitionerRole-1", "active": True,
         "location": [{"reference": "Location/Location-L1"}],
         "practitioner": {"reference": f"Practitioner/Practitioner-{IND}"},
         "organization": {"reference": f"Organization/Organization-{ORG}"}}
    if exts:
        r["extension"] = exts
    return r


def org():
    return {"resourceType": "Organization", "id": f"Organization-{ORG}", "active": True,
            "identifier": [{"system": NPI_SYS, "value": ORG}], "name": "Example Clinic",
            "type": [{"coding": [{"system": "http://nucc.org/provider-taxonomy",
                                  "code": "261QP2300X"}]},
                     {"coding": [{"system": "http://terminology.hl7.org/CodeSystem/organization-type",
                                  "code": "prov"}]}],
            "address": [{"type": "physical", "line": ["9 Oak Rd"], "city": "Erie",
                         "state": "PA", "postalCode": "16501"}]}


def rows_by_npi(table):
    return {r["npi"]: r for r in table.to_pylist()}


def test_individual_row(tmp_path):
    d = make_dir(tmp_path, [prac()], [role()], [org()])
    t = build(d, "2026-11-03", None)
    row = rows_by_npi(t)[IND]
    assert row["kind"] == "individual"
    names = json.loads(row["names_json"])
    assert [n["family"] for n in names] == ["Doe", "Smith"]
    assert json.loads(row["role_orgs_json"])[0]["org_npi"] == ORG
    assert row["family_norm"] == "DOE"
    assert row["given_norm"] == "JANE"
    assert (row["state"], row["city"], row["zip5"]) == ("PA", "HARRISBURG", "17101")
    assert row["taxonomy_codes"] == ["207R00000X"]
    assert row["gender"] == "female"
    assert row["credentials"] == ["MD"]
    assert row["active"] is True


def test_extensions_read(tmp_path):
    exts = [{"url": EXT + "base-ext-cms-identity-verified", "valueBoolean": True},
            {"url": EXT + "base-ext-cms_medicare_enrollment", "valueBoolean": True}]
    rexts = [{"url": EXT + "base-ext-newpatients", "extension": [
        {"url": "acceptingPatients", "valueCodeableConcept": {"coding": [{"code": "newpt"}]}}]}]
    d = make_dir(tmp_path, [prac(exts)], [role(rexts)], [org()])
    row = rows_by_npi(build(d, "2026-11-03", None))[IND]
    assert row["identity_verified"] is True
    assert row["medicare_enrolled"] is True
    assert row["new_patients"] is True
    d2 = make_dir(tmp_path, [prac()], [role()], [org()], name="pq2")
    row2 = rows_by_npi(build(d2, "2026-11-03", None))[IND]
    assert row2["identity_verified"] is None
    assert row2["medicare_enrolled"] is None
    assert row2["new_patients"] is None
    d3 = make_dir(tmp_path, [prac([{"url": EXT + "base-ext-cms-identity-verified", "valueBoolean": False}])],
                  [role()], [org()], name="pq3")
    assert rows_by_npi(build(d3, "2026-11-03", None))[IND]["identity_verified"] is False


def test_organization_row(tmp_path):
    d = make_dir(tmp_path, [prac()], [role()], [org()])
    row = rows_by_npi(build(d, "2026-11-03", None))[ORG]
    assert row["kind"] == "organization"
    assert row["taxonomy_codes"] == ["261QP2300X"]
    assert (row["state"], row["city"]) == ("PA", "ERIE")


def test_medicare_join(tmp_path):
    d = make_dir(tmp_path, [prac()], [role()], [org()])
    dac = tmp_path / "dac.csv"
    dac.write_text(
        "NPI,State,ind_assgn,Telehlth,org_pac_id,Facility Name,num_org_mem,pri_spec,"
        "City/Town,ZIP Code,Telephone Number\n"
        f"{IND},PA,Y,Y,0123456789,EXAMPLE GROUP,10,FAMILY PRACTICE,HARRISBURG,171011234,7175550100\n")
    row = rows_by_npi(build(d, "2026-11-03", dac))[IND]
    groups = json.loads(row["medicare_groups_json"])
    assert groups[0]["org_pac_id"] == "0123456789"
    assert groups[0]["org_name"] == "EXAMPLE GROUP"
    assert groups[0]["zip"] == "17101"
    assert row["medicare_accepts_assignment"] == "Y"
    assert row["telehealth"] is True
    orow = rows_by_npi(build(d, "2026-11-03", dac))[ORG]
    assert orow["medicare_groups_json"] == "[]"
    assert orow["medicare_accepts_assignment"] is None


def test_no_dac_row_gives_empty(tmp_path):
    d = make_dir(tmp_path, [prac()], [role()], [org()])
    dac = tmp_path / "dac.csv"
    dac.write_text("NPI,State,ind_assgn,Telehlth,org_pac_id,Facility Name,num_org_mem,pri_spec,"
                   "City/Town,ZIP Code,Telephone Number\n")
    row = rows_by_npi(build(d, "2026-11-03", dac))[IND]
    assert row["medicare_groups_json"] == "[]"
    assert row["medicare_accepts_assignment"] is None


def test_refuses_empty_export(tmp_path):
    d = make_dir(tmp_path, [], [], [org()])
    with pytest.raises(SystemExit):
        build(d, "2026-11-03", None)


def test_lat_lng_from_role_location_and_org_location(tmp_path):
    loc = {"resourceType": "Location", "id": "Location-L1",
           "managingOrganization": {"reference": f"Organization/Organization-{ORG}"},
           "position": {"latitude": 40.25, "longitude": -76.88},
           "address": {"state": "PA", "city": "Harrisburg"}}
    d = make_dir(tmp_path, [prac()], [role()], [org()], [loc])
    rows = rows_by_npi(build(d, "2026-11-03", None))
    assert (rows[IND]["lat"], rows[IND]["lng"]) == (40.25, -76.88)
    assert (rows[ORG]["lat"], rows[ORG]["lng"]) == (40.25, -76.88)
    d2 = make_dir(tmp_path, [prac()], [role()], [org()], [], name="nolocs")
    r2 = rows_by_npi(build(d2, "2026-11-03", None))[IND]
    assert r2["lat"] is None and r2["lng"] is None


def test_duplicate_org_npi_is_deterministic(tmp_path):
    def dup(oid, active, name):
        o = org()
        o["id"], o["active"], o["name"] = oid, active, name
        return o
    cands = [dup("Organization-b", True, "B ACTIVE"), dup("Organization-a", False, "A INACTIVE"),
             dup("Organization-c", True, "C ACTIVE")]
    names = set()
    for i, order in enumerate([cands, cands[::-1]]):
        d = make_dir(tmp_path, [prac()], [], order, name=f"dup{i}")
        t = build(d, "2026-11-03", None)
        assert sum(r["npi"] == ORG for r in t.to_pylist()) == 1
        names.add(json.loads(rows_by_npi(t)[ORG]["names_json"])[0]["family"])
    assert names == {"B ACTIVE"}


def test_duplicate_individual_npi_prefers_active_then_id(tmp_path):
    a = prac(active=False, id="Practitioner-a")
    b = prac(id="Practitioner-b", gender="male")
    c = prac(id="Practitioner-c", gender="other")
    for i, order in enumerate([[a, b, c], [c, b, a]]):
        d = make_dir(tmp_path, order, [], [org()], name=f"pdup{i}")
        assert rows_by_npi(build(d, "2026-11-03", None))[IND]["gender"] == "male"


def test_new_patients_ignores_inactive_roles(tmp_path):
    ext = [{"url": EXT + "base-ext-newpatients", "extension": [
        {"url": "acceptingPatients", "valueCodeableConcept": {"coding": [{"code": "newpt"}]}}]}]
    r = role(ext)
    r["active"] = False
    d = make_dir(tmp_path, [prac()], [r], [org()])
    row = rows_by_npi(build(d, "2026-11-03", None))[IND]
    assert row["new_patients"] is None
    assert json.loads(row["role_orgs_json"])[0]["new_patients"] is True


def _batches(tmp_path, name="w"):
    d = make_dir(tmp_path, [prac()], [role()], [org()], name=name)
    return list(build_batches(d, "2026-11-03", None))


def test_partial_output_never_at_final_path(tmp_path):
    good = _batches(tmp_path)

    def boom():
        yield good[0]
        raise RuntimeError("mid-build failure")
    out = tmp_path / "out.parquet"
    with pytest.raises(RuntimeError):
        write_digest(boom(), out, 1)
    assert not out.exists()
    assert not (tmp_path / "out.parquet.tmp").exists()


def test_guard_individual_count_vs_active(tmp_path):
    out = tmp_path / "out.parquet"
    with pytest.raises(SystemExit):
        write_digest(iter(_batches(tmp_path)), out, 100)
    assert not out.exists()
    total, individuals, _ = write_digest(iter(_batches(tmp_path, "w2")), out, 1)
    assert out.exists() and individuals == 1


def test_guard_no_role_orgs(tmp_path):
    d = make_dir(tmp_path, [prac()], [], [org()], name="norole")
    out = tmp_path / "out.parquet"
    with pytest.raises(SystemExit):
        write_digest(build_batches(d, "2026-11-03", None), out, 1)
    assert not out.exists()


# 900 to 999 and 000 are never issued, so none of these can be a real number.
@pytest.mark.parametrize("raw,kept", [
    ("JANE 900-12-3456 DOE", "JANE DOE"), ("DOE 900123456", "DOE"), ("DOE(900-12-3456)", ""),
    ("JANE  DOE", "JANE  DOE"), ("CLINIC 1234567893", "CLINIC 1234567893"), ("1900-12-34567", "1900-12-34567"),
])
def test_without_ssn(raw, kept):
    assert without_ssn(raw) == kept


def test_no_social_security_number_reaches_the_digest():
    dac = Dac(None)
    dac.lookup = lambda npi: ([{"org_pac_id": "1", "org_name": "GROUP 900-12-3456", "city": None,
                                "state": None, "zip": None, "specialty": None}], None, None)
    roles = [{"id": "r1", "org_npi": ORG, "org_name": "CLINIC 000123456", "active": True, "new_patients": None}]
    person = digest_practitioner(
        prac(name=[{"use": "official", "family": "Doe 900-12-3456", "given": ["Jane", "900123456"]},
                   {"use": "old", "family": "000-12-3456", "given": []}]),
        None, roles, None, None, None, dac)
    names = json.loads(person["names_json"])
    assert [(n["family"], n["given"]) for n in names] == [("Doe", ["Jane"])]
    assert person["family_norm"] == "DOE"
    assert json.loads(person["role_orgs_json"])[0]["org_name"] == "CLINIC"
    assert json.loads(person["medicare_groups_json"])[0]["org_name"] == "GROUP"
    firm = digest_organization({**org(), "name": "EXAMPLE CLINIC 900-12-3456"}, None, None, None)
    assert json.loads(firm["names_json"])[0]["family"] == "EXAMPLE CLINIC"
    for row in (person, firm):
        assert not any(n in json.dumps(row, default=str) for n in ("900-12-3456", "900123456", "000123456"))


def test_the_name_picked_for_search_is_not_a_number():
    row = digest_practitioner(prac(name=[{"use": "official", "family": "900-12-3456", "given": ["900123456"]}]),
                              None, [], None, None, None, Dac(None))
    assert (json.loads(row["names_json"]), row["family_norm"], row["given_norm"]) == ([], None, None)
