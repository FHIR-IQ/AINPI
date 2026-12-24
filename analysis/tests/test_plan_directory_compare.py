"""Plan directory comparison: parsing, resolution and the three-way outcome."""
import json

import duckdb
import pytest

from analysis import plan_directory_compare as pdc

A, B, C = "1234567893", "1999936853", "1548282270"  # synthetic / organization test values


def ident(npi):
    return [{"system": "http://hl7.org/fhir/sid/us-npi", "value": npi}]


def bundle(*resources, full_urls=None):
    entries = []
    for i, r in enumerate(resources):
        e = {"resource": r}
        if full_urls and full_urls[i]:
            e["fullUrl"] = full_urls[i]
        entries.append(e)
    return {"resourceType": "Bundle", "meta": {"lastUpdated": "2026-12-23T17:41:13+00:00"}, "entry": entries}


def prac(i, npi):
    return {"resourceType": "Practitioner", "id": i, "identifier": ident(npi)}


def loc(i, z, *phones):
    return {"resourceType": "Location", "id": i, "address": {"postalCode": z},
            "telecom": [{"system": "phone", "value": p} for p in phones]}


def role(p, *locs, phones=(), active=True):
    return {"resourceType": "PractitionerRole", "id": "r" + p, "active": active,
            "practitioner": {"reference": p},
            "location": [{"reference": l} for l in locs],
            "telecom": [{"system": "phone", "value": x} for x in phones]}


def store(*docs, scope="H0001"):
    s = pdc.PlanStore(duckdb.connect())
    for d in docs:
        s.add(scope, d)
    return s


def cms(con, npis, zips=(), phones=(), role_npis=()):
    pdc.create_cms_tables(con)
    con.executemany("INSERT INTO cms_npi VALUES (?, ?)", [(n, n in role_npis) for n in npis])
    if zips:
        con.executemany("INSERT INTO cms_zip VALUES (?, ?)", list(zips))
    if phones:
        con.executemany("INSERT INTO cms_phone VALUES (?, ?)", list(phones))


def test_three_outcomes_are_kept_apart():
    s = store(bundle(prac("a", A), prac("b", B), prac("c", C),
                     loc("l1", "15213-1234", "412-555-0100"), loc("l2", "15001"),
                     role("Practitioner/a", "Location/l1"),
                     role("Practitioner/b", "Location/l2", phones=["4125550199"]),
                     role("Practitioner/c", "Location/l2")))
    cms(s.con, [A, B], zips=[(A, "15213"), (B, "90210")],
        phones=[(A, "4125550100")], role_npis=[A, B])
    r = pdc.compare(s, min_cms=1)
    assert r["clinicians"] == 3
    assert r["in_cms"] == 2 and r["not_in_cms"] == 1
    assert r["with_cms_org_role"] == 2
    assert r["zip"] == {"in_common": 1, "none_in_common": 1, "not_comparable": 1}
    # B has a plan phone and no CMS phone: not comparable, never a difference
    assert r["phone"] == {"in_common": 1, "none_in_common": 0, "not_comparable": 2}


def test_a_phone_on_the_plans_own_clinician_record_counts():
    p = {**prac("a", A), "telecom": [{"system": "phone", "value": "4125550100"}, {"system": "fax", "value": "4125550101"}]}
    s = store(bundle(p))
    cms(s.con, [A], phones=[(A, "4125550100")])
    assert pdc.compare(s, min_cms=1)["phone"] == {"in_common": 1, "none_in_common": 0, "not_comparable": 0}
    cms(s.con, [A], phones=[(A, "4125550101")])
    assert pdc.compare(s, min_cms=1)["phone"]["none_in_common"] == 1


def test_any_shared_value_counts_as_in_common():
    s = store(bundle(prac("a", A), loc("l1", "15213"), loc("l2", "15001"),
                     role("Practitioner/a", "Location/l1", "Location/l2")))
    cms(s.con, [A], zips=[(A, "15001"), (A, "10001")])
    assert pdc.compare(s, min_cms=1)["zip"]["in_common"] == 1


def test_references_by_full_url_and_logical_identifier_resolve():
    r2 = role("x", "urn:uuid:loc")
    r2["practitioner"] = {"identifier": ident(B)[0]}
    s = store(bundle(prac("a", A), loc("l", "15213"), role("urn:uuid:p", "urn:uuid:loc"), r2,
                     full_urls=["urn:uuid:p", "urn:uuid:loc", None, None]))
    cms(s.con, [A, B], zips=[(A, "15213"), (B, "15213")])
    assert pdc.compare(s, min_cms=1)["zip"]["in_common"] == 2


def test_locations_resolve_when_they_arrive_in_a_later_file():
    s = store(bundle(role("Practitioner/a", "Location/l")), bundle(loc("l", "15213")), bundle(prac("a", A)))
    cms(s.con, [A], zips=[(A, "15213")])
    assert pdc.compare(s, min_cms=1)["zip"]["in_common"] == 1


def test_ids_do_not_resolve_across_contracts():
    s = store(bundle(prac("a", A), loc("l", "15213")), scope="H0001")
    s.add("H0002", bundle(prac("a", B), loc("l", "90210"), role("Practitioner/a", "Location/l")))
    cms(s.con, [A, B], zips=[(A, "15213"), (B, "90210")])
    r = pdc.compare(s, min_cms=1)
    assert r["clinicians"] == 2
    assert r["zip"] == {"in_common": 1, "none_in_common": 0, "not_comparable": 1}


def test_inactive_roles_are_not_read():
    s = store(bundle(prac("a", A), loc("l", "15213"), role("Practitioner/a", "Location/l", active=False),
                     role("Practitioner/a")))
    cms(s.con, [A], zips=[(A, "15213")])
    assert pdc.compare(s, min_cms=1)["zip"]["not_comparable"] == 1


def test_no_npi_raises_instead_of_reporting_zero():
    s = store(bundle({"resourceType": "Practitioner", "id": "a"}))
    cms(s.con, [A])
    with pytest.raises(pdc.ControlFailed, match="no NPI"):
        pdc.compare(s, min_cms=1)


def test_unresolved_roles_raise():
    s = store(bundle(prac("a", A), role("Practitioner/gone"), role("Practitioner/lost")))
    cms(s.con, [A])
    with pytest.raises(pdc.ControlFailed, match="resolve"):
        pdc.compare(s, min_cms=1)


def test_short_cms_side_raises():
    s = store(bundle(prac("a", A)))
    cms(s.con, [A])
    with pytest.raises(pdc.ControlFailed, match="CMS"):
        pdc.compare(s)


def test_payload_carries_no_npi_and_lists_plans_alphabetically(tmp_path):
    entry = {"clinicians": 3, "in_cms": 2, "not_in_cms": 1, "with_cms_org_role": 2,
             "zip": {"in_common": 1, "none_in_common": 1, "not_comparable": 1},
             "phone": {"in_common": 1, "none_in_common": 0, "not_comparable": 2}}
    out = pdc.build_payload([{"slug": "z", "name": "Zeta", **entry}, {"slug": "a", "name": "Alpha", **entry}],
                            release="2026-12-10", sha="abc")
    assert [p["name"] for p in out["plans"]] == ["Alpha", "Zeta"]
    assert out["status"] == "exploratory" and out["not_preregistered"]
    text = json.dumps(out)
    assert not any(n in text for n in (A, B, C))
    for word in ("score", "grade", "rank"):
        assert word not in text.lower()


def test_payload_refuses_outcomes_that_do_not_add_up():
    bad = {"slug": "a", "name": "A", "clinicians": 3, "in_cms": 2, "not_in_cms": 1, "with_cms_org_role": 2,
           "zip": {"in_common": 1, "none_in_common": 1, "not_comparable": 0},
           "phone": {"in_common": 1, "none_in_common": 0, "not_comparable": 2}}
    with pytest.raises(ValueError, match="zip"):
        pdc.build_payload([bad], release="2026-12-10", sha="abc")


@pytest.mark.parametrize("pp, rp, lp", [("", "Practitioner/", "Location/"),
                                        ("Practitioner-", "Practitioner/Practitioner-", "Location/")])
def test_cms_facts_read_every_phone_in_both_id_formats(pp, rp, lp):
    con = duckdb.connect()
    con.execute("CREATE TABLE raw_prac(_id VARCHAR, _npi VARCHAR, _telecom VARCHAR)")
    con.execute("CREATE TABLE raw_role(_practitioner_id VARCHAR, _location_ids VARCHAR, _telecom VARCHAR)")
    con.execute("CREATE TABLE raw_loc(_id VARCHAR, _postal_code VARCHAR, _telecom VARCHAR)")
    con.executemany("INSERT INTO raw_prac VALUES (?, ?, ?)",
                    [(pp + A, A, "fax:4125550001|phone:4125550103"), (pp + B, B, "phone:4125550104")])
    con.execute("INSERT INTO raw_role VALUES (?, ?, ?)",
                [rp + A, f"{lp}x|{lp}y", "fax:4125550000|phone:(412) 555-0100|phone:1-412-555-0101"])
    con.executemany("INSERT INTO raw_loc VALUES (?, ?, ?)",
                    [("x", "15213-1234", "phone:4125550102"), ("y", "00000", None)])
    pdc.build_cms_facts(con)
    assert sorted(con.execute("SELECT * FROM cms_npi").fetchall()) == [(A, True), (B, False)]
    assert con.execute("SELECT * FROM cms_zip").fetchall() == [(A, "15213")]
    assert sorted(con.execute("SELECT * FROM cms_phone").fetchall()) == [
        (A, "4125550100"), (A, "4125550101"), (A, "4125550102"), (A, "4125550103"), (B, "4125550104")]


def test_files_without_wanted_resources_are_not_downloaded():
    base = "https://example.org/H1/"
    assert pdc.wanted_file(base + "PractitionerRole_001.bundle.json")
    assert pdc.wanted_file(base + "Location_001.bundle.json")
    assert pdc.wanted_file(base + "providers.json")
    assert not pdc.wanted_file(base + "InsurancePlan_001.bundle.json")
    assert not pdc.wanted_file(base + "OrganizationAffiliation_001.bundle.json")
