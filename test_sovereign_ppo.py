"""Regression tests for Sovereign Defense policy inference and evaluation."""
from unittest import TestCase

from runtime import execute


class SovereignPPOTests(TestCase):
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
            self.assertEqual(state["history"][-1]["orders"], preview["orders"])

        rows = request("study", seed=14000, count=2, tier="standard", profile="escalating")
        self.assertEqual(len(rows), 8)
        self.assertEqual({row["seed"] for row in rows}, {14000, 14001})
        ppo = next(row for row in rows if row["policy"] == "Joint PPO" and row["seed"] == 14000)
        self.assertEqual(ppo["disruption"], sum(sector["disruption"] for sector in state["sectors"]))
        with self.assertRaisesRegex(ValueError, "outside Q-learning training"):
            request("study", seed=59999, count=2, tier="standard")
