"""Atomic, serialized writes for files that several runs may update.

`locked(name)` holds an exclusive fcntl lock on a sidecar file under the
gitignored analysis/data/locks/ for as long as the block runs, so two runs
that read, merge and write the same file cannot lose each other's rows.
`atomic_write_text(path, text)` writes a temp file in the target's directory
and renames it over the target, so an interrupted write leaves the old file,
never a truncated one.
"""
from __future__ import annotations

import contextlib
import fcntl
import os
import pathlib
import tempfile

LOCK_DIR = pathlib.Path(__file__).resolve().parent / "data" / "locks"


@contextlib.contextmanager
def locked(name: str, lock_dir: pathlib.Path | None = None):
    d = pathlib.Path(lock_dir or LOCK_DIR)
    d.mkdir(parents=True, exist_ok=True)
    with open(d / f"{name}.lock", "a") as fh:
        fcntl.flock(fh.fileno(), fcntl.LOCK_EX)
        try:
            yield
        finally:
            fcntl.flock(fh.fileno(), fcntl.LOCK_UN)


def atomic_write_text(path, text: str) -> None:
    path = pathlib.Path(path)
    fd, tmp = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=path.parent)
    try:
        with os.fdopen(fd, "w") as fh:
            fh.write(text)
            fh.flush()
            os.fsync(fh.fileno())
        if path.exists():
            os.chmod(tmp, path.stat().st_mode & 0o777)
        else:
            os.chmod(tmp, 0o644)
        os.replace(tmp, path)
    except BaseException:
        with contextlib.suppress(FileNotFoundError):
            os.unlink(tmp)
        raise
