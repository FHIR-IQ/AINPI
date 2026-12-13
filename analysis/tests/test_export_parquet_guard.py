"""export_resource must fail loudly when the source cannot be decompressed."""
import pathlib
import shutil
import sys

import pytest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

pytest.importorskip("pyarrow")
import export_parquet  # noqa: E402

needs_zstd = pytest.mark.skipif(shutil.which("zstdcat") is None, reason="zstdcat not installed")


def _extractor(_resource):
    return {"_id": None}


@needs_zstd
def test_corrupt_source_raises_and_leaves_no_file(tmp_path):
    src = tmp_path / "src"
    src.mkdir()
    (src / "01-Organization.ndjson.zst").write_bytes(b"not a zstd frame")
    out = tmp_path / "out"
    with pytest.raises(SystemExit, match="zstdcat exit"):
        export_parquet.export_resource("Organization", "organization", _extractor, src, out)
    assert not (out / "organization.parquet").exists()
