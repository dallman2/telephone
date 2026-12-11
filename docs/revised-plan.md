# Visualizer LLM controller: revised plan

Dec 10, 2026 · @Robert

## Summary

A small looped language model (Ouro-1.4B, about 1.5 GB) runs on the M3 Max and turns English commands into control frames for the visualizer in about 1–1.5 s. It runs only in the GPU time the renderer leaves free each frame.

The design rests on three splits:

- **Validity lives in the bridge.** A local daemon owns HTTP, JSON, float scaling and a live scene graph. It masks the model's output at each step, so every emitted frame is syntactically valid and names real nodes.
- **Manipulation lives in the loops.** The model's recurrent depth goes to binding, comparison and value choice. Vocabulary comes from paraphrase-heavy fine-tuning, not from model size.
- **The renderer owns the GPU.** Inference runs in small chunks inside each frame's slack. It can pause between loops and resume, or commit early when time is short, because every loop boundary yields a usable token.

This plan revises the original blueprint (visualization\_engine\_looped\_llm\_controller\_architecture\_plan.md). The last section lists what was dropped or deferred, and why.

## Goals and constraints

When goals conflict, the higher one wins.

| Priority | Goal | What it means in practice |
| --- | --- | --- |
| 1 | Never drop a visualizer frame | Inference only uses GPU time left over after rendering, and yields when there is none |
| 2 | Small resident footprint | Prefer more compute per stored byte over more parameters. No large MoE models. Target ceiling still to confirm (see open questions) |
| 3 | Valid and correct commands | The mask guarantees validity. The golden test suite measures correctness |
| 4 | Human-paced latency | 1–1.5 s from command to state change is acceptable. Speed beyond that is not worth extra footprint |

**Hardware.** The M3 Max MacBook Pro (64 GB unified memory) is both the training and the inference target. It also renders the visualizer, so the model shares its GPU and memory bandwidth. The RX 6900 XT box is out of scope.

**Non-goals.**

- Per-frame control by the model. Continuous motion is handled by bridge-side ramps (see the protocol section).
- Long session memory in the model's context. The bridge's scene graph holds state.

## System architecture

Each part has one job. The model interprets English, the bridge enforces validity and talks to the engine, the scheduler decides when the model may use the GPU, and the visualizer renders first.

&#91;embedded content: system architecture · 5 parts\]

The model never touches HTTP or JSON, and it runs only when the scheduler has a slack window from the visualizer.

## Wire protocol and masking

The model emits flat frames of special tokens, about 10–20 per command, chained with `<NEXT>` and closed with `<CALL>`. It never sees URLs, JSON, IDs or decimal numbers.

| Opcode | Frame | Bridge action |
| --- | --- | --- |
| Read state | `<GET> <TYPE> <IDX> [<PARAM_GROUP>]` | `GET /nodes/{id}`, then injects an `<OBS>` block |
| Read defaults | `<GET> <DEFAULTS> <TYPE> [<PARAM_GROUP>]` | Served from the bridge's schema cache |
| Set parameter | `<PATCH> <TARGET> <PARAM> <V_xxx>` | `PATCH /nodes/{id}/params` |
| Ramp parameter | `<RAMP> <TARGET> <PARAM> <V_xxx> <DUR_xxx>` | Bridge interpolates toward the value every frame for the duration |
| Create or splice | `<CREATE> <TYPE> [<BETWEEN> <SRC> <DST>]` | `POST /nodes`, rewiring edges atomically for `<BETWEEN>` |
| Delete node | `<DELETE> <TYPE> <IDX>` | `DELETE /nodes/{id}` |
| Connect / disconnect | `<LINK> …` / `<UNLINK> <SRC> <DST>` | `POST /edges` / `DELETE /edges/…` |
| Abort | `<ABORT> <ERR_CODE>` | No-op; rolls back the turn |

`<LAST>` refers to the node created earlier in the same batch, so create-then-configure needs one turn.

**Values.** 101 tokens, `<V_000>` to `<V_100>`, cover each parameter's normalized range. Their embeddings start on an ordered ramp so the ordering exists before training. The bridge maps them to engine floats, including log and wrap-around curves. Colours are open: either per-channel parameters or a single colour parameter with hue/saturation/lightness sub-values. A plain-text form (`patch pal 3 darks.r 30`) is a fallback to test if special tokens train poorly.

**Ramps.** `<RAMP>` keeps the model out of any per-frame loop. "Pull bloom down over the next 8 bars" becomes one frame; the bridge then writes intermediate values every frame. Duration units (seconds, beats or bars) are an open question.

**Masking.** At every step the bridge masks out illegal tokens using its live scene graph:

- after a node type, only indexes that exist;
- after `<BETWEEN> <SRC>`, only nodes directly downstream of the source;
- after `<LINK> <SRC>`, no upstream ancestors and no incompatible ports;
- after a target node, only that node type's parameters.

The mask guarantees validity, not correctness. The model can still pick the wrong palette.

**Token savings.**

- *Jump-forward decoding:* when the mask leaves exactly one legal token, the bridge appends it without running the model.
- *Pre-injected observations:* when the bridge can tell which nodes a command names, it injects their current values up front and skips the `<GET>` turn. Worth testing against the two-turn pattern.

**Parallel candidates.** Generating is limited by memory bandwidth, so 4–8 candidate frames cost about the same time as one. The bridge takes the majority action and the median of each value token. This also handles relative commands that have no single right value.

## Model choice and compute profile

Ouro-1.4B at 8-bit is the lead candidate, tested against dense models of similar footprint. With a 1–1.5 s budget, memory bandwidth is not the binding constraint; footprint is. A looped model spends extra compute per stored byte, which is the resource the Mac has to spare.

| Candidate | Role | Weights in memory | Weights read per token | Why it is in the test |
| --- | --- | --- | --- | --- |
| Ouro-1.4B, 8-bit, R=4 | Lead | \~1.5 GB | \~5.6 GB | Most compute per stored byte; every loop gives a usable token |
| Ouro-2.6B, 4-bit, R=4 | Conditional | \~1.5 GB | \~5.2 GB | Only if 4-bit survives the quantization test |
| Dense \~1.7B, 8-bit | Control | \~1.8 GB | \~1.8 GB | Same footprint, mature tooling |
| Dense \~4B, 4-bit | Control | \~2.3 GB | \~2.3 GB | More stored knowledge per byte at some quantization cost |

MoE models are excluded: their footprint is their total parameter count, and a narrow task leaves most experts idle.

**Cost estimates** (bandwidth floors at \~400 GB/s, not measured):

- One Ouro-1.4B loop over all layers: \~1.4 GB read, about 4–7 ms in practice.
- One layer: about 0.2–0.3 ms.
- A full 4-loop token: 14 ms floor, about 20–25 ms in practice if run without pauses.

**What looping does not add.** Loops add compute, not storage. Perceptual vocabulary ("moody", "bleed", "cinematic") is stored knowledge and is the thin spot of a 1.4B model. It is covered by paraphrase-heavy training data (see the data section). A bridge-side synonym table is a fallback if evals show vocabulary misses.

## Cooperative GPU scheduling

Inference runs as low-priority work in each frame's slack, in chunks of one loop or a few layers. At about one loop per 60 fps frame, a 4-loop token takes \~67 ms and a 20-token command \~1.3 s. Forced tokens and early commits bring that down.

&#91;embedded content: one token across four frames · illustrative\]

Render always goes first. A heavy frame leaves no slack, so the half-finished token waits; it commits once the masked distribution is confident.

**Pause and resume.** Between loops, a half-finished token's state is one hidden vector (\~4 KB) plus the KV-cache entries already written, all in GPU memory. Pausing means not submitting the next chunk; resuming gives a bit-identical result. The model's forward pass is written as a resumable step:

```python
def token_steps(model, h, cache, pos):
    for k in range(R):                          # loops
        for j, layer in enumerate(model.layers):
            h = layer(h, cache[k][j], pos)
        mx.eval(h)                               # run this loop on the GPU
        yield k, model.lm_head(model.norm(h))    # logits at this depth

for k, logits in token_steps(model, h, cache, pos):
    if confident_under_mask(logits) or k == R - 1:
        break                                    # commit the token
    wait_for_frame_slack()                       # resume after the next frame
```

**The submission rule.** Once work is on the GPU it cannot reliably be pulled back, and macOS offers little control over GPU priority between processes. So a chunk is submitted only right after the visualizer signals "frame submitted, X ms of slack", and only if its measured cost fits in X.

**Two dials for heavy frames.** Both degrade gracefully:

| Dial | Spare GPU time | Heavy render load |
| --- | --- | --- |
| Depth: loops per token | All 4 loops | Commit after loop 1–2 when the masked distribution is confident |
| Width: parallel candidates | 8 candidates, vote | 1–2 candidates |

**What the visualizer must provide.** A per-frame signal over IPC: frame submitted, and the expected slack before the next frame. Without it the scheduler guesses.

## Training plan

Training is a LoRA fine-tune in MLX at a fixed R=4, with a loss at every loop depth so each depth produces good tokens. A learned exit gate is deferred: the scheduler decides when to stop.

**Stack.** An MLX port of Ouro, reusing the same layers inside a loop. The port is also the inference runtime, so training and serving share one model definition. Its first check is logit parity with the reference implementation. If MLX proves blocked, PyTorch on Metal (MPS) with the pinned `transformers` version is the fallback.

**Loss.** The sum of next-token losses at each loop depth, equally weighted:

```latex
\mathcal{L} = \frac{1}{R} \sum_{t=1}^{R} \mathcal{L}^{(t)}
```

The scheduler cuts tokens off at different depths, so loops 1–3 must produce valid predictions, not just loop 4. Loss is masked on user prompts and bridge-injected `<OBS>` tokens.

**What gets trained.**

- LoRA (rank 16–32) on all attention and MLP projections.
- The token-embedding and output layers, fully, for the new special tokens.
- New token embeddings start from the mean embedding of a short description (for `<BLOOM>`: "bloom glow halo highlight light bleed"). Value tokens start on an ordered ramp.

**Run time.** Expect overnight runs. A rough estimate for 20k traces × \~200 tokens × 3 epochs is 10+ hours on the M3 Max, since each token costs about as much as a dense \~5.6B model. Renting a cloud GPU for a few dollars per run is the fallback if iteration is too slow.

**After training.** Quantize to 8-bit and 4-bit, and run the golden suite at each loop depth for both.

## Data factory and semantic grounding

A single `ontology.yaml` drives a frontier API model to generate 10,000–20,000 multi-turn traces. Every trace is executed against the mock engine before it is kept. Expected API cost is $20–75.

**Trace mix.**

- Oblique paraphrases: 15–30 per parameter, without naming the parameter. This is the main source of perceptual vocabulary.
- Minimal pairs: "glow dimmer" → intensity, "glow tighter" → radius, "glow hits fewer areas" → raise threshold.
- Relative and comparative commands over observed values.
- Coupled multi-parameter changes and graph idioms ("swap blur 2 for glow" creates before it deletes).
- Ramps with durations.
- Contradictions and impossible requests that should end in `<ABORT>`.
- About 10% question-and-answer pairs linking special tokens to plain-English explanations.
- 20–30% general English replay to prevent language drift.

**Where node knowledge lives.**

| Tier | Where | Contents |
| --- | --- | --- |
| Core ontology | Model weights | Stable node types, parameter behaviour, synonyms, common idioms |
| New or experimental nodes | Cached system prompt | Nodes not yet retrained on, user aliases |
| Rare plugins | Fetched on demand | A short spec card injected via `<GET> <MAN> <TYPE>` |

**Evaluation.** A golden suite of 100+ commands, written by hand in the user's own phrasing, not generated. Relative commands are scored against an acceptable value range, not one exact value. Phrasing in generated traces is audited for variety against the golden suite.

**Synonym table (fallback).** The paraphrase set can be exported as a word-to-parameter lookup that the bridge runs on the CPU, at kilobyte size. It is built only if evals show vocabulary misses.

## Derisking experiments

Seven experiments run before the full build, in this order. Experiments 1–5 need no fine-tuning. The pass bars are proposals, to be tightened once the first measurements exist.

| # | Experiment | Question it answers | Proposed pass bar | If it fails |
| --- | --- | --- | --- | --- |
| 1 | Few-shot frontier model drives the bridge on 50 real commands | Is the protocol expressive and learnable? | >90% correct frames | Revise the protocol before any data generation |
| 2 | Instrument the visualizer's GPU time per frame across typical scenes | How much slack is there? | Slack fits at least one Ouro loop at the target frame rate | Chunk by layers instead of loops; consider CPU inference |
| 3 | Port Ouro-1.4B to MLX; time each layer, loop and token, plus sync overhead | Does the runtime give loop-level control at acceptable cost? Is KV-cache handling across loops understood? | Logit parity with the reference; per-sync overhead well under the chunk cost | PyTorch on Metal (MPS) fallback |
| 4 | Base Ouro, few-shot plus mask, on the golden suite, scoring each loop depth | Does the anytime approach work? | Useful accuracy by loop 2 | Commit only at loop 4 and accept longer latency |
| 5 | Toy scheduler running inference while the visualizer renders | Does cooperative scheduling hold the frame rate? | Zero dropped frames over a long session | Smaller chunks, a lower width dial, or CPU fallback |
| 6 | LoRA on Ouro and both dense controls with the same traces | Does looping beat dense at the same footprint? | Ouro wins on the relative-reasoning commands | Switch to the better dense control; the rest of the plan is unchanged |
| 7 | Golden suite at 8-bit vs 4-bit, at each loop depth | Is the looped model quantization-sensitive? | 4-bit within a few points of 8-bit | Stay at 8-bit; drop Ouro-2.6B |

Experiment 4 matters most. If early loops are useless, the scheduler can still defer work but cannot shrink it.

## Roadmap

Five phases with two decision gates: one after derisking, one after the model comparison.

&#91;embedded content: roadmap · 5 phases, 2 gates\]

If Gate A fails on model quality, the plan continues with the dense control. If it fails on frame drops, the scheduler is redesigned before any training. Effort estimates are redone after Phase 0, once real per-loop costs and render slack are measured.

## Risks, open questions and dropped decisions

The top risk is GPU contention with the visualizer; the model and protocol risks each have a working fallback.

**Risks.**

| Risk | Impact | Mitigation | Tested by |
| --- | --- | --- | --- |
| Inference work delays a frame | Visible stutter, violating priority 1 | Submit only into measured slack; small chunks; CPU fallback | Experiments 2, 5 |
| Early loops give poor tokens | No shrink-to-fit; latency at heavy load grows | Per-loop loss in training; accept defer-only scheduling | Experiment 4 |
| Ouro porting or tooling gaps on Apple silicon | Delays; possible switch of runtime | MLX port with parity check; MPS fallback; dense control as an exit | Experiment 3 |
| Looped model loses more to 4-bit | Larger footprint than hoped | Stay at 8-bit (\~1.5 GB) | Experiment 7 |
| Looping does not beat dense at equal footprint | Ouro's extra complexity not justified | Switch to the dense control; protocol, bridge, data and scheduler are unchanged | Experiment 6 |
| Vocabulary misses on artistic language | Wrong parameter chosen | More paraphrase data; synonym table fallback | Golden suite |
| Training data does not match how commands are actually phrased | High synthetic pass rate, poor real use | Golden suite written by hand; phrasing audits | Golden suite |

**Open questions.**

- [ ] What is the footprint ceiling: 1.5 GB, 2 GB or another number?
- [ ] What frame rate does the visualizer target, and what is its typical GPU time per frame?
- [ ] Can the visualizer emit a per-frame "submitted, X ms slack" signal, and over what IPC?
- [ ] Ramp duration units: seconds, beats or bars? Is there a tempo clock to sync to?
- [ ] How does Ouro's reference code store the KV cache across loops: per loop, or shared?
- [ ] Colour parameters: per channel, or one colour parameter with sub-values?
- [ ] Confirm Ouro's licence allows this use.

**Dropped or deferred from the original blueprint.**

| Item | Status | Reason |
| --- | --- | --- |
| Serving on the RX 6900 XT | Dropped | The Mac is the target |
| vLLM on ROCm | Dropped | Follows from the above; RDNA2 is not officially supported |
| Learned exit gate with KL regularization | Deferred | The scheduler decides when to stop; per-loop loss is enough to make every depth usable |
| Sub-500 ms latency target | Replaced | 1–1.5 s is acceptable; footprint and frame safety matter more |
| Embedding-based synonym hints in the bridge | Dropped | No good source of embeddings without adding a model; paraphrase training covers vocabulary |
| MoE models | Excluded | Footprint equals total parameters |
| 1–3 hour training runs | Corrected | A 4-loop model costs about as much per token as a dense \~5.6B model; expect overnight runs |
