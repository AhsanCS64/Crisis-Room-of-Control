"""Train and export Joint PPO for the fictional Sovereign Defense simulation."""
import argparse
from pathlib import Path
import random
from tempfile import NamedTemporaryFile
from time import perf_counter

import numpy as np
import torch
from torch import nn
from torch.distributions import Categorical

from sovereign import (LEGACY_PPO_INPUTS, PPO_INPUTS, PPO_TRAIN_SEEDS, PPO_VALIDATION_SEEDS,
                       ROUNDS, TIERS, Scenario, options, ppo_features)


CASES = tuple((tier, profile) for tier in TIERS for profile in ("uniform", "escalating"))
ACTOR_LAYERS = (
    "first", "second", "fighter", "ground", "mix", "interceptor",
    "fighter_score", "ground_score", "interceptor_score",
)


class JointPolicy(nn.Module):
    def __init__(self, inputs=PPO_INPUTS):
        super().__init__()
        patterns = torch.tensor(options(4))
        self.register_buffer("patterns", patterns)
        self.register_buffer("totals", patterns.sum(dim=1))
        self.first = nn.Linear(inputs, 128)
        self.second = nn.Linear(128, 128)
        self.fighter = nn.Linear(128, len(patterns))
        self.ground = nn.Linear(128, len(patterns))
        self.mix = nn.Linear(134, 96)
        self.interceptor = nn.Linear(96, len(patterns))
        self.fighter_score = nn.Linear(128, 3)
        self.ground_score = nn.Linear(128, 3)
        self.interceptor_score = nn.Linear(96, 3)
        self.value = nn.Linear(128, 1)

    def choose(self, name, hidden, limit, demand, weights, action, greedy):
        covered_units = torch.minimum(self.patterns, demand[:, None, :])
        coverage = (covered_units * weights[:, None, :]).sum(dim=-1)
        empty = self.totals - covered_units.sum(dim=-1)
        covered, used, excess = getattr(self, name + "_score")(hidden).unbind(dim=1)
        logits = (getattr(self, name)(hidden) + coverage * covered[:, None]
                  + self.totals * used[:, None] + empty * excess[:, None])
        logits = logits.masked_fill(self.totals > limit[:, None], -torch.inf)
        distribution = Categorical(logits=logits)
        if action is None:
            action = logits.argmax(dim=1) if greedy else distribution.sample()
        return action, distribution.log_prob(action), distribution.entropy()

    def forward(self, features, limits, actions=None, *, greedy=False):
        """Sample actions or score the rollout's recorded actions under the current policy."""
        hidden = self.second(self.first(features).tanh()).tanh()
        air, ground = (features[:, :6] * 5).round().reshape(-1, 2, 3).unbind(dim=1)
        weights = features[:, LEGACY_PPO_INPUTS:LEGACY_PPO_INPUTS+3]
        recorded = (None, None, None) if actions is None else actions.unbind(dim=1)
        fighters, fighter_log, fighter_entropy = self.choose(
            "fighter", hidden, limits[:, 1], air, weights, recorded[1], greedy)
        support, ground_log, ground_entropy = self.choose(
            "ground", hidden, limits[:, 2], ground, torch.ones_like(weights), recorded[2], greedy)
        fighter_orders, ground_orders = self.patterns[fighters], self.patterns[support]
        combined = self.mix(torch.cat((hidden, fighter_orders / 4, ground_orders / 4), dim=1)).tanh()
        interceptors, interceptor_log, interceptor_entropy = self.choose(
            "interceptor", combined, limits[:, 0], (air - fighter_orders).clamp_min(0), weights, recorded[0], greedy)
        return (
            torch.stack((interceptors, fighters, support), dim=1),
            fighter_log + ground_log + interceptor_log,
            fighter_entropy + ground_entropy + interceptor_entropy,
            self.value(hidden).squeeze(1),
        )

    def actor_weights(self):
        weights = {"patterns": self.patterns.cpu().numpy().copy()}
        for name in ACTOR_LAYERS:
            layer = getattr(self, name)
            weights[name + "_w"] = layer.weight.detach().cpu().numpy().T.copy()
            weights[name + "_b"] = layer.bias.detach().cpu().numpy().copy()
        return weights


def observations(scenarios, device):
    features = np.stack([ppo_features(sim) for sim in scenarios])
    limits = [(min(4, sim.inventory), sim.fighters, sim.ground) for sim in scenarios]
    return torch.as_tensor(features, device=device), torch.tensor(limits, device=device)


def play_round(policy, scenarios, actions):
    orders = policy.patterns[actions].tolist()
    for sim, allocation in zip(scenarios, orders):
        sim.advance(allocation, "Joint PPO")


@torch.no_grad()
def collect(policy, scenarios, device):
    features, limits, actions, log_probs, values, rewards = [], [], [], [], [], []
    for _ in range(ROUNDS):
        states, caps = observations(scenarios, device)
        picks, log_prob, _, estimate = policy(states, caps)
        play_round(policy, scenarios, picks)
        features.append(states)
        limits.append(caps)
        actions.append(picks)
        log_probs.append(log_prob)
        values.append(estimate)
        rewards.append([-sum(sim.history[-1]["disruption"]) / 10 for sim in scenarios])

    values = torch.stack(values)
    rewards = torch.tensor(rewards, device=device, dtype=values.dtype)
    advantages = torch.empty_like(values)
    next_value = torch.zeros_like(values[0])
    advantage = torch.zeros_like(next_value)
    # Each rollout contains complete episodes. The final round has zero future value.
    for turn in reversed(range(ROUNDS)):
        advantage = rewards[turn] + next_value - values[turn] + 0.95 * advantage
        advantages[turn] = advantage
        next_value = values[turn]
    returns = (advantages + values).flatten()
    advantages = advantages.flatten()
    advantages = (advantages - advantages.mean()) / (advantages.std() + 1e-8)
    return torch.cat(features), torch.cat(limits), torch.cat(actions), torch.cat(log_probs), advantages, returns


def update(policy, optimizer, rollout, batch_size=256):
    features, limits, actions, old_log_prob, advantages, returns = rollout
    for _ in range(4):
        batches = torch.randperm(len(features), device=features.device).split(batch_size)
        for batch in batches:
            _, log_prob, entropy, values = policy(features[batch], limits[batch], actions[batch])
            ratio = (log_prob - old_log_prob[batch]).exp()
            advantage = advantages[batch]
            actor_loss = -torch.minimum(ratio * advantage, ratio.clamp(0.8, 1.2) * advantage).mean()
            critic_loss = nn.functional.mse_loss(values, returns[batch])
            loss = actor_loss + 0.5 * critic_loss - 0.01 * entropy.mean()
            optimizer.zero_grad(set_to_none=True)
            loss.backward()
            nn.utils.clip_grad_norm_(policy.parameters(), 0.5)
            optimizer.step()


@torch.no_grad()
def validate(policy, seeds, device):
    scenarios = [Scenario(seed, tier, profile) for tier, profile in CASES for seed in seeds]
    for _ in range(ROUNDS):
        actions, _, _, _ = policy(*observations(scenarios, device), greedy=True)
        play_round(policy, scenarios, actions)
    disruption = np.array([sum(sim.disruption) for sim in scenarios]).reshape(len(CASES), -1)
    return disruption.mean(axis=1)


def train(args):
    device_name = args.device
    if device_name == "auto":
        device_name = "cuda" if torch.cuda.is_available() else "cpu"
    device = torch.device(device_name)
    if device.type == "cpu":
        torch.set_num_threads(1)
    torch.manual_seed(args.seed)
    rng = random.Random(args.seed)
    policy = JointPolicy().to(device)
    optimizer = torch.optim.Adam(policy.parameters(), lr=3e-4)
    validation_seeds = PPO_VALIDATION_SEEDS[:args.validation_seeds]
    trace = []
    best_weights, best_validation = None, None
    best_steps, steps = 0, 0
    started = perf_counter()
    for iteration in range(1, args.updates + 1):
        seeds = rng.sample(PPO_TRAIN_SEEDS, args.episodes // len(CASES))
        scenarios = [Scenario(seed, tier, profile) for tier, profile in CASES for seed in seeds]
        update(policy, optimizer, collect(policy, scenarios, device))
        steps += len(scenarios) * ROUNDS
        if iteration in (1, args.updates) or iteration % args.validate_every == 0:
            scores = validate(policy, validation_seeds, device)
            trace.append([iteration, steps, *scores])
            if best_validation is None or scores.mean() < best_validation.mean():
                best_weights, best_validation, best_steps = policy.actor_weights(), scores, steps
            print(f"Update {iteration:>3} | {steps:>9,} steps | validation disruption {scores.mean():.2f}", flush=True)

    output = args.output
    output.parent.mkdir(parents=True, exist_ok=True)
    hardware = torch.cuda.get_device_name(device) if device.type == "cuda" else "CPU"
    with NamedTemporaryFile(dir=output.parent, suffix=".npz", delete=False) as handle:
        temp_path = Path(handle.name)
    try:
        np.savez_compressed(temp_path, **best_weights, training_steps=steps, checkpoint_steps=best_steps,
                            validation=best_validation, validation_trace=np.array(trace), gpu=hardware,
                            elapsed_seconds=perf_counter() - started)
        temp_path.replace(output)
    finally:
        temp_path.unlink(missing_ok=True)
    print(f"Saved the {best_steps:,}-step actor to {output}.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--updates", type=int, default=220)
    parser.add_argument("--episodes", type=int, default=192, help="Episodes per update, in multiples of six")
    parser.add_argument("--validate-every", type=int, default=10)
    parser.add_argument("--validation-seeds", type=int, default=160)
    parser.add_argument("--seed", type=int, default=44)
    parser.add_argument("--device", choices=("auto", "cpu", "cuda"), default="auto")
    parser.add_argument("--output", type=Path, default=Path("artifacts/sovereign-ppo-trained.npz"))
    args = parser.parse_args()
    if args.updates < 1 or args.validate_every < 1 or not 1 <= args.validation_seeds <= len(PPO_VALIDATION_SEEDS):
        parser.error("use positive update counts and 1–160 validation seeds")
    if not len(CASES) <= args.episodes <= len(CASES) * len(PPO_TRAIN_SEEDS) or args.episodes % len(CASES):
        parser.error("--episodes must be a positive multiple of six, up to 60000")
    if args.output.suffix != ".npz":
        parser.error("--output must end in .npz")
    if args.device == "cuda" and not torch.cuda.is_available():
        parser.error("CUDA is unavailable. Use --device cpu or --device auto.")
    train(args)


if __name__ == "__main__":
    main()
