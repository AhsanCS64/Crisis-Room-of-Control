"""Regression tests for Sovereign Defense policy inference and evaluation."""
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from runtime import execute


class SovereignPPOTests(TestCase):
    def test_live_policy_only_sees_current_board(self):
        from sovereign import Scenario, load_ppo_model, ppo_orders

        runs = {}
        def live(**fields):
            return execute(dict(path="/api/sovereign", data=dict(action="live", **fields)), runs, [])["value"]

        config = live()
        wave = dict(air=[3, 1, 2], ground=[1, 2, 2], directions=["N", "E", "SW"])
        current = Scenario(44, "standard", "uniform").with_wave(wave)
        current.exposures[0] = config["exposure"]
        result = live(wave=wave, ready=list(config["stock"]))
        self.assertEqual(result, {"orders": ppo_orders(current, load_ppo_model())})
        self.assertEqual(live(wave=wave, ready=[0, 0, 0])["orders"], [[0]*3]*3)
        self.assertEqual(runs, {})
        for invalid in ([14, 3, 3], [0, -1, 2], [True, 2, 1]):
            with self.assertRaises(ValueError):
                live(wave=wave, ready=invalid)
        with self.assertRaises(ValueError):
            live(wave=dict(wave, air=[6, 0, 0]), ready=[1, 2, 3])

    def test_timed_request_uses_live_checkpoint_and_falls_back_when_missing(self):
        from sovereign import LivePosition, live_features, load_live_model, ppo_orders

        runs = {}
        wave = dict(air=[1, 0, 2], ground=[0, 2, 0], directions=["N", "E", "SW"])
        ready = [8, 1, 2]
        arrivals = [[[0], [], [3, 5]], [[], [0, 9], []]]
        cooldowns = [[1, 4], [2]]
        data = dict(action="live", wave=wave, ready=ready, arrivals=arrivals, cooldowns=cooldowns)

        def live(payload):
            return execute(dict(path="/api/sovereign", data=payload), runs, [])["value"]

        position = LivePosition(wave, ready)
        features = live_features(position, arrivals, cooldowns)
        self.assertEqual(live(data), {"orders": ppo_orders(position, load_live_model(), features), "timed": True})
        with TemporaryDirectory() as directory:
            with patch("sovereign.LIVE_MODEL", Path(directory) / "sovereign-ppo-live.npz"):
                self.assertEqual(live(data), live(dict(action="live", wave=wave, ready=ready)))
        self.assertEqual(runs, {})

    def test_live_features_match_training_at_contact(self):
        import numpy as np
        import torch

        from sovereign import LIVE_INPUTS, LivePosition, live_features
        from train_sovereign_live import observations

        wave = dict(air=[2, 0, 1], ground=[0, 1, 0], directions=["N", "NE", "NW"])
        position = LivePosition(wave, [9, 1, 2])
        timers = [[[0, 2], [], [5]], [[], [0], []]]
        cooldowns = [[1, 4], [3]]
        features = live_features(position, timers, cooldowns)
        queue = torch.zeros(1, 2, 3, 6)
        queue[0, 0, 0, 0] = queue[0, 0, 0, 2] = queue[0, 0, 2, 3] = queue[0, 1, 1, 0] = 1
        recovering = torch.zeros(1, 2, 6, dtype=torch.long)
        recovering[0, 0, [1, 4]] = 1
        recovering[0, 1, 3] = 1
        training, caps = observations(queue, torch.tensor([position.air_weights()]),
                                      torch.tensor([[0, 1, 7]]), torch.tensor([9]), recovering, False)
        self.assertEqual(len(features), LIVE_INPUTS)
        np.testing.assert_allclose(features, training[0].numpy())
        self.assertEqual(caps.tolist(), [[4, 1, 2]])

    def test_district_overlay_is_independent_of_playback(self):
        runs = {}
        start = {"action": "start", "seed": 44, "tier": "standard"}
        execute({"path": "/api/sovereign", "data": start}, runs, [])
        before = runs["sovereign"].view()
        overlay = execute({"path": "/api/sovereign", "data": {"action": "map"}}, runs, [])["value"]
        self.assertEqual(len(overlay["points"]), 64)
        self.assertEqual(set(overlay["points"]), {name for name, _ in overlay["shapes"]})
        self.assertIn("Dhaka", overlay["points"])
        self.assertEqual(before, runs["sovereign"].view())

    def test_exported_actor_matches_training_policy(self):
        import torch

        from sovereign import Scenario, ppo_orders
        from train_sovereign_ppo import CASES, JointPolicy, observations

        scenarios = [Scenario(seed, tier, profile) for tier, profile in CASES for seed in (44, 14000)]
        for sim in scenarios[::2]:
            sim.inventory = 0
        with torch.random.fork_rng(devices=[]), torch.no_grad():
            torch.manual_seed(44)
            policy = JointPolicy()
            features, limits = observations(scenarios, "cpu")
            actions, log_probs, _, _ = policy(features, limits, greedy=True)
            _, replayed, _, _ = policy(features, limits, actions)
            torch.testing.assert_close(log_probs, replayed)
            expected = policy.patterns[actions].tolist()

        exported = policy.actor_weights()
        for sim, orders in zip(scenarios, expected):
            self.assertEqual(sim.orders(ppo_orders(sim, exported)), orders)

    def test_wave_edits_preview_cancel_validation_and_commit(self):
        from sovereign import Scenario

        sim = Scenario(44, "standard", "escalating")
        runs = {"sovereign": sim}
        original = sim.waves.copy()
        wave = dict(air=[0, 0, 0], ground=[0, 0, 0], directions=["NW", "S", "W"])

        def request(action, **data):
            item = dict(path="/api/sovereign", data=dict(action=action, turn=0, wave=wave, **data))
            return execute(item, runs, [])["value"]

        preview = request("recommend")
        self.assertEqual(preview["disruption"], [0, 0, 0])
        self.assertEqual(sim.waves, original)
        with self.assertRaises(ValueError):
            request("advance", orders=[[5, 0, 0], [0]*3, [0]*3])
        wave["ground"][1] = 4
        with self.assertRaises(ValueError):
            request("recommend")
        wave["ground"][1] = 0
        self.assertEqual(sim.waves, original)
        self.assertEqual(sim.turn, 0)
        state = request("auto", orders=preview["orders"])
        self.assertEqual(state["history"][0]["wave"], wave)
        self.assertEqual(state["history"][0]["disruption"], [0, 0, 0])
        self.assertEqual(runs["sovereign"].waves[1:], original[1:])

    def test_direction_changes_observation_and_disruption(self):
        from sovereign import Scenario, ppo_features

        sim = Scenario(44, "standard", "escalating")
        sim.waves[0] = ([2, 1, 0], [0, 0, 0])
        sim.impacts[0] = 1
        sim.exposures[0] = ((1, 1, 4, 1, 1, 1, 1, 1), (1,) * 8, (1,) * 8)
        wave = dict(air=[2, 1, 0], ground=[0, 0, 0], directions=["N", "N", "N"])
        north = sim.with_wave(wave)
        east = sim.with_wave(dict(wave, directions=["E", "N", "N"]))
        orders = [[0]*3, [0]*3, [0]*3]
        self.assertEqual(north.outcome(orders)["disruption"], [4, 2, 0])
        self.assertEqual(east.outcome(orders)["disruption"], [16, 2, 0])
        self.assertNotEqual(ppo_features(north).tolist(), ppo_features(east).tolist())

    def test_round_log_explains_actual_and_unopposed_scores(self):
        from sovereign import Scenario, ROUNDS, load_ppo_model, ppo_orders

        model = load_ppo_model()
        sim = Scenario(44, "standard", "escalating")
        for turn in range(ROUNDS):
            before = sim.view()
            unopposed = sim.outcome([[0]*3 for _ in range(3)])
            sim.advance(ppo_orders(sim, model), "auto")
            row = sim.history[-1]
            self.assertEqual(row["unopposed"], unopposed["disruption"])
            for i, sector in enumerate(before["sectors"]):
                self.assertEqual(row["incomingAir"][i], sector["air"])
                self.assertEqual(row["incomingGround"][i], sector["ground"])
                self.assertEqual(row["airCost"][i], 2 * before["impact"] * row["airWeights"][i])
                air = row["airOverflow"][i] * row["airCost"][i]
                ground = row["groundOverflow"][i] * 2
                self.assertEqual(row["disruption"][i], air + ground)
                self.assertEqual(sim.disruption[i], sector["disruption"] + air + ground)
                self.assertLessEqual(air + ground, row["unopposed"][i])

    def test_manual_preview_includes_surplus_and_does_not_spend_twice(self):
        from sovereign import Scenario

        sim = Scenario(44, "standard", "escalating")
        sim.waves[0] = ([1, 0, 3], [0, 1, 2])
        sim.impacts[0] = 4
        sim.exposures[0] = ((1,) * 8,) * 3
        orders = [[0, 1, 1], [2, 1, 0], [0, 2, 1]]
        runs = {"sovereign": sim}

        def request(action):
            item = dict(path="/api/sovereign", data=dict(action=action, turn=0, orders=orders))
            return execute(item, runs, [])["value"]

        preview = request("preview")
        self.assertEqual(preview["airOverflow"], [0, 0, 2])
        self.assertEqual(preview["groundOverflow"], [0, 0, 1])
        self.assertEqual(preview["disruption"], [0, 0, 18])
        self.assertEqual((sim.turn, sim.inventory, sim.history), (0, 13, []))
        result = request("advance")
        self.assertEqual(result["inventory"], 11)
        self.assertEqual(result["history"], [dict(source="advance", **preview)])
        with self.assertRaisesRegex(ValueError, "advanced or ended"):
            request("advance")
        self.assertEqual(sim.inventory, 11)

    def test_preview_autoplay_and_paired_benchmark(self):
        from sovereign import load_ppo_model

        runs = {}

        def request(action, **data):
            item = {"path": "/api/sovereign", "data": {"action": action, **data}}
            return execute(item, runs, [])["value"]

        request("start", seed=14000, tier="standard", profile="escalating")
        model = load_ppo_model()
        for turn in range(10):
            preview = request("recommend", turn=turn)
            self.assertEqual(preview["checkpointStep"], int(model["checkpoint_steps"]))
            self.assertEqual(runs["sovereign"].turn, turn)
            state = request("auto", turn=turn)
            for key in ("turn", "orders", "impact", "airOverflow", "groundOverflow", "disruption"):
                self.assertEqual(state["history"][-1][key], preview[key])

        rows = request("study", seed=14000, count=2, tier="standard", profile="escalating")
        self.assertEqual(len(rows), 8)
        self.assertEqual({row["seed"] for row in rows}, {14000, 14001})
        ppo = next(row for row in rows if row["policy"] == "Joint PPO" and row["seed"] == 14000)
        self.assertEqual(ppo["disruption"], sum(sector["disruption"] for sector in state["sectors"]))
        with self.assertRaisesRegex(ValueError, "outside Q-learning training"):
            request("study", seed=59999, count=2, tier="standard")
