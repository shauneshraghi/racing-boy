---
name: drift-tune
description: Playtest and tune Racing Boy's drift handling with a bot that drifts every bend of a world's tracks. Use when drifting feels too twitchy, too loose, turns too hard or too little, can't hold a line through a bend, or after changing drift, hop or steering constants, grip, track shapes or car stats.
---

# Drift tune

The drift's feel is numbers in the tuning block at the top of `js/logic.js` (`DRIFT_TURN`, `DRIFT_WIDE`, `DRIFT_FLIP`, `HOP_STEER`, `HOP_T`, `DRIFT_SLIDE`, `DRIFT_CHARGE_WIDE`, `DRIFT_TIERS`, `DRIFT_BOOST`) read against the bends the tracks actually have. Tune against the lab, not by feel alone: the lab shows *why* a drift misbehaves.

## Steps

1. **Baseline.** From the repo root run `node .claude/skills/drift-tune/drift-lab.mjs` in each `--mode`: `stick` (analog, the phone), `keys` (−1/0/+1 eased, the desktop) and `hands` (stick let go once drifting). `--world 2` (or `--world desert`) runs Sunbaked Canyon instead of world 1, `--tracks a,b` picks tracks, and `--up N` puts every upgrade at level N (use `--up 2` for the desert: that is the car its entry gate expects). Every run also holds one drift through each S-bend (see Reading the lab). Done when you can name the failing column for the complaint.
2. **Sweep.** Try candidate values without editing files: `--set DRIFT_TURN=0.38,DRIFT_WIDE=0.02` (any `var` in the tuning block; quote arrays: `--set 'DRIFT_TIERS=[0.6,1.3,2.1]'`). Grep a sweep to `lap clean|yaw at|TOO|too wide|^ALL|^S-B`. Done when a candidate meets every target below for `pip` in `stick` and `keys` mode.
3. **Every starter car.** Rerun the chosen values with `--car` for `pip rumble hopper comet clover`. Low-grip fast cars (`comet`) drift wider and can miss the creek hairpin; note it rather than tune it away (it is the car's "a bit slippery" identity) unless it hits walls on most bends.
4. **Every world.** Rerun the chosen values with `--world 2 --up 2`; the same targets apply there.
5. **Commit the numbers, test first.** Move the drift-arc bounds in `tests/logic.test.mjs` ("a stock-car drift arc fits the world-1 bends") to the new target and watch it go red, then edit the tuning block. Run `node --test tests/*.test.mjs`: the world-1 race-time and win checks must still pass. Bump every `?v=N` in `index.html`.
6. **Hand it to the player.** Serve (`npm run serve`) and give the user `http://localhost:8766/?race=meadow&dev=1&fresh=1&nosplash=1`; in a cloud session, push to `main` and give the GitHub Pages link with the same query instead. Feel is the user's call; ask which bend felt wrong and feed that bend's row back into step 2.

## Reading the lab

Per track it prints a clean (no-drift) and a drifting lap time, the drift's yaw envelope at top speed (stick fully against / neutral / fully into, as rad/s and turn radius in cells), and one row per bend (runs of curvature tighter than radius 40 that turn at least 35°):

- `need` is the yaw a bend asks for at top speed (mean curvature × speed). `fit` places it in the envelope; `TOO TIGHT` means even full counter-steer turns harder than the bend, so the car is driven into the inside wall.
- `stick` is the bot's mean stick relative to the drift (+1 into, −1 against); `against`/`into` are the shares of drift time pinned at full lock. Pinned against = the drift turns too hard; pinned into = too wide.
- `max|d|/hw` over 1 means it left the road; `off s` and `wall` (steps near the wall) say how badly.
- The `ALL` line totals it.
- `S-bend` rows hold one drift through each pair of consecutive opposite bends less than `--sgap` cells apart (default 100), as a player linking an S-bend would: the bot hops before the first bend and never lets go, so for the second bend it holds full counter-steer until the drift flips (`DRIFT_FLIP`). `wall`, `max|d|/hw` and `off s` as above, `flips` how often the drift flipped, `tier` the charge it carried. `drift died in a wall` (a wall slowed it below `DRIFT_MIN_V`) is a fail; `a jump ended the drift` means a ramp or crest in between lifted the car, so that pair can't be held through (not a fail). The `S-BENDS` line totals it.

Targets for world 1 with the stock car, and for world 2 with every upgrade at level 2:

- no `TOO TIGHT` and no `too wide` bends; `wall` 0
- `S-BENDS`: no pair hits a wall; every pair not ended by a jump flips once
- `ALL` mean stick between −0.25 and +0.1 (neutral about the typical bend, a little wide of it for human margin), pinned against under 25%, pinned into under 10% (some pinning at bend shoulders is normal: the bot drifts from just before the bend starts)
- `hands` mode is a sanity read, not a target: no single neutral fits bends that need 0.33 to 0.65 rad/s, so a hands-off drift always leaves some bends. Use it to see which side it misses on.
- the tightest hairpins (creek, radius ~5; mesa's switchbacks, radius ~6) may be `too wide` at full-in if it stays on the road; a player lets go and steers there
- drifting lap a little faster than clean on every track (the boost pays for the drift), by seconds, not tens of seconds

## Gotchas

- The bot is ideal: it inverts the drift turn model and steers by pure pursuit. A lab pass means the drift *can* follow the bends; a human still needs margin, so prefer neutral slightly wider than the typical bend.
- `DRIFT_WIDE` 0 makes full counter-steer hold a straight line, so a player can always widen a drift enough and the bends sit around neutral. A drift always turns its own way otherwise; the only way to the other side is the flip. Keep `DRIFT_FLIP` at 0.7 s or more: at 0.3–0.6 s a key player pulsing against a drift flips it by accident (the flip test in `tests/logic.test.mjs` pulses 0.5 s on, 0.1 s off).
- Steering during the hop turns the car at `HOP_STEER` × grip. At full grip a 0.22 s hop turns ~30° before the drift starts, which no counter-steer can undo (a drift always turns its own way). Check this first when drifts dive inward.
- The drift yaw scales with `grip`, so Tires upgrades tighten every drift (+4.5% per level).
- If the bot gets stuck in a wall the lap time balloons and `off s` counts the whole stall; read the first bad bend, not the totals.
