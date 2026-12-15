"""Read a single Terrarium trajectory from stdin or a path. Python standard library only."""
import json
import math
import sys


def require(ok, message):
    if not ok:
        raise ValueError(message)


def count(value):
    return type(value) is int and value >= 0


def number(value):
    return type(value) in (float, int) and math.isfinite(value)


def same(a, b):
    if a is None or b is None:
        return a is b
    return number(a) and number(b) and math.isclose(a, b, abs_tol=1e-9)


def field(record):
    if record["available"] is True:
        require("value" in record and "reason" not in record, "missing recorded value")
        return 0
    require(record["available"] is False and "value" not in record and
            record["reason"] in ("absent", "unsettled", "interrupted", "unrecorded"), "invalid missing field")
    return 1


def records(stream):
    for line in stream:
        require(line.endswith("\n"), "truncated record")
        record = json.loads(line, parse_constant=lambda x: require(False, "invalid number " + x))
        require(isinstance(record, dict), "expected a record")
        yield record


def read(stream):
    rows = records(stream)
    header = next(rows, None)
    require(header and header["type"] == "episode" and header["format"] == "terrarium.trajectory"
            and type(header["version"]) is int and header["version"] == 1, "unsupported trajectory")
    require(all(isinstance(header[k], str) and header[k] for k in
                ("id", "world", "worldVersion", "scenario", "scenarioVersion", "role")) and isinstance(header["brief"], str), "missing identity")
    require(count(header["epoch"]) and isinstance(header["lineage"], list) and
            all(isinstance(p["id"], str) and count(p["tick"]) for p in header["lineage"]), "invalid lineage")
    objective = header["objective"]
    previous = last = header["initialScore"]
    require(previous is None or (objective and number(previous)), "invalid initial score")
    require(objective is None or (objective["name"] and type(objective["higherIsBetter"]) is bool), "invalid objective")
    total = 0 if previous is not None else None
    cut = header["lineage"][0]["tick"] if header["lineage"] else 0
    calls = reads = retries = rejected = gaps = missing = turns = settled = 0
    for row in rows:
        if row["type"] == "end":
            require(next(rows, None) is None, "records after end")
            require(all(count(row[k]) for k in ("turns", "settledTicks", "calls")), "invalid counts")
            require(row["turns"] == turns and row["settledTicks"] == settled and row["calls"] == calls,
                    "inconsistent counts")
            require(same(last, row["finalScore"]) and same(total, row["totalReward"]), "inconsistent totals")
            require(row["status"] in ("completed", "limited", "abandoned", "failed") and row["reason"],
                    "missing termination")
            require(0 <= cut <= settled and (row["status"] != "completed" or turns == settled), "invalid cut or tail")
            return dict(id=header["id"], role=header["role"], turns=turns, settled=settled, inherited=cut,
                        reads=reads, commands=calls-reads, duplicates=retries, rejected=rejected,
                        gaps=gaps, missing=missing, score=last, reward=total,
                        status=row["status"], reason=row["reason"])
        require(row["type"] == "turn" and count(row["tick"]) and turns == settled and row["tick"] == turns + 1, "missing or unordered turn")
        turns += 1
        require(row["inherited"] is (turns <= cut), "inconsistent lineage")
        require(type(row["settled"]) is bool and isinstance(row["calls"], list) and
                isinstance(row["gaps"], list) and all(g in ("turn", "attempts", "journal") for g in row["gaps"]),
                "invalid turn")
        require(row["boundary"] in ("implicit", "explicit", "action-limit", "abandoned", "partial",
                                    "absent", "unknown"), "invalid boundary")
        if not row["settled"]:
            require(row["close"].get("reason") == "unsettled", "unexpected close")
        missing += field(row["opening"]) + field(row["close"])
        gaps += len(row["gaps"])
        if row["boundary"] == "absent":
            require(not row["calls"] and not row["actor"], "absent actor made a call")
        for call in row["calls"]:
            calls += 1
            require(count(call["index"]) and call["index"] == calls and call["kind"] in ("read", "command"), "bad call order")
            require(call["operation"] and call["outcome"], "missing operation or outcome")
            if call["outcome"] in ("interrupted", "pending"):
                require(call["output"].get("reason") == "interrupted", "unexpected output")
            reads += call["kind"] == "read"
            retries += call["outcome"] == "duplicate"
            rejected += call["outcome"] not in ("accepted", "duplicate", "interrupted", "pending")
            missing += field(call["input"]) + field(call["output"])
        current = row["score"]
        require(current is None or (row["settled"] and objective and number(current)), "invalid score")
        reward = None
        if previous is not None and current is not None:
            reward = current - previous if objective["higherIsBetter"] else previous - current
        require(same(row["reward"], reward), "inconsistent reward")
        total = None if total is None or reward is None else total + reward
        if row["settled"]:
            settled += 1
            previous = last = current
    raise ValueError("missing end record")


if __name__ == "__main__":
    try:
        if len(sys.argv) > 1:
            with open(sys.argv[1], encoding="utf-8") as source:
                result = read(source)
        else:
            result = read(sys.stdin)
        print(json.dumps(result, allow_nan=False))
    except (ValueError, KeyError, IndexError, TypeError, AttributeError, OSError, OverflowError) as error:
        sys.exit("Invalid trajectory: " + str(error))
