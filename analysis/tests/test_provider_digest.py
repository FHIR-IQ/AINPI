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


# ---- role dates, parent organization, network-only roles (2026-12-19) ----

from provider_digest import ROLE_KEYS, check_part_of, iso_date_of, main as digest_main  # noqa: E402

PARENT_UUID = "0b9c6c1e-5d3a-4a8e-9a51-6f2b4f1d2a77"
ORG2 = "1999936853"


def org_with(oid=f"Organization-{ORG}", npi=ORG, name="Example Clinic", part_of=None):
    o = {**org(), "id": oid, "name": name}
    o["identifier"] = [{"system": NPI_SYS, "value": npi}] if npi else []
    if part_of is not None:
        o["partOf"] = part_of
    return o


def ein_parent(oid=PARENT_UUID, name="Example Health System"):
    """A tax-level parent as 2026-12-10 publishes it: a UUID id and no NPI."""
    return {"resourceType": "Organization", "id": oid, "active": True, "name": name,
            "identifier": [{"system": "http://hl7.org/fhir/sid/us-pseudo-ein", "value": "X"}],
            "type": [{"coding": [{"code": "ein"}]}]}


def role_with(rid="PractitionerRole-1", org_ref=f"Organization/Organization-{ORG}",
              prac_ref=f"Practitioner/Practitioner-{IND}", period=None, active=True, exts=None):
    r = {"resourceType": "PractitionerRole", "id": rid, "active": active,
         "practitioner": {"reference": prac_ref}}
    if org_ref is not None:
        r["organization"] = {"reference": org_ref}
    if period is not None:
        r["period"] = period
    if exts:
        r["extension"] = exts
    return r


def role_orgs_of(table, npi=IND):
    return json.loads(rows_by_npi(table)[npi]["role_orgs_json"])


@pytest.mark.parametrize("period,expected", [
    ({"start": "2012-05-01"}, "2012-05-01"),
    ({"start": "2012-05-01T00:00:00Z"}, "2012-05-01"),
    ({"start": "2012-05"}, "2012-05"),
    ({"start": "2012"}, "2012"),
    (None, None),                       # absent
    ({}, None),                         # period with no start
    ({"end": "2020-01-01"}, None),
    ({"start": 2012}, None),            # a number is not a date
    ({"start": {"value": "2012-05-01"}}, None),
    ({"start": ["2012-05-01"]}, None),
    ({"start": "May 2012"}, None),
    ({"start": "2026-02-30"}, None),    # impossible date
    ({"start": "2012-13-01"}, None),
    ({"start": "20120501"}, None),
    ({"start": ""}, None),
    ("2012-05-01", None),               # period itself malformed
    ([{"start": "2012-05-01"}], None),
])
def test_period_start(tmp_path, period, expected):
    d = make_dir(tmp_path, [prac()], [role_with(period=period)], [org()])
    entry = role_orgs_of(build(d, "2026-12-10", None))[0]
    assert "period_start" in entry
    assert entry["period_start"] == expected


@pytest.mark.parametrize("value", [None, 2012, "", "x", "2012-5-1", "2012-02-29x", {"a": 1}])
def test_iso_date_of_never_raises(value):
    assert iso_date_of(value) is None
    assert iso_date_of("2012-02-29") == "2012-02-29"


def test_every_new_entry_carries_every_key(tmp_path):
    d = make_dir(tmp_path, [prac()], [role()], [org()])
    entry = role_orgs_of(build(d, "2026-12-10", None))[0]
    assert tuple(entry) == ROLE_KEYS
    assert (entry["period_start"], entry["parent_npi"], entry["parent_name"]) == (None, None, None)


def test_parent_found_through_part_of(tmp_path):
    child = org_with(part_of={"reference": f"Organization/{PARENT_UUID}"})
    d = make_dir(tmp_path, [prac()], [role()], [child, ein_parent()])
    entry = role_orgs_of(build(d, "2026-12-10", None))[0]
    assert (entry["org_npi"], entry["parent_npi"], entry["parent_name"]) == (ORG, None, "Example Health System")


def test_parent_with_an_npi(tmp_path):
    child = org_with(part_of={"reference": f"Organization/Organization-{ORG2}"})
    parent = org_with(oid=f"Organization-{ORG2}", npi=ORG2, name="Parent Hospital")
    d = make_dir(tmp_path, [prac()], [role()], [child, parent])
    entry = role_orgs_of(build(d, "2026-12-10", None))[0]
    assert (entry["parent_npi"], entry["parent_name"]) == (ORG2, "Parent Hospital")


def test_parent_npi_only_from_the_parent_npi(tmp_path):
    """An ein parent's pseudo-EIN identifier and its UUID id never become parent_npi."""
    child = org_with(part_of={"reference": f"Organization/{PARENT_UUID}"})
    d = make_dir(tmp_path, [prac()], [role()], [child, ein_parent()])
    t = build(d, "2026-12-10", None)
    assert role_orgs_of(t)[0]["parent_npi"] is None
    assert PARENT_UUID not in rows_by_npi(t)[IND]["role_orgs_json"]


@pytest.mark.parametrize("part_of", [
    None,                                             # no partOf
    {"reference": "Organization/not-in-this-release"},
    {"reference": ""},
    {"reference": 5},
    {"display": "Somewhere"},
    "Organization/" + PARENT_UUID,                    # partOf not an object
    [{"reference": "Organization/" + PARENT_UUID}],
])
def test_parent_missing_or_unresolvable(tmp_path, part_of):
    child = org_with(part_of=part_of)
    d = make_dir(tmp_path, [prac()], [role()], [child, ein_parent()])
    # The only partOf here is malformed, which the positive control would refuse.
    t = pa.concat_tables(list(build_batches(d, "2026-12-10", None, allow_no_parent=True)))
    entry = role_orgs_of(t)[0]
    assert entry["org_npi"] == ORG
    assert (entry["parent_npi"], entry["parent_name"]) == (None, None)


def test_parent_absolute_reference_resolves(tmp_path):
    child = org_with(part_of={"reference": f"https://directory.cms.gov/fhir/Organization/{PARENT_UUID}"})
    d = make_dir(tmp_path, [prac()], [role()], [child, ein_parent()])
    assert role_orgs_of(build(d, "2026-12-10", None))[0]["parent_name"] == "Example Health System"


def test_parent_name_is_cleaned_of_a_number():
    roles = [{"id": "r1", "org_npi": ORG, "org_name": "CLINIC", "active": True, "new_patients": None,
              "period_start": None, "parent_npi": None, "parent_name": "SYSTEM 900-12-3456"}]
    row = digest_practitioner(prac(), None, roles, None, None, None, Dac(None))
    assert json.loads(row["role_orgs_json"])[0]["parent_name"] == "SYSTEM"
    assert "900-12-3456" not in row["role_orgs_json"]


def test_unresolved_organization_is_kept(tmp_path):
    """A role naming an organization the release does not publish is still an affiliation."""
    d = make_dir(tmp_path, [prac()], [role_with(org_ref="Organization/Organization-missing")], [org()])
    entries = role_orgs_of(build(d, "2026-12-10", None))
    assert len(entries) == 1 and entries[0]["org_npi"] is None and entries[0]["org_name"] is None


def test_network_only_roles_dropped_and_counted(tmp_path):
    np_ext = [{"url": EXT + "base-ext-newpatients", "extension": [
        {"url": "acceptingPatients", "valueCodeableConcept": {"coding": [{"code": "newpt"}]}}]}]
    roles = [role_with(rid="PractitionerRole-a"),
             role_with(rid="PractitionerRole-b", org_ref=None, exts=np_ext),
             role_with(rid="PractitionerRole-c", org_ref=None)]
    d = make_dir(tmp_path, [prac()], roles, [org()])
    stats = {}
    t = pa.concat_tables(list(build_batches(d, "2026-12-10", None, stats=stats)))
    entries = role_orgs_of(t)
    assert [e["org_npi"] for e in entries] == [ORG]
    assert stats["network_only_roles_dropped"] == 2
    assert stats["role_entries"] == 1
    # The new-patient flag of a network-only role still counts, as it did before.
    assert rows_by_npi(t)[IND]["new_patients"] is True


def test_network_only_roles_keep_codes_and_place(tmp_path):
    """Dropping them from role_orgs must not change the columns aggregated over all roles."""
    loc = {"resourceType": "Location", "id": "Location-L9", "position": {"latitude": 41.0, "longitude": -75.0},
           "address": {"state": "PA"}}
    net = role_with(rid="PractitionerRole-n", org_ref=None)
    net["location"] = [{"reference": "Location/Location-L9"}]
    net["specialty"] = [{"coding": [{"code": "207RC0000X"}]}]
    d = make_dir(tmp_path, [prac()], [net], [org()], [loc])
    row = rows_by_npi(build(d, "2026-12-10", None))[IND]
    assert json.loads(row["role_orgs_json"]) == []
    assert "207RC0000X" in row["taxonomy_codes"]
    assert (row["lat"], row["lng"]) == (41.0, -75.0)


def test_inactive_network_only_flag_is_ignored(tmp_path):
    np_ext = [{"url": EXT + "base-ext-newpatients", "extension": [
        {"url": "acceptingPatients", "valueCodeableConcept": {"coding": [{"code": "newpt"}]}}]}]
    d = make_dir(tmp_path, [prac()], [role_with(org_ref=None, exts=np_ext, active=False)], [org()])
    assert rows_by_npi(build(d, "2026-12-10", None))[IND]["new_patients"] is None


def test_old_and_new_id_formats_both_join(tmp_path):
    # Before 2026-12-10: ids and references carry the resource-type prefix.
    old_child = org_with(part_of={"reference": f"Organization/Organization-{ORG2}"})
    old_parent = org_with(oid=f"Organization-{ORG2}", npi=ORG2, name="Parent Hospital")
    d_old = make_dir(tmp_path, [prac()], [role_with(period={"start": "2012-05-01"})],
                     [old_child, old_parent], name="old")
    # 2026-12-10: bare NPIs as ids, references Practitioner/<NPI> and Organization/<NPI>.
    new_prac = prac(id=IND)
    new_child = org_with(oid=ORG, part_of={"reference": f"Organization/{ORG2}"})
    new_parent = org_with(oid=ORG2, npi=ORG2, name="Parent Hospital")
    new_role = role_with(org_ref=f"Organization/{ORG}", prac_ref=f"Practitioner/{IND}",
                         period={"start": "2012-05-01"})
    d_new = make_dir(tmp_path, [new_prac], [new_role], [new_child, new_parent], name="new")
    out = [role_orgs_of(build(d, "2026-12-10", None)) for d in (d_old, d_new)]
    assert out[0] == out[1] == [{"org_npi": ORG, "org_name": "Example Clinic", "active": True,
                                 "new_patients": None, "period_start": "2012-05-01",
                                 "parent_npi": ORG2, "parent_name": "Parent Hospital"}]


def test_duplicate_org_id_does_not_fan_out(tmp_path):
    a = org_with(name="A CLINIC")
    b = {**org_with(name="B CLINIC"), "active": False}
    d = make_dir(tmp_path, [prac()], [role()], [b, a])
    entries = role_orgs_of(build(d, "2026-12-10", None))
    assert [e["org_name"] for e in entries] == ["A CLINIC"]


def test_rebuild_is_byte_stable(tmp_path):
    roles = [role_with(rid=f"PractitionerRole-{i}", period={"start": f"201{i}-01-01"}) for i in range(5)]
    roles.append(role_with(rid="PractitionerRole-n", org_ref=None))
    child = org_with(part_of={"reference": f"Organization/{PARENT_UUID}"})
    outs = []
    for i, (rs, os_) in enumerate([(roles, [child, ein_parent()]), (roles[::-1], [ein_parent(), child])]):
        d = make_dir(tmp_path, [prac()], rs, os_, name=f"stable{i}")
        out = tmp_path / f"stable{i}.parquet"
        write_digest(build_batches(d, "2026-12-10", None), out, 1)
        outs.append(out)
    t0, t1 = (pq.read_table(o) for o in outs)
    assert t0.equals(t1)
    assert outs[0].read_bytes() == outs[1].read_bytes()
    entries = json.loads(rows_by_npi(t0)[IND]["role_orgs_json"])
    assert [e["period_start"] for e in entries] == [f"201{i}-01-01" for i in range(5)]
    assert {e["parent_name"] for e in entries} == {"Example Health System"}


def test_guard_no_period_start(tmp_path):
    """Entries but no start date anywhere is a broken read, refused before the final path."""
    d = make_dir(tmp_path, [prac()], [role()], [org()], name="noperiod")
    out = tmp_path / "out.parquet"
    stats = {}
    with pytest.raises(SystemExit, match="period_start"):
        write_digest(build_batches(d, "2026-12-10", None, stats=stats), out, 1, stats=stats)
    assert not out.exists() and not (tmp_path / "out.parquet.tmp").exists()
    # The override (stats not passed) builds it.
    write_digest(build_batches(d, "2026-12-10", None), out, 1)
    assert out.exists()


def test_guard_passes_with_a_period_start(tmp_path):
    d = make_dir(tmp_path, [prac()], [role_with(period={"start": "2021-07-11T00:00:00Z"})], [org()], name="period")
    out = tmp_path / "out.parquet"
    stats = {}
    write_digest(build_batches(d, "2026-12-10", None, stats=stats), out, 1, stats=stats)
    assert stats["with_period_start"] == 1 and stats["role_entries"] == 1
    assert json.loads(pq.read_table(out).to_pylist()[0]["role_orgs_json"])[0]["period_start"] == "2021-07-11"


def test_part_of_counts(tmp_path):
    child = org_with(part_of={"reference": f"Organization/{PARENT_UUID}"})
    other = org_with(oid=f"Organization-{ORG2}", npi=ORG2, part_of={"reference": "Organization/gone"})
    d = make_dir(tmp_path, [prac()], [role()], [child, other, ein_parent()])
    stats = {}
    list(build_batches(d, "2026-12-10", None, stats=stats))
    assert (stats["orgs_with_part_of"], stats["part_of_resolved"], stats["with_parent"]) == (2, 1, 1)


def test_part_of_guard_refuses_a_broken_read(tmp_path):
    """partOf present on organizations but no reference read from any: refused before roles are read."""
    child = org_with(part_of={"ref": f"Organization/{PARENT_UUID}"})
    d = make_dir(tmp_path, [prac()], [role()], [child, ein_parent()], name="brokenpartof")
    stats = {}
    with pytest.raises(SystemExit, match="partOf"):
        list(build_batches(d, "2026-12-10", None, stats=stats))
    assert (stats["orgs_with_part_of_key"], stats["orgs_with_part_of"]) == (1, 0)
    assert list(build_batches(d, "2026-12-10", None, allow_no_parent=True))


def test_part_of_guard_passes_with_no_part_of_at_all(tmp_path):
    d = make_dir(tmp_path, [prac()], [role()], [org()], name="nopartof")
    stats = {}
    list(build_batches(d, "2026-12-10", None, stats=stats))
    assert (stats["organizations"], stats["orgs_with_part_of_key"], stats["orgs_with_part_of"]) == (1, 0, 0)


def test_check_part_of_refuses_unparsable_organizations():
    base = {"organizations": 3, "org_json_invalid": 3, "orgs_with_part_of_key": 0, "orgs_with_part_of": 0}
    with pytest.raises(SystemExit, match="parses as JSON"):
        check_part_of(base)
    check_part_of(base, allow_no_parent=True)
    check_part_of({**base, "org_json_invalid": 1})


def test_guard_parents_resolve_but_no_entry_carries_one(tmp_path):
    """Organizations resolve parents, yet no role entry got one: a broken role join, refused."""
    child = org_with(oid=f"Organization-{ORG2}", npi=ORG2,
                     part_of={"reference": f"Organization/{PARENT_UUID}"})
    d = make_dir(tmp_path, [prac()], [role_with(period={"start": "2012-05-01"})],
                 [org(), child, ein_parent()], name="nojoin")
    out = tmp_path / "out.parquet"
    stats = {}
    with pytest.raises(SystemExit, match="resolve a parent"):
        write_digest(build_batches(d, "2026-12-10", None, stats=stats), out, 1, stats=stats)
    assert not out.exists()
    stats = {}
    write_digest(build_batches(d, "2026-12-10", None, stats=stats), out, 1, stats=stats, allow_no_parent=True)
    assert out.exists()


def test_period_share_warning(tmp_path, capsys):
    roles = [role_with(rid="PractitionerRole-a", period={"start": "2012-05-01"}),
             role_with(rid="PractitionerRole-b"), role_with(rid="PractitionerRole-c")]
    d = make_dir(tmp_path, [prac()], roles, [org()], name="share")
    stats = {}
    write_digest(build_batches(d, "2026-12-10", None, stats=stats), tmp_path / "o.parquet", 1, stats=stats)
    assert "WARNING: only 33.3% of role entries have a period_start" in capsys.readouterr().out


def _empty_dac(tmp_path):
    dac = tmp_path / "dac.csv"
    dac.write_text("NPI,State,ind_assgn,Telehlth,org_pac_id,Facility Name,num_org_mem,pri_spec,"
                   "City/Town,ZIP Code,Telephone Number\n")
    return dac


def test_cli_period_start_override(tmp_path):
    d = make_dir(tmp_path, [prac()], [role()], [org()], name="cli")
    out = tmp_path / "cli.parquet"
    args = ["--release", "2026-12-10", "--parquet-dir", str(d), "--dac", str(_empty_dac(tmp_path)),
            "--out", str(out)]
    with pytest.raises(SystemExit, match="period_start"):
        digest_main(args)
    assert not out.exists()
    digest_main(args + ["--allow-no-period-start"])
    assert out.exists()


def test_cli_parent_override(tmp_path):
    child = org_with(part_of={"ref": "x"})
    d = make_dir(tmp_path, [prac()], [role_with(period={"start": "2012"})], [child], name="clip")
    out = tmp_path / "clip.parquet"
    args = ["--release", "2026-12-10", "--parquet-dir", str(d), "--dac", str(_empty_dac(tmp_path)),
            "--out", str(out)]
    with pytest.raises(SystemExit, match="partOf"):
        digest_main(args)
    digest_main(args + ["--allow-no-parent"])
    assert out.exists()


@pytest.mark.parametrize("organization,kept,no_ref", [
    ({"display": "Example Clinic"}, True, 1),          # display only: an affiliation, unnamed
    ({"identifier": {"value": ORG}}, True, 1),          # logical reference
    (None, False, 0),                                   # explicit null: no organization
])
def test_organization_without_reference(tmp_path, organization, kept, no_ref):
    r = role_with(org_ref=None, period={"start": "2012-05-01"})
    r["organization"] = organization
    d = make_dir(tmp_path, [prac()], [role_with(rid="PractitionerRole-0", period={"start": "2010"}), r],
                 [org()], name="noref")
    stats = {}
    t = pa.concat_tables(list(build_batches(d, "2026-12-10", None, stats=stats)))
    entries = role_orgs_of(t)
    assert len(entries) == (2 if kept else 1)
    assert stats["org_without_reference"] == no_ref
    assert stats["network_only_roles_dropped"] == (0 if kept else 1)
    if kept:
        e = entries[1]
        assert (e["org_npi"], e["period_start"]) == (None, "2012-05-01")
        assert "unnamed_org" not in e  # no reference, so nothing to number
        if "display" in organization:
            assert (e["org_name"], e["org_name_from"]) == ("Example Clinic", "reference")
        else:
            assert e["org_name"] is None and "org_name_from" not in e


def test_display_is_not_used_beside_a_reference(tmp_path):
    """An unresolved reference keeps a null name even with a display: its NPI could not be checked against a name."""
    r = role_with(org_ref="Organization/Organization-missing", period={"start": "2012"})
    r["organization"]["display"] = "Example Clinic"
    d = make_dir(tmp_path, [prac()], [r], [org()], name="refdisp")
    e = role_orgs_of(build(d, "2026-12-10", None))[0]
    assert e["org_name"] is None and "org_name_from" not in e and e["unnamed_org"] == 1


def test_display_name_cleaned_of_a_number():
    roles = [{"id": "r1", "org_npi": None, "org_name": None, "active": True, "new_patients": None,
              "ref_display": "900-12-3456"},
             {"id": "r2", "org_npi": None, "org_name": None, "active": True, "new_patients": None,
              "ref_display": "CLINIC 900123456"}]
    row = digest_practitioner(prac(), None, roles, None, None, None, Dac(None))
    e1, e2 = json.loads(row["role_orgs_json"])
    assert e1["org_name"] is None and "org_name_from" not in e1
    assert (e2["org_name"], e2["org_name_from"]) == ("CLINIC", "reference")
    assert "900" not in row["role_orgs_json"]


def test_unnamed_orgs_numbered_by_distinct_reference(tmp_path):
    roles = [role_with(rid="PractitionerRole-a", org_ref="Organization/Organization-zz", period={"start": "2012"}),
             role_with(rid="PractitionerRole-b", org_ref="Organization/Organization-aa"),
             role_with(rid="PractitionerRole-c", org_ref="Organization/Organization-zz", active=False),
             role_with(rid="PractitionerRole-d")]
    d = make_dir(tmp_path, [prac()], roles, [org()], name="unnamed")
    t = build(d, "2026-12-10", None)
    entries = role_orgs_of(t)
    assert [e.get("unnamed_org") for e in entries] == [2, 1, 2, None]
    raw = rows_by_npi(t)[IND]["role_orgs_json"]
    assert "Organization-zz" not in raw and "Organization-aa" not in raw  # the reference is never written


def _noref_dir(tmp_path, name, n_noref):
    roles = [role_with(rid=f"PractitionerRole-{i}", period={"start": "2012"}) for i in range(3)]
    for i in range(n_noref):
        r = role_with(rid=f"PractitionerRole-x{i}", org_ref=None)
        r["organization"] = {"display": "Some Plan"}
        roles.append(r)
    return make_dir(tmp_path, [prac()], roles, [org()], name=name)


def test_guard_org_without_reference(tmp_path):
    d = _noref_dir(tmp_path, "noref1", 1)  # 1 of 4 entries, above 1%
    out = tmp_path / "out.parquet"
    stats = {}
    with pytest.raises(SystemExit, match="no reference"):
        write_digest(build_batches(d, "2026-12-10", None, stats=stats), out, 1, stats=stats)
    assert not out.exists() and stats["org_without_reference"] == 1
    stats = {}
    write_digest(build_batches(d, "2026-12-10", None, stats=stats), out, 1, stats=stats,
                 allow_org_without_reference=True)
    assert out.exists()


def test_guard_org_without_reference_passes_at_zero(tmp_path, capsys):
    d = _noref_dir(tmp_path, "noref0", 0)
    stats = {}
    write_digest(build_batches(d, "2026-12-10", None, stats=stats), tmp_path / "o.parquet", 1, stats=stats)
    assert stats["org_without_reference"] == 0
    assert "network_only_roles_dropped=0 org_without_reference=0" in capsys.readouterr().out


def test_cli_org_without_reference_override(tmp_path):
    d = _noref_dir(tmp_path, "nocli", 1)
    out = tmp_path / "nocli.parquet"
    args = ["--release", "2026-12-10", "--parquet-dir", str(d), "--dac", str(_empty_dac(tmp_path)),
            "--out", str(out)]
    with pytest.raises(SystemExit, match="no reference"):
        digest_main(args)
    assert not out.exists()
    digest_main(args + ["--allow-org-without-reference"])
    assert out.exists()
