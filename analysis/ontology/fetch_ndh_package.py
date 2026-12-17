"""Build a small committed extract of the eight NDH STU1 base profiles.

Source: the published package hl7.fhir.us.ndh 1.0.0 (STU1), never the CI build.
The package has several profiles per base type (Network, NdApi and PnLdApi
variants). The base profile is the one whose id is `ndh-<Type>` (name
`Ndh<Type>`); for Organization that is NdhOrganization, not NdhNetwork.

load_elements() reads only the committed JSON, so tests run offline.
Run `python3 analysis/ontology/fetch_ndh_package.py` from the repo root to rebuild.
"""
import hashlib
import json
import pathlib
import subprocess
import sys
import tarfile

PACKAGE_ID = "hl7.fhir.us.ndh"
PACKAGE_VERSION = "1.0.0"
SOURCE_URL = f"https://packages.fhir.org/{PACKAGE_ID}/{PACKAGE_VERSION}"
PACKAGE_SHA256 = "a5f7fdbcfc386e9c1950156370c4738e3c20849c446c2c3e4bb2c83fcf325906"
BASE_TYPES = ["Practitioner", "PractitionerRole", "Organization", "OrganizationAffiliation",
              "Location", "Endpoint", "HealthcareService", "InsurancePlan"]
PROFILE_URL_PREFIX = "http://hl7.org/fhir/us/ndh/StructureDefinition/"

HERE = pathlib.Path(__file__).resolve().parent
ELEMENTS_PATH = HERE / "ndh-stu1-elements.json"
CACHE_DIR = HERE.parent / "data" / "ndh-stu1"


def load_elements(path: pathlib.Path = ELEMENTS_PATH) -> dict:
    return json.loads(pathlib.Path(path).read_text())


def _download(dest: pathlib.Path) -> None:
    # curl, not urllib: local TLS interception breaks Python's TLS stack.
    subprocess.run(["curl", "-sSfL", "-o", str(dest), SOURCE_URL], check=True)


def _extract_element(el: dict) -> dict:
    types, targets = [], []
    for t in el.get("type", []):
        if t.get("code") and t["code"] not in types:
            types.append(t["code"])
        for u in t.get("targetProfile", []):
            if u not in targets:
                targets.append(u)
    return {"min": el.get("min", 0), "max": el.get("max", "1"), "short": el.get("short", ""),
            "types": types, "target_profiles": targets}


def build(package_path: pathlib.Path, extract_dir: pathlib.Path) -> dict:
    digest = hashlib.sha256(package_path.read_bytes()).hexdigest()
    if digest != PACKAGE_SHA256:
        raise RuntimeError(f"package sha256 {digest} does not match pinned {PACKAGE_SHA256}")
    extract_dir.mkdir(parents=True, exist_ok=True)
    with tarfile.open(package_path) as tf:
        tf.extractall(extract_dir, filter="data")
    profiles = {}
    for t in BASE_TYPES:
        f = extract_dir / "package" / f"StructureDefinition-ndh-{t}.json"
        if not f.exists():
            raise RuntimeError(f"package has no base profile ndh-{t}")
        sd = json.loads(f.read_text())
        if sd.get("type") != t or not sd["url"].startswith(PROFILE_URL_PREFIX):
            raise RuntimeError(f"unexpected profile for {t}: {sd.get('url')}")
        els = {e["id"]: _extract_element(e) for e in sd["snapshot"]["element"]}
        profiles[t] = {"url": sd["url"], "name": sd["name"], "title": sd.get("title", ""),
                       "description": sd.get("description", ""),
                       "elements": dict(sorted(els.items()))}
    return {"package": {"id": PACKAGE_ID, "version": PACKAGE_VERSION, "sha256": digest,
                        "source_url": SOURCE_URL},
            "profiles": profiles}


def main() -> int:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    pkg = CACHE_DIR / f"{PACKAGE_ID}-{PACKAGE_VERSION}.tgz"
    if not pkg.exists():
        _download(pkg)
    out = build(pkg, CACHE_DIR / "extracted")
    ELEMENTS_PATH.write_text(json.dumps(out, indent=1, sort_keys=True) + "\n")
    print(f"wrote {ELEMENTS_PATH} ({ELEMENTS_PATH.stat().st_size} bytes)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
