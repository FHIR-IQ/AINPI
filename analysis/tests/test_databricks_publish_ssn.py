"""The archive load replaces SSN-form identifier values and nothing else.

Synthetic values only. The pattern runs in Databricks (Java regex); these tests
apply the same pattern with Python's re, which reads it identically.
"""
import json
import re

from analysis import databricks_publish as dp


def redact(text: str) -> str:
    return re.sub(dp.SSN_VALUE_PATTERN, r"\g<1>" + dp.SSN_MARKER + r"\g<2>", text)


def record(value: str) -> str:
    return json.dumps({"qualification": [{"identifier": [{"value": value}]}],
                       "telecom": [{"system": "phone", "value": "39-123-45-6789"}]})


def test_exact_ssn_form_is_replaced():
    out = redact(record("000-12-3456"))
    assert "000-12-3456" not in out
    assert dp.SSN_MARKER in out
    assert json.loads(out)["qualification"][0]["identifier"][0]["value"] == dp.SSN_MARKER
    assert re.search(dp.SSN_MATCH_PATTERN, out) is None


def test_international_fax_with_the_digits_inside_is_kept():
    # The 5 extra records H27 counted were fax numbers like this one.
    text = json.dumps({"telecom": [{"system": "fax", "value": "011-12-3456-78-9012"}]})
    assert redact(text) == text


def test_compact_json_is_replaced_too():
    out = redact('{"value":"000-12-3456"}')
    assert out == '{"value":"' + dp.SSN_MARKER + '"}'


def test_other_shapes_are_kept():
    for value in ("2012-01-1234", "MD000-12-3456", "A123-000-12-3456",
                  "000-12-34567", "000-12-3456-01", "000-12-3456-7890",
                  "000-12-3456-78-9012", "39-123-45-6789", "000123456"):
        text = record(value)
        assert redact(text) == text, value
        assert re.search(dp.SSN_MATCH_PATTERN, text) is None, value


def test_a_name_holding_the_form_is_not_a_value_key():
    # The pattern is keyed on "value"; H27 found none in names at 2026-05-08
    # and the 2026-12-19 R2 scan found none in any name field either.
    text = json.dumps({"name": [{"given": ["000-12-3456"]}]})
    assert redact(text) == text


def test_load_select_redacts_resource_and_keeps_column_order(monkeypatch):
    monkeypatch.setattr(dp, "_parquet_columns", lambda p: ["resource", "_id", "_npi"])
    sql = dp.select_from_parquet("2026-05-08", "practitioner")
    assert sql.startswith(f"SELECT {dp.ssn_redacted()} AS resource, `_id`, `_npi`, "
                          "'2026-05-08' AS release_date FROM parquet.")


def test_load_select_with_release_column(monkeypatch):
    monkeypatch.setattr(dp, "_parquet_columns", lambda p: ["resource", "release_date"])
    sql = dp.select_from_parquet("2026-05-08", "organization")
    assert sql.startswith(f"SELECT {dp.ssn_redacted()} AS resource, `release_date` FROM ")


def test_other_tables_unchanged(monkeypatch):
    monkeypatch.setattr(dp, "_parquet_columns", lambda p: ["resource", "_id"])
    assert dp.select_from_parquet("2026-05-08", "endpoint").startswith(
        "SELECT *, '2026-05-08' AS release_date FROM ")
    monkeypatch.setattr(dp, "_parquet_columns", lambda p: ["release_date", "x"])
    assert dp.select_from_parquet("2026-05-08", "org_endpoint").startswith("SELECT * FROM ")


def test_sql_expression_uses_raw_literal():
    expr = dp.ssn_redacted()
    assert expr == ("regexp_replace(resource, r'" + dp.SSN_VALUE_PATTERN + "', '$1"
                    + dp.SSN_MARKER + "$2')")
    assert "'" not in dp.SSN_VALUE_PATTERN and "'" not in dp.SSN_MARKER


def test_warehouse_control_expects_what_python_produces():
    assert redact(dp.SSN_CONTROL_IN) == dp.SSN_CONTROL_OUT
    sql = dp.ssn_control_sql()
    assert sql.startswith("SELECT '" + dp.SSN_CONTROL_IN + "' RLIKE r'")
    assert sql.endswith("= '" + dp.SSN_CONTROL_OUT + "'")
