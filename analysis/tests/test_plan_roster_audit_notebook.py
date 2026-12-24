"""Runs the plan roster audit notebook end to end on a small made-up archive.

The notebook runs in a health plan's own Databricks workspace. Here a stand-in
for `spark` translates each statement from Databricks SQL to duckdb and runs
it, so the matching rules are executed rather than read. It does not prove the
notebook runs on Databricks; only a run there does.
"""
import pathlib

import duckdb
import pytest
import sqlglot

NOTEBOOK = pathlib.Path(__file__).resolve().parent.parent / "notebooks" / "plan_roster_audit.py"
REL = "2026-12-10"


def npi(n: int) -> str:
    """A check-digit-valid made-up NPI, in a low block chosen to avoid issued numbers."""
    body = f"{n:09d}"
    total = 24
    for i, ch in enumerate(body):
        d = int(ch) * (2 if i % 2 == 0 else 1)
        total += d - 9 if d > 9 else d
    return body + str(-total % 10)


A, B, C, D, E = (npi(100000000 + i) for i in range(1, 6))


class Frame:
    def __init__(self, con, rel):
        self.con, self.rel = con, rel

    def collect(self):
        return self.rel.fetchall() if self.rel.description else []

    def createOrReplaceTempView(self, name):
        rows, cols = self.rel.fetchall(), [d[0] for d in self.rel.description]
        self.con.execute(f"CREATE OR REPLACE TABLE {name} ({', '.join(c + ' VARCHAR' for c in cols)})")
        if rows:
            self.con.executemany(f"INSERT INTO {name} VALUES ({', '.join('?' * len(cols))})", rows)


class Reader:
    def __init__(self, con):
        self.con = con

    def option(self, *_):
        return self

    def csv(self, path):
        return Frame(self.con, self.con.cursor().execute(
            "SELECT * FROM read_csv(?, header=true, all_varchar=true)", [path]))


class Spark:
    def __init__(self, con):
        self.con, self.read, self.statements = con, Reader(con), []

    def sql(self, q):
        self.statements.append(q)
        if q.strip().upper().startswith("USE "):
            q = "SELECT 1"
        q = q.replace("TEMP VIEW", "VIEW")  # a duckdb temp view is private to one cursor
        out = None
        for stmt in sqlglot.transpile(q, read="databricks", write="duckdb"):
            out = self.con.cursor().execute(stmt)
        return Frame(self.con, out)


class Widgets:
    def __init__(self, given):
        self.values, self.given = {}, given

    def text(self, name, default="", *_):
        self.values[name] = self.given.get(name, default)

    def get(self, name):
        return self.values[name]


def archive():
    con = duckdb.connect()
    con.execute("""
        CREATE TABLE practitioner(_id VARCHAR, _npi VARCHAR, _telecom VARCHAR, _active BOOLEAN, release_date VARCHAR);
        CREATE TABLE practitioner_role(_practitioner_id VARCHAR, _org_id VARCHAR, _location_ids VARCHAR,
                                       _telecom VARCHAR, _active BOOLEAN, release_date VARCHAR);
        CREATE TABLE location(_id VARCHAR, _postal_code VARCHAR, _telecom VARCHAR, release_date VARCHAR);
    """)
    con.executemany("INSERT INTO practitioner VALUES (?, ?, ?, ?, ?)", [
        (A, A, "phone:7175550103", True, REL), (B, B, None, True, REL), (C, C, None, False, REL),
        (D, D, "phone:7175550104", True, REL), (f"Practitioner-{E}", E, None, True, "2026-08-20")])       # only in another release
    con.executemany("INSERT INTO location VALUES (?, ?, ?, ?)", [
        ("l1", "171011234", "fax:7175550100|phone:7175550101", REL),
        ("l2", "02139", None, REL),
        ("l1", "99999", "phone:9995550199", "2026-08-20")])  # same id, other release
    con.executemany("INSERT INTO practitioner_role VALUES (?, ?, ?, ?, ?, ?)", [
        (f"Practitioner/{A}", "Organization/o", "Location/l1|Location/l2", "phone:1-717-555-0102", True, REL),
        (f"Practitioner/{A}", "Organization/o", None, "phone:2125550000", False, REL),  # inactive role
        (f"Practitioner/{B}", "Organization/o", "Location/l2", None, True, REL),
        (f"Practitioner/{D}", None, "Location/l1", None, True, REL)])                  # no organization
    return con


def run(tmp_path, csv, monkeypatch=None, **widgets):
    path = tmp_path / "roster.csv"
    path.write_text(csv)
    spark, shown = Spark(archive()), []
    src = NOTEBOOK.read_text()
    given = {"roster_csv": str(path), "minimum_practitioners": "1", **widgets}
    env = {"spark": spark, "display": lambda f: shown.append(f.collect()),
           "displayHTML": lambda *_: None, "dbutils": type("U", (), {"widgets": Widgets(given)})()}
    exec(compile(src, str(NOTEBOOK), "exec"), env)
    cur = spark.con.cursor().execute("SELECT npi, status, reasons FROM plan_audit_rows")
    return {r[0]: (r[1], set(filter(None, (r[2] or "").split(", ")))) for r in cur.fetchall()}, spark, shown


def test_each_row_gets_its_reason(tmp_path):
    rows, _, _ = run(tmp_path, f"""npi,zip,phone
{A},17101,(717) 555-0101
{B},19103,2155550000
{C},17101,
{D},17101,7175550101
{E},17101,
1234567890,17101,
""")
    assert rows[A] == ("no difference found", set())
    assert rows[B] == ("review", {"zip_not_in_cms"})          # CMS lists no phone: not a difference
    assert rows[C] == ("act now", {"inactive_in_release"})
    assert rows[D] == ("review", {"unconfirmed_no_role"})
    assert rows[E] == ("act now", {"not_in_release"})
    assert rows["1234567890"] == ("act now", {"npi_malformed"})


def test_phone_on_a_role_or_any_location_counts_and_fax_does_not(tmp_path):
    ok, _, _ = run(tmp_path, f"npi,phone\n{A},+1 717 555 0102\n")
    assert ok[A] == ("no difference found", set())
    fax, _, _ = run(tmp_path, f"npi,phone\n{A},7175550100\n")
    assert fax[A] == ("review", {"phone_not_in_cms"})


def test_phone_on_the_clinicians_own_cms_record_counts(tmp_path):
    rows, _, _ = run(tmp_path, f"npi,phone\n{A},7175550103\n{D},7175550104\n")
    assert rows[A] == ("no difference found", set())
    assert rows[D] == ("review", {"unconfirmed_no_role"})


def test_npi_alone_is_never_reported_as_no_difference(tmp_path):
    rows, _, _ = run(tmp_path, f"npi\n{A}\n")
    assert rows[A] == ("not compared", {"no_field_to_compare"})


def test_a_zip_that_lost_its_leading_zero_still_matches(tmp_path):
    rows, _, _ = run(tmp_path, f"npi,zip\n{B},2139\n")
    assert rows[B] == ("no difference found", set())


def test_per_clinician_summary_pools_rows(tmp_path):
    """Two rows for one clinician, one matching: at least one in common, as on the public page."""
    _, spark, _ = run(tmp_path, f"npi,zip\n{A},17101\n{A},00501\n{B},19103\n{D},17101\n")
    got = dict((r[0], r[1:]) for r in spark.con.execute(
        "SELECT field, in_common, none_in_common, not_comparable FROM plan_audit_by_clinician").fetchall())
    assert tuple(map(int, got["zip"])) == (1, 1, 1)
    assert tuple(map(int, got["phone"])) == (0, 0, 3)


@pytest.mark.parametrize("csv, widgets, message", [
    ("provider,zip\nx,17101\n", {}, "npi"),
    ("npi,zip\n", {}, "no rows"),
    (f"npi\n{A}\n", {"release_date": "2020-01-01"}, "2020-01-01"),
    (f"npi\n{A}\n", {"minimum_practitioners": "7000000"}, "practitioners"),
    (f"npi\n{A}\n", {"catalog": "x; DROP TABLE y"}, "catalog"),
    (f"npi\n{A}\n", {"roster_table": "a.b.c"}, "one"),
])
def test_stops_instead_of_reporting_a_number_it_cannot_support(tmp_path, csv, widgets, message):
    with pytest.raises(ValueError, match=message):
        run(tmp_path, csv, **widgets)


def test_writes_nothing_but_temporary_views(tmp_path):
    _, spark, _ = run(tmp_path, f"npi,zip\n{A},17101\n")
    for q in spark.statements:
        head = " ".join(q.split()).upper()
        assert head.startswith(("USE ", "DESCRIBE ", "SELECT ", "WITH ", "CREATE OR REPLACE TEMP VIEW ")), head[:80]


def test_text_says_it_has_not_run_and_makes_no_judgment():
    text = NOTEBOOK.read_text()
    assert "not yet been run on Databricks" in text
    assert "\u2014" not in text and "\u2013" not in text
    for word in ("score", "grade", "ranking", "noncompliant"):
        assert word not in text.lower()
