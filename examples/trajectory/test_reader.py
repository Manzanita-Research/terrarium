import io
import json
from pathlib import Path
import unittest

from read import read


def stream(rows):
    return io.StringIO("".join(json.dumps(row) + "\n" for row in rows))


class TestReader(unittest.TestCase):
    def setUp(self):
        self.text = (Path(__file__).parent / "samples/operator.ndjson").read_text(encoding="utf-8")
        self.rows = [json.loads(line) for line in self.text.splitlines()]

    def test_known_order(self):
        result = read(stream(self.rows))
        self.assertEqual((result["score"], result["reward"], result["duplicates"]), (14095, 3175, 1))
        orders = [c for r in self.rows[1:-1] for c in r["calls"] if c["operation"] == "Order"]
        self.assertEqual([o["outcome"] for o in orders], ["accepted", "duplicate"])
        self.assertEqual(orders[0]["output"], orders[1]["output"])

    def test_truncated(self):
        for data in ("", self.text[:-1], self.text[:-10], self.text + self.text):
            with self.assertRaises(ValueError):
                read(io.StringIO(data))
        with self.assertRaisesRegex(ValueError, "missing end"):
            read(stream(self.rows[:-1]))

    def test_wrong_version(self):
        for version in (2, True, "1"):
            self.rows[0]["version"] = version
            with self.assertRaisesRegex(ValueError, "unsupported"):
                read(stream(self.rows))

    def test_order(self):
        with self.assertRaisesRegex(ValueError, "unordered turn"):
            read(stream(self.rows[:1] + self.rows[2:]))
        self.rows[1]["calls"].reverse()
        with self.assertRaisesRegex(ValueError, "call order"):
            read(stream(self.rows))

    def test_rewards_and_totals(self):
        self.rows[-1]["totalReward"] += 1
        with self.assertRaisesRegex(ValueError, "totals"):
            read(stream(self.rows))
        self.rows[2]["reward"] += 1
        with self.assertRaisesRegex(ValueError, "reward"):
            read(stream(self.rows))

    def test_unavailable_and_legitimate_null(self):
        value = self.rows[1]["calls"][0]
        value["output"] = {"available": True, "value": None}
        self.assertEqual(read(stream(self.rows))["missing"], 0)
        value["output"] = {"available": False, "reason": "unrecorded"}
        self.assertEqual(read(stream(self.rows))["missing"], 1)
        value["output"]["value"] = None
        with self.assertRaisesRegex(ValueError, "missing field"):
            read(stream(self.rows))

    def test_forged_cut(self):
        self.rows[0]["lineage"] = [{"id": "parent", "tick": 1}]
        with self.assertRaisesRegex(ValueError, "lineage"):
            read(stream(self.rows))


if __name__ == "__main__":
    unittest.main()
