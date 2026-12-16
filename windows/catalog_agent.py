"""Exchange only per-device snapshots. Syncthing owns the transport."""
from contextlib import closing
from datetime import datetime
import hashlib
import json
import msvcrt
import os
from pathlib import Path
import re
import sqlite3
import time
import uuid

from sync_catalog import export_catalog, import_catalog


def save(path, value):
    temp = path.with_suffix(".tmp")
    temp.write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")
    temp.replace(path)


def fingerprint(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def stamp(path):
    return [path.stat().st_mtime_ns, path.stat().st_size]


def exchange(catalog, folder, state, target):
    candidates = [p for p in folder.glob("Leida-*.leida") if p != target]
    if len(candidates) > 1 or any(not re.fullmatch(r"Leida-[a-f0-9]{32}\.leida", p.name) for p in candidates):
        raise ValueError("Multiple devices or sync conflicts. Check the shared folder.")
    if not target.exists() or state.get("dirty"):
        export_catalog(catalog, target)
        state["dirty"] = False
    if not candidates:
        return "waiting for peer snapshot"
    peer = candidates[0]
    version = [peer.name, *stamp(peer)]
    if version != state.get("peer"):
        digest = fingerprint(peer)
        if digest != state.get("digest"):
            import_catalog(catalog, peer, automatic=True)
            state["digest"] = digest
        state["peer"] = version
    return "synced"


def run(directory):
    config = json.loads((directory / "catalog.json").read_text(encoding="utf-8-sig"))
    catalog = Path(config["database"]).resolve(strict=True)
    folder = Path(config["folder"]).resolve(strict=True)
    identity = catalog.parent / "sync-device.txt"
    if not identity.exists():
        identity.write_text(uuid.uuid4().hex, encoding="ascii")
    device = uuid.UUID(identity.read_text(encoding="ascii").strip()).hex
    target = folder / f"Leida-{device}.leida"
    path = directory / "state.json"
    state = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}
    # Export again at login to include edits made while the agent was offline.
    state["dirty"] = True
    with closing(sqlite3.connect(catalog.as_uri() + "?mode=ro", uri=True)) as watcher:
        version = watcher.execute("PRAGMA data_version").fetchone()
        while True:
            try:
                current = watcher.execute("PRAGMA data_version").fetchone()
                if current != version:
                    state["dirty"] = True
                version = current
                previous_peer = state.get("peer")
                status = exchange(catalog, folder, state, target)
                after = watcher.execute("PRAGMA data_version").fetchone()
                # A peer merge commits once. Export again if other writers also committed.
                if after[0] - version[0] > 1 or (after != version and state.get("peer") == previous_peer):
                    state["dirty"] = True
                version = after
                save(path, state)
            except Exception as error:
                status = str(error)
            save(directory / "status.json", {"time": datetime.now().isoformat(), "status": status})
            time.sleep(900)


if __name__ == "__main__":
    base = Path(os.environ["LOCALAPPDATA"]) / "LeidaLink"
    with (base / "agent.lock").open("a+b") as lock:
        msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        run(base)
