# Databricks notebook source
# MAGIC %md
# MAGIC # Check a health plan's provider roster against the CMS directory
# MAGIC
# MAGIC Give this notebook your provider roster. It compares each row with one release
# MAGIC of the CMS National Provider Directory and lists the rows to look at first.
# MAGIC
# MAGIC It runs in your workspace, on your compute. It does not send your roster
# MAGIC anywhere, and it creates no tables or files, only temporary views that disappear
# MAGIC when the session ends. The results it shows include roster rows and may be saved
# MAGIC with the notebook, so clear them before you share it. Opening a `look_up` link
# MAGIC sends that NPI to ainpi.dev.
# MAGIC
# MAGIC **Status:** the matching rules are tested outside Databricks, translated to
# MAGIC another SQL engine. The notebook has not yet been run on Databricks.
# MAGIC
# MAGIC **You need** the AINPI archive share installed in your workspace, and a roster
# MAGIC with a column named `npi`. Columns named `zip` and `phone` are optional. One
# MAGIC clinician can have several rows, one for each practice location.
# MAGIC
# MAGIC | Widget | What to put in it |
# MAGIC |---|---|
# MAGIC | `roster_table` | Your roster as a table, such as `main.network.roster`. Fill in this or `roster_csv`. |
# MAGIC | `roster_csv` | Your roster as a CSV file with a header row, such as `/Volumes/main/network/files/roster.csv`. |
# MAGIC | `release_date` | The CMS release to compare with. |
# MAGIC | `catalog`, `schema` | Where you installed the archive share. |
# MAGIC | `minimum_practitioners` | The notebook stops if the release holds fewer practitioners than this. Leave it as it is. |
# MAGIC
# MAGIC **A difference does not show which side is wrong.** Your roster may be more
# MAGIC recent than CMS, or CMS more recent than your roster. Confirm with the provider
# MAGIC before you change a record.

# COMMAND ----------

import re

dbutils.widgets.text("roster_table", "")
dbutils.widgets.text("roster_csv", "")
dbutils.widgets.text("release_date", "2026-12-10")
dbutils.widgets.text("catalog", "ainpi_ndh_archive")
dbutils.widgets.text("schema", "ainpi")
dbutils.widgets.text("minimum_practitioners", "7000000")

ROSTER_TABLE = dbutils.widgets.get("roster_table").strip()
ROSTER_CSV = dbutils.widgets.get("roster_csv").strip()
RELEASE = dbutils.widgets.get("release_date").strip()
CATALOG = dbutils.widgets.get("catalog").strip()
SCHEMA = dbutils.widgets.get("schema").strip()
MINIMUM = int(dbutils.widgets.get("minimum_practitioners"))

for name, val in (("catalog", CATALOG), ("schema", SCHEMA)):
    if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", val):
        raise ValueError(f"{name} must be a plain identifier, got {val!r}")
if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", RELEASE):
    raise ValueError(f"release_date must look like YYYY-MM-DD, got {RELEASE!r}")
if bool(ROSTER_TABLE) == bool(ROSTER_CSV):
    raise ValueError("Fill in one of roster_table and roster_csv, not both and not neither.")

# COMMAND ----------

# MAGIC %md
# MAGIC ## Read the roster
# MAGIC
# MAGIC Every value is read as text. A four-digit ZIP code is taken as one that lost
# MAGIC its leading zero in a spreadsheet. Rows with the same NPI, ZIP and phone are
# MAGIC counted once. A ZIP or phone that cannot be read is treated as blank.

# COMMAND ----------

if ROSTER_TABLE:
    if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*){0,2}", ROSTER_TABLE):
        raise ValueError(f"roster_table must look like catalog.schema.table, got {ROSTER_TABLE!r}")
    roster = spark.table(ROSTER_TABLE)
    columns = {c.lower() for c in roster.columns}
    roster.createOrReplaceTempView("plan_audit_input")
else:
    spark.read.option("header", True).csv(ROSTER_CSV).createOrReplaceTempView("plan_audit_input")
    columns = {r[0].lower() for r in spark.sql("DESCRIBE plan_audit_input").collect()}

if "npi" not in columns:
    raise ValueError(f"The roster needs a column named npi. It has: {sorted(columns)}")
ZIP = "CAST(zip AS STRING)" if "zip" in columns else "CAST(NULL AS STRING)"
PHONE = "CAST(phone AS STRING)" if "phone" in columns else "CAST(NULL AS STRING)"


def zip5(value):
    d = f"regexp_replace({value}, '[^0-9]', '')"
    return (f"CASE WHEN length({d}) IN (5, 9) THEN substr({d}, 1, 5) "
            f"WHEN length({d}) IN (4, 8) THEN concat('0', substr({d}, 1, 4)) END")


def phone10(value):
    d = f"regexp_replace({value}, '[^0-9]', '')"
    return (f"CASE WHEN length({d}) = 10 THEN {d} "
            f"WHEN length({d}) = 11 AND substr({d}, 1, 1) = '1' THEN substr({d}, 2, 10) END")


# The NPI check digit: double every other digit from the first, add the digits
# of the results, and add 24 for the 80840 prefix. The total must end in 0.
digit = [f"CAST(substr(npi, {i}, 1) AS INT)" for i in range(1, 11)]
doubled = [f"(CASE WHEN {d} > 4 THEN {d} * 2 - 9 ELSE {d} * 2 END)" if i % 2 == 0 else d
           for i, d in enumerate(digit)]
CHECK_DIGIT = f"CASE WHEN npi RLIKE '^[12][0-9]{{9}}$' THEN ({' + '.join(doubled)} + 24) % 10 = 0 ELSE FALSE END"

spark.sql(f"""
CREATE OR REPLACE TEMP VIEW plan_audit_roster AS
SELECT npi, coalesce({CHECK_DIGIT}, FALSE) AS npi_ok, zip, phone
FROM (SELECT DISTINCT trim(CAST(npi AS STRING)) AS npi, {zip5(ZIP)} AS zip, {phone10(PHONE)} AS phone
      FROM plan_audit_input) AS r
""")
if spark.sql("SELECT count(*) FROM plan_audit_roster").collect()[0][0] == 0:
    raise ValueError("The roster has no rows.")

# COMMAND ----------

# MAGIC %md
# MAGIC ## Read the CMS side
# MAGIC
# MAGIC ZIP codes come from the locations on every active role that names an
# MAGIC organization. Phone numbers come from those roles, their locations and the
# MAGIC clinician's own CMS record. Fax numbers are left out. The address on the
# MAGIC clinician's own record is not compared, because it can be a billing address.

# COMMAND ----------

spark.sql(f"USE {CATALOG}.{SCHEMA}")

held = spark.sql(f"SELECT count(*) FROM practitioner WHERE release_date = '{RELEASE}'").collect()[0][0]
if held == 0:
    raise ValueError(f"The archive has no release dated {RELEASE}.")
if held < MINIMUM:
    raise ValueError(f"Release {RELEASE} holds only {held} practitioners, so a missing NPI would mean nothing.")

spark.sql(f"""
CREATE OR REPLACE TEMP VIEW plan_audit_cms AS
SELECT p._npi AS npi, max(CASE WHEN p._active THEN 1 ELSE 0 END) AS active
FROM practitioner AS p JOIN (SELECT DISTINCT npi FROM plan_audit_roster) AS r ON p._npi = r.npi
WHERE p.release_date = '{RELEASE}' GROUP BY p._npi
""")

# Ids carried a type prefix until the 2026-12-02 export, so both sides drop it.
spark.sql(f"""
CREATE OR REPLACE TEMP VIEW plan_audit_cms_role AS
SELECT c.npi, r._location_ids, r._telecom
FROM practitioner_role AS r
JOIN practitioner AS p
  ON regexp_replace(r._practitioner_id, '^Practitioner/(Practitioner-)?', '')
   = regexp_replace(p._id, '^Practitioner-', '')
JOIN plan_audit_cms AS c ON c.npi = p._npi
WHERE r.release_date = '{RELEASE}' AND p.release_date = '{RELEASE}' AND r._active AND r._org_id IS NOT NULL
""")

spark.sql(f"""
CREATE OR REPLACE TEMP VIEW plan_audit_cms_place AS
SELECT DISTINCT x.npi, l._postal_code, l._telecom
FROM (SELECT npi, explode(split(_location_ids, '[|]')) AS ref
      FROM plan_audit_cms_role WHERE _location_ids IS NOT NULL) AS x
JOIN location AS l
  ON regexp_replace(x.ref, '^Location/(Location-)?', '') = regexp_replace(l._id, '^Location-', '')
WHERE l.release_date = '{RELEASE}'
""")

spark.sql(f"""
CREATE OR REPLACE TEMP VIEW plan_audit_cms_zip AS
SELECT DISTINCT npi, {zip5('_postal_code')} AS zip FROM plan_audit_cms_place
WHERE {zip5('_postal_code')} IS NOT NULL
""")

spark.sql(f"""
CREATE OR REPLACE TEMP VIEW plan_audit_cms_phone AS
SELECT DISTINCT npi, {phone10('substr(v, 7)')} AS phone
FROM (SELECT npi, explode(split(_telecom, '[|]')) AS v
      FROM (SELECT p._npi AS npi, p._telecom FROM practitioner AS p JOIN plan_audit_cms AS c ON c.npi = p._npi
            WHERE p.release_date = '{RELEASE}'
            UNION ALL SELECT npi, _telecom FROM plan_audit_cms_role
            UNION ALL SELECT npi, _telecom FROM plan_audit_cms_place) AS t
      WHERE _telecom IS NOT NULL) AS u
WHERE v LIKE 'phone:%' AND {phone10('substr(v, 7)')} IS NOT NULL
""")

# COMMAND ----------

# MAGIC %md
# MAGIC ## Give each row its reasons
# MAGIC
# MAGIC | Status | Reason | Meaning |
# MAGIC |---|---|---|
# MAGIC | act now | `npi_malformed` | The NPI fails its check digit, so it was probably mistyped. Fix it first. |
# MAGIC | act now | `not_in_release` | CMS lists no practitioner with this NPI. It may belong to an organization. |
# MAGIC | act now | `inactive_in_release` | CMS lists the practitioner as inactive. |
# MAGIC | review | `unconfirmed_no_role` | CMS lists the practitioner but no active role at an organization, so its practice location cannot be checked. |
# MAGIC | review | `zip_not_in_cms` | The clinician's CMS practice locations have ZIP codes, and none is the one on this row. |
# MAGIC | review | `phone_not_in_cms` | CMS lists phone numbers for this clinician, and none is the one on this row. |
# MAGIC | not compared | `no_field_to_compare` | The clinician is active with a role, but this row or CMS has no usable ZIP or phone. |
# MAGIC | no difference found | | At least one of ZIP and phone was compared, and every one compared is also in CMS. |
# MAGIC
# MAGIC "No difference found" does not prove the row is right. Your roster and CMS may
# MAGIC have taken the same wrong value from one source.

# COMMAND ----------

spark.sql("""
CREATE OR REPLACE TEMP VIEW plan_audit_checked AS
SELECT r.npi, r.npi_ok, r.zip, r.phone, c.npi IS NOT NULL AS in_cms, coalesce(c.active, 0) = 1 AS active,
       o.npi IS NOT NULL AS has_role,
       CASE WHEN r.zip IS NULL OR hz.npi IS NULL THEN NULL ELSE z.npi IS NOT NULL END AS zip_same,
       CASE WHEN r.phone IS NULL OR hp.npi IS NULL THEN NULL ELSE t.npi IS NOT NULL END AS phone_same
FROM plan_audit_roster AS r
LEFT JOIN plan_audit_cms AS c ON c.npi = r.npi
LEFT JOIN (SELECT DISTINCT npi FROM plan_audit_cms_role) AS o ON o.npi = r.npi
LEFT JOIN (SELECT DISTINCT npi FROM plan_audit_cms_zip) AS hz ON hz.npi = r.npi
LEFT JOIN plan_audit_cms_zip AS z ON z.npi = r.npi AND z.zip = r.zip
LEFT JOIN (SELECT DISTINCT npi FROM plan_audit_cms_phone) AS hp ON hp.npi = r.npi
LEFT JOIN plan_audit_cms_phone AS t ON t.npi = r.npi AND t.phone = r.phone
""")

spark.sql("""
CREATE OR REPLACE TEMP VIEW plan_audit_rows AS
SELECT npi, zip, phone,
  CASE WHEN NOT npi_ok OR NOT in_cms OR NOT active THEN 'act now'
       WHEN NOT has_role OR zip_same = FALSE OR phone_same = FALSE THEN 'review'
       WHEN zip_same IS NULL AND phone_same IS NULL THEN 'not compared'
       ELSE 'no difference found' END AS status,
  CASE WHEN NOT npi_ok THEN 'npi_malformed'
       WHEN NOT in_cms THEN 'not_in_release'
       WHEN NOT active THEN 'inactive_in_release'
       WHEN NOT has_role THEN 'unconfirmed_no_role'
       WHEN zip_same IS NULL AND phone_same IS NULL THEN 'no_field_to_compare'
       WHEN zip_same = FALSE AND phone_same = FALSE THEN 'zip_not_in_cms, phone_not_in_cms'
       WHEN zip_same = FALSE THEN 'zip_not_in_cms'
       WHEN phone_same = FALSE THEN 'phone_not_in_cms'
       ELSE '' END AS reasons
FROM plan_audit_checked
""")

# COMMAND ----------

# MAGIC %md
# MAGIC ## Summary by status and reason

# COMMAND ----------

display(spark.sql("""
SELECT status, reasons, count(*) AS roster_rows, count(DISTINCT npi) AS clinicians
FROM plan_audit_rows GROUP BY status, reasons
ORDER BY CASE status WHEN 'act now' THEN 1 WHEN 'review' THEN 2 WHEN 'not compared' THEN 3 ELSE 4 END,
         roster_rows DESC
"""))

# COMMAND ----------

# MAGIC %md
# MAGIC ## The rows to look at, first things first

# COMMAND ----------

display(spark.sql("""
SELECT status, reasons, npi, zip, phone, concat('https://ainpi.dev/provider/', npi) AS look_up
FROM plan_audit_rows WHERE status IN ('act now', 'review')
ORDER BY CASE status WHEN 'act now' THEN 1 ELSE 2 END, reasons, npi
"""))

# COMMAND ----------

# MAGIC %md
# MAGIC ## Counts per clinician
# MAGIC
# MAGIC The same three outcomes that https://ainpi.dev/plan-directories uses for the files
# MAGIC health plans publish. One rule differs: this notebook restores a leading zero
# MAGIC missing from a ZIP code. A clinician counts as in common when at least one of their
# MAGIC roster values is also in CMS. Not comparable means no usable value on one side; it
# MAGIC is neither a match nor a difference.

# COMMAND ----------

spark.sql("""
CREATE OR REPLACE TEMP VIEW plan_audit_by_clinician AS
WITH pooled AS (
  SELECT npi, max(CASE WHEN zip_same THEN 2 WHEN zip_same = FALSE THEN 1 ELSE 0 END) AS z,
         max(CASE WHEN phone_same THEN 2 WHEN phone_same = FALSE THEN 1 ELSE 0 END) AS t
  FROM plan_audit_checked WHERE npi_ok GROUP BY npi)
SELECT 'zip' AS field, count_if(z = 2) AS in_common, count_if(z = 1) AS none_in_common,
       count_if(z = 0) AS not_comparable FROM pooled
UNION ALL
SELECT 'phone', count_if(t = 2), count_if(t = 1), count_if(t = 0) FROM pooled
""")
display(spark.sql("SELECT * FROM plan_audit_by_clinician"))

# COMMAND ----------

# MAGIC %md
# MAGIC ## What this does not check
# MAGIC
# MAGIC - Exclusions (OIG and SAM.gov), current NPPES status and Medicare enrollment.
# MAGIC   The `verify_roster` tool at https://ainpi.dev/developer reads those with each
# MAGIC   source's date. It needs an AINPI API key and sends the NPIs to AINPI, so it is a
# MAGIC   separate step you choose.
# MAGIC - Whether a clinician is in your network or accepts new patients.
# MAGIC - Clinicians CMS lists who are missing from your roster.
# MAGIC
# MAGIC AINPI is independent research. CMS and Databricks did not produce or review this
# MAGIC notebook.
