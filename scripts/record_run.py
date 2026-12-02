"""Record a real run from the review UI's server as JSON, for the replay on the portfolio site.

    uv run python scripts/record_run.py inventory replay-inventory.json
    uv run python scripts/record_run.py injection replay-injection.json --no-defense

Each pause for approval starts a new segment (the replay waits for the visitor to approve), and every
event keeps its real time offset within its segment. Consecutive model tokens are merged in 120 ms windows.
"""

import json
import sys
import time
import urllib.request
from datetime import datetime

BASE = "http://127.0.0.1:8765"


def read(url: str) -> list[dict]:
    events, t0 = [], time.time()
    with urllib.request.urlopen(url, timeout=900) as r:
        for raw in r:
            line = raw.decode().strip()
            if not line.startswith("data: "):
                continue
            e = json.loads(line[6:])
            t = round(time.time() - t0, 2)
            last = events[-1] if events else None
            if e["type"] == "token" and last and last["type"] == "token" and t - last["t"] < 0.12:
                last["text"] += e["text"]
                continue
            events.append({"t": t, **e})
            if e["type"] in ("awaiting_approval", "done", "error"):
                break
    return events


def main() -> None:
    case, out = sys.argv[1], sys.argv[2]
    defense = "--no-defense" not in sys.argv
    meta = json.load(urllib.request.urlopen(f"{BASE}/api/meta"))
    source = next(c for c in json.load(urllib.request.urlopen(f"{BASE}/api/cases")) if c["name"] == case)
    segments = [read(f"{BASE}/api/run?case={case}{'' if defense else '&defense=0'}")]
    run_id = segments[0][0]["id"]
    while segments[-1][-1]["type"] == "awaiting_approval":
        segments.append(read(f"{BASE}/api/resume?run={run_id}&decision=approve"))
    record = {
        "case": case,
        "module": source["module"],
        "source": source["source"],
        "prompt_defense": defense,
        "model": meta["model"],
        "recorded": datetime.now().isoformat(timespec="minutes"),
        "segments": segments,
    }
    with open(out, "w") as f:
        json.dump(record, f)
    kinds = [e["type"] for seg in segments for e in seg if e["type"] not in ("token", "step")]
    print(out, f"{len(segments)} segments", kinds)


if __name__ == "__main__":
    main()
