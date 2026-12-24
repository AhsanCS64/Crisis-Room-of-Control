"""Train PPO on synthetic live arrivals, limited stock, and six-second recovery."""
import argparse
from pathlib import Path
from time import perf_counter

import numpy as np
import torch
from torch.nn import functional as F

from sovereign import LIVE_EXPOSURES, LIVE_INPUTS, PPO_INPUTS
from train_sovereign_ppo import JointPolicy, update

HORIZON = 48


def schedules(seed, count, device):
    """Generate user-like bursts. A piece becomes visible only at its launch."""
    rng = np.random.default_rng(seed)
    delays = (6, 9, 12)
    queue = np.zeros((HORIZON, count, 2, 3, 6), dtype=np.float32)
    pending = np.zeros((HORIZON, count, 2, 3), dtype=np.int16)
    directions = rng.integers(0, 8, (count, 3))
    rates = rng.uniform(.09, .30, (count, 3))
    for launch in range(HORIZON - min(delays)):
        for kind, delay in enumerate(delays):
            lane = int(kind == 2)
            arrival = launch + delay
            if arrival >= HORIZON:
                continue
            probability = rates * (.65 if lane else .85)
            burst = 1 + 1.3 * (launch % 9 < 2)
            add = (rng.random((count, 3)) < probability * burst)
            add &= pending[launch, :, lane, :] < (3 if lane else 5)
            pending[launch:arrival + 1, :, lane, :] += add
            for now in range(launch, arrival + 1):
                remaining = arrival - now
                bucket = min(5, 1 + remaining // 2) if remaining else 0
                queue[now, :, lane, :, bucket] += add
    exposure = np.asarray(LIVE_EXPOSURES)[np.arange(3), directions]
    return tuple(torch.as_tensor(x, device=device) for x in (queue, exposure, directions))


def available(stock, recovery):
    return torch.cat((stock[:, None], 3 - recovery.sum(dim=2)), dim=1)


def observations(queue, exposure, directions, stock, recovery, legacy):
    pending = queue.sum(dim=3) if legacy else queue[:, :, :, 0]
    ready = available(stock, recovery)
    count = len(stock)
    base = torch.zeros(count, PPO_INPUTS, device=stock.device)
    base[:, :6] = pending.flatten(1) / 5
    base[:, 6] = 1 / 8
    base[:, 7] = stock / 19
    base[:, 8] = ready[:, 1] / 4
    base[:, 9] = 1
    base[:, 11:14] = exposure / 4
    base[:, 14:] = F.one_hot(directions, 8).flatten(1)
    if not legacy:
        bins = torch.stack((recovery[:, :, :2].sum(dim=2), recovery[:, :, 2:4].sum(dim=2),
                            recovery[:, :, 4:6].sum(dim=2), torch.zeros_like(recovery[:, :, 0]),
                            torch.zeros_like(stock[:, None]).expand(-1, 2),
                            torch.zeros_like(stock[:, None]).expand(-1, 2)), dim=2)
        base = torch.cat((base, queue.flatten(1) / 5, bins.flatten(1) / 3), dim=1)
    caps = ready.clone()
    caps[:, 0].clamp_max_(4)
    return base, caps


@torch.no_grad()
def simulate(policy, data, greedy=False, legacy=False):
    queue, exposure, directions = data
    count = len(exposure)
    device = exposure.device
    stock = torch.full((count,), 13, device=device, dtype=torch.long)
    recovery = torch.zeros(count, 2, 6, device=device, dtype=torch.long)
    records, costs, expenditure = [], [], []
    for frame in queue:
        states, caps = observations(frame, exposure, directions, stock, recovery, legacy)
        picks, log_probs, _, values = policy(states, caps, greedy=greedy)
        intercept, fighter, support = policy.patterns[picks].unbind(dim=1)
        air, ground = frame[:, :, :, 0].long().unbind(dim=1)
        fighters_used = torch.minimum(air, fighter)
        interceptors_used = torch.minimum(air - fighters_used, intercept)
        support_used = torch.minimum(ground, support)
        loss = ((air - fighters_used - interceptors_used) * 2 * exposure +
                2 * (ground - support_used)).sum(dim=1)
        spent = interceptors_used.sum(dim=1)
        stock -= spent
        # Slots count down toward the next contact. A resource returns exactly at +6.
        recovery = torch.cat((torch.zeros_like(recovery[:, :, :1]), recovery[:, :, 2:],
                              torch.stack((fighters_used.sum(1), support_used.sum(1)), dim=1)[:, :, None]), dim=2)
        costs.append(loss)
        expenditure.append(spent)
        if not greedy:
            records.append((states, caps, picks, log_probs, values, -(loss + .35 * spent) / 10,
                            (air.sum(1) + ground.sum(1)) > 0))
    if greedy:
        return torch.stack(costs).sum(0).float().mean().item(), torch.stack(expenditure).sum(0).float().mean().item()

    states, caps, picks, logs, values, rewards, contact = map(torch.stack, zip(*records))
    advantages = torch.empty_like(values)
    next_value = torch.zeros_like(values[0])
    advantage = torch.zeros_like(next_value)
    for i in reversed(range(HORIZON)):
        advantage = rewards[i] + .99 * next_value - values[i] + .99 * .95 * advantage
        advantages[i] = advantage
        next_value = values[i]
    targets = (advantages + values)[contact]
    advantages = advantages[contact]
    advantages = (advantages - advantages.mean()) / advantages.std().clamp_min(1e-8)
    return states[contact], caps[contact], picks[contact], logs[contact], advantages, targets


def initial_policy(device, baseline_path, live):
    model = JointPolicy(LIVE_INPUTS if live else PPO_INPUTS).to(device)
    with np.load(baseline_path, allow_pickle=False) as weights, torch.no_grad():
        for name, layer in model.named_children():
            key = name + "_w"
            if key not in weights:
                continue
            w = torch.as_tensor(weights[key].T, device=device)
            layer.weight.zero_()
            layer.weight[:, :w.shape[1]].copy_(w)
            layer.bias.copy_(torch.as_tensor(weights[name + "_b"], device=device))
    return model


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--device", default="cuda")
    parser.add_argument("--updates", type=int, default=120)
    parser.add_argument("--episodes", type=int, default=384)
    parser.add_argument("--baseline", type=Path, default=Path("artifacts/sovereign-ppo-directional.npz"))
    parser.add_argument("--output", type=Path, default=Path("artifacts/sovereign-ppo-live.npz"))
    args = parser.parse_args()
    device = torch.device(args.device)
    if device.type == "cpu":
        torch.set_num_threads(1)
    torch.manual_seed(4242)
    hardware = torch.cuda.get_device_name(device) if device.type == "cuda" else "CPU"
    print(f"Training on {hardware}", flush=True)
    started = perf_counter()
    baseline = initial_policy(device, args.baseline, False)
    policy = initial_policy(device, args.baseline, True)
    optimizer = torch.optim.Adam(policy.parameters(), lr=2e-4)
    validation = schedules(81, 768, device)
    held_out = schedules(117, 1024, device)
    baseline_test = simulate(baseline, held_out, True, True)
    best = float("inf")
    steps = 0
    trace = []
    for iteration in range(1, args.updates + 1):
        rollout = simulate(policy, schedules(1000 + iteration, args.episodes, device))
        update(policy, optimizer, rollout, batch_size=1024)
        steps += len(rollout[0])
        if iteration == 1 or iteration % 10 == 0 or iteration == args.updates:
            loss, spent = simulate(policy, validation, True)
            trace.append((iteration, steps, loss, spent))
            print(f"Update {iteration:3} / {args.updates} | {steps:,} contacts | validation {loss:.2f} disruption, {spent:.2f} stock used", flush=True)
            if loss + .35 * spent < best:
                best = loss + .35 * spent
                best_weights = policy.actor_weights()
                best_step = steps

    chosen = JointPolicy(LIVE_INPUTS).to(device)
    with torch.no_grad():
        for name, layer in chosen.named_children():
            if name+"_w" in best_weights:
                layer.weight.copy_(torch.as_tensor(best_weights[name+"_w"].T, device=device))
                layer.bias.copy_(torch.as_tensor(best_weights[name+"_b"], device=device))
    live_test = simulate(chosen, held_out, True)
    print(f"Held out (1024 episodes), old vs live disruption: {baseline_test[0]:.2f} vs {live_test[0]:.2f}", flush=True)
    print(f"Held out stock used: {baseline_test[1]:.2f} vs {live_test[1]:.2f}", flush=True)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(args.output, **best_weights, gpu=hardware, training_steps=steps,
                        checkpoint_steps=best_step, validation_trace=np.asarray(trace),
                        baseline_test=baseline_test, live_test=live_test, test_episodes=1024,
                        elapsed_seconds=perf_counter()-started)
    print(f"Saved {args.output}", flush=True)


if __name__ == "__main__":
    main()
