"""Regression checks for buffered playback and edits at the displayed tick."""
import base64
from collections import OrderedDict
import json
import unittest

from runtime import advance_run, benchmark_coverage, execute, run_state, set_policy
from simulation import Simulation


class PlaybackTests(unittest.TestCase):
    def start(self, mode, condition, policy):
        self.runs = OrderedDict()
        config = dict(mode=mode, condition=condition, policy=policy, seed=44)
        self.key = execute({"path": "/api/run", "data": config}, self.runs, [])["value"]["id"]
        self.reference = Simulation(mode, 44, condition)
        set_policy(self.reference, policy)

    def command(self, tick, command, **data):
        path = f"/api/run/{self.key}/{command}?tick={tick}"
        return execute(dict(path=path, data=data), self.runs, [])

    def check_frame(self, frame):
        advance_run(self.reference)
        expected = run_state(self.reference)
        expected.pop("history")
        for state in (frame, expected):
            for trace in (state["decision"] or {}).get("traces", []):
                trace.pop("latency", None)
        self.assertEqual(frame, expected)

    def test_runs_match_single_steps(self):
        for args in [("city", "blockage", "learned"), ("national", "monsoon", "priority")]:
            with self.subTest(mode=args[0]):
                self.start(*args)
                while self.reference.tick < self.reference.horizon:
                    tick = self.reference.tick
                    frames = self.command(tick, "preview", after=tick, count=12)["value"]
                    self.assertEqual(self.runs[self.key].tick, tick)
                    self.assertEqual(len(frames), min(12, self.reference.horizon - tick))
                    for frame in frames:
                        self.check_frame(frame)

    def test_pause_edit_and_export(self):
        self.start("city", "normal", "learned")
        self.command(0, "preview", after=0, count=12)
        self.command(4, "preview", after=12, count=12)
        exported = json.loads(base64.b64decode(self.command(5, "export")["file"]))
        self.assertEqual(len(exported["metrics"]), 6)
        self.assertTrue(all(e["tick"] <= 5 for e in exported["events"]))
        state = self.command(5, "policy", policy="manual")["value"]
        self.assertEqual(state["tick"], 5)
        call = next(i for i in state["incidents"] if i["resolved"] is None)
        self.command(5, "event", action="delete", payload={"id": call["id"]})
        frames = self.command(5, "preview", after=5, count=3)["value"]
        self.assertEqual([row["tick"] for row in frames], [6, 7, 8])
        for row in frames:
            self.assertEqual(row["policy"], "manual")
            self.assertNotIn(call["id"], [i["id"] for i in row["incidents"]])

    def test_national_population_and_deadlines(self):
        sim = Simulation("national", 44, "flood")
        call = next(iter(sim.incidents.values()))
        self.assertEqual(sim.metrics()["awaiting"], call.risk)
        sim.inject("delete", {"id": call.id})
        self.assertIsNone(sim.metrics()["coverage"])
        for risk, delay in [(100, 24), (200, 72), (300, 73), (400, None)]:
            sim.inject("incident", {"kind": "flood", "node": call.node, "risk": risk})
            current = sim.incidents[sim.next_incident_id - 1]
            current.spawned = 10
            current.first_response = None if delay is None else 10 + delay
            if delay == 24:
                current.resolved = 40
        m = sim.metrics()
        self.assertEqual((m["affected"], m["reached"], m["awaiting"]), (1000, 600, 400))
        self.assertEqual((m["coverage"], m["reached24"], m["reached72"]), (.6, .1, .3))

    def test_national_benchmark_coverage(self):
        results = execute({"path": "/api/results/overview"}, {}, [])["value"]
        scenarios = results["dispatch"]["national"]
        self.assertEqual(set(scenarios), set(benchmark_coverage()))
        for scores in scenarios.values():
            self.assertEqual(set(scores["coverage"]), set(scores["mean_harm"]))
            for values in scores["coverage"].values():
                self.assertTrue(0 <= values["reached24"] <= values["reached72"] <= 1)


if __name__ == "__main__":
    unittest.main()
