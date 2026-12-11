# telephone

Local natural-language controller for the node-based visualizer: a small language model turns English
commands into validated control changes, running as a guest alongside the visualizer and audio software.

- `docs/revised-plan.md` — the current plan (exported from the live doc)
- `docs/original-plan.md` — the original looped-LM blueprint, kept for reference
- `exp1_language/` — experiment 1: frontier model drives a mock bridge, text language vs special tokens
- `audio_bounds/` — real-time audio deadline probe and load generator, for the audio-dropout budget
