"""Read a single Terrarium trajectory from stdin or a path. Python standard library only."""
import argparse
from contextlib import ExitStack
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


def check_origin(link):
    require(isinstance(link["id"], str) and link["id"] and count(link["tick"]), "invalid lineage")
    if "restored" in link:
        require(link["restored"] in ("journal", "checkpoint", "fallback"), "invalid restoration")
    if "checkpointTick" in link:
        require(link.get("restored") == "checkpoint" and count(link["checkpointTick"])
                and 0 < link["checkpointTick"] <= link["tick"], "invalid checkpoint")
    if "policy" in link:
        require(link["policy"] in ("keep", "reseed"), "invalid seed policy")
    if "seedChanged" in link:
        require(type(link["seedChanged"]) is bool and
                not (link["seedChanged"] and link.get("policy") == "keep"), "invalid seed change")
    if "prefix" in link:
        require(isinstance(link["prefix"], str) and len(link["prefix"]) == 64 and
                all(c in "0123456789abcdef" for c in link["prefix"]), "invalid prefix digest")


def read(stream, parent=None):
    rows = records(stream)
    header = next(rows, None)
    require(header and header["type"] == "episode" and header["format"] == "terrarium.trajectory"
            and type(header["version"]) is int and header["version"] == 1, "unsupported trajectory")
    require(all(isinstance(header[k], str) and header[k] for k in
                ("id", "world", "worldVersion", "scenario", "scenarioVersion", "role")) and isinstance(header["brief"], str), "missing identity")
    require(count(header["epoch"]) and isinstance(header["lineage"], list), "invalid lineage")
    for link in header["lineage"]:
        check_origin(link)
    parent_rows = records(parent) if parent is not None else None
    if parent_rows is not None:
        original = next(parent_rows, None)
        require(header["lineage"] and original and original["type"] == "episode" and
                original["id"] == header["lineage"][0]["id"], "wrong parent")
        for key in ("format", "version", "role", "world", "worldVersion", "scenario",
                    "scenarioVersion", "objective", "initialScore", "brief"):
            require(original[key] == header[key], "parent differs in " + key)
    objective = header["objective"]
    previous = last = header["initialScore"]
    require(previous is None or (objective and number(previous)), "invalid initial score")
    require(objective is None or (objective["name"] and type(objective["higherIsBetter"]) is bool), "invalid objective")
    total = 0 if previous is not None else None
    cut = header["lineage"][0]["tick"] if header["lineage"] else 0
    calls = reads = retries = rejected = gaps = missing = turns = settled = 0
    decisions, accepted = {}, {}
    for row in rows:
        if row["type"] == "end":
            require(next(rows, None) is None, "records after end")
            require(all(count(row[k]) for k in ("turns", "settledTicks", "calls")), "invalid counts")
            require(row["turns"] == turns and row["settledTicks"] == settled and row["calls"] == calls,
                    "inconsistent counts")
            require(same(last, row["finalScore"]) and same(total, row["totalReward"]), "inconsistent totals")
            require(row["status"] in ("completed", "limited", "abandoned", "failed") and row["reason"],
                    "missing termination")
            tail = row.get("tail", "unsettled" if turns > settled else None)
            require(0 <= cut <= settled and tail in (None, "unsettled", "not-reached") and
                    (tail == "unsettled") == (turns > settled) and
                    (row["status"] != "completed" or tail is None), "invalid cut or tail")
            return dict(id=header["id"], role=header["role"], turns=turns, settled=settled, inherited=cut,
                        reads=reads, commands=calls-reads, duplicates=retries, rejected=rejected,
                        gaps=gaps, missing=missing, score=last, reward=total,
                        status=row["status"], reason=row["reason"], tail=tail)
        require(row["type"] == "turn" and count(row["tick"]) and turns == settled and row["tick"] == turns + 1, "missing or unordered turn")
        turns += 1
        require(row["inherited"] is (turns <= cut), "inconsistent lineage")
        if parent_rows is not None and turns <= cut:
            prior = next(parent_rows, None)
            require(prior and dict(prior, inherited=True) == row, "parent differs at turn " + str(turns))
        require(type(row["settled"]) is bool and isinstance(row["calls"], list) and
                isinstance(row["gaps"], list) and all(g in ("turn", "attempts", "journal") for g in row["gaps"]),
                "invalid turn")
        require(row["boundary"] in ("implicit", "explicit", "action-limit", "abandoned", "partial",
                                    "absent", "unknown"), "invalid boundary")
        require((row["close"].get("reason") == "unsettled") is (not row["settled"]), "unexpected close")
        missing += field(row["opening"]) + field(row["close"])
        gaps += len(row["gaps"])
        if row["boundary"] == "absent":
            require(not row["calls"] and not row["actor"] and row["opening"].get("reason") == "absent"
                    and (not row["settled"] or row["close"].get("reason") == "absent"), "invalid absent seat")
        for call in row["calls"]:
            calls += 1
            require(count(call["index"]) and call["index"] == calls and call["kind"] in ("read", "command"), "bad call order")
            require(call["operation"] and call["outcome"], "missing operation or outcome")
            decision = call["decision"]
            if decision is not None:
                require(count(decision) and (decisions.get(decision) == turns or
                        decision == len(decisions) + 1), "inconsistent decision")
                decisions[decision] = turns
            command_id = call.get("commandId")
            if "commandId" in call:
                require(call["kind"] == "command" and isinstance(command_id, str), "unexpected command ID")
            if call["kind"] == "command" and call["outcome"] in ("accepted", "duplicate"):
                require(isinstance(command_id, str) and command_id.strip(), "missing command ID")
                signature = (call["operation"], call["input"])
                if call["outcome"] == "accepted":
                    require(command_id not in accepted, "repeated accepted command ID")
                    accepted[command_id] = signature
                elif not gaps or command_id in accepted:
                    require(accepted.get(command_id) == signature, "unmatched duplicate")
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
        if row["settled"]:
            total = None if total is None or reward is None else total + reward
            settled += 1
            previous = last = current
    raise ValueError("missing end record")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("file", nargs="?", help="Trajectory file, defaults to stdin")
    parser.add_argument("--parent", help="Verify this seat's inherited turns")
    args = parser.parse_args()
    try:
        with ExitStack() as stack:
            source = stack.enter_context(open(args.file, encoding="utf-8")) if args.file else sys.stdin
            parent = stack.enter_context(open(args.parent, encoding="utf-8")) if args.parent else None
            result = read(source, parent)
        print(json.dumps(result, allow_nan=False))
    except (ValueError, KeyError, IndexError, TypeError, AttributeError, OSError, OverflowError) as error:
        sys.exit("Invalid trajectory: " + str(error))
