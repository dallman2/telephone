# Visualization Engine Looped-LLM Network Controller
**Architectural Blueprint & Implementation Plan**

---

## 1. Executive Summary & Design Philosophy

This document specifies the architecture and implementation plan for a local, low-latency, natural-language network controller for a node-based visualization engine operating over HTTP. The system translates semantically rich, optionally relative English commands—such as *"change the palette 3 node to bring dark regions more towards red, but not as red as the settings of the palette 5 node"*—into deterministic, graph-valid HTTP state mutations in under 500 ms.

### Core Architectural Thesis
Rather than forcing a small language model to emit verbose JSON, perform floating-point arithmetic, or track unbounded session state purely inside its weights, the system splits labor cleanly across three boundaries:

1. **Latent Semantic & Relational Compute (Looped LLM):** A small, fluent looped Transformer (**ByteDance Ouro-1.4B or Ouro-2.6B**, $R=4$ recurrent loops) handles messy English parsing, perceptual-to-parameter mapping, comparative role-binding, and ordinal reasoning over normalized value tokens.
2. **Protocol & Graph Invariants (Controller Bridge):** A lightweight local daemon translates between a compact special-token wire protocol and the visualization engine's HTTP/JSON surface. It maintains a live mirror of the scene graph and enforces an **$O(1)$ Attributed DFA logit mask** before Softmax, making invalid syntax, nonexistent node IDs, or illegal graph splices mathematically impossible.
3. **Horizontal + Vertical Compute:** Fixed-cap vertical looping ($R \le 4$) provides deep local reasoning per token without ballooning parameter count, while autoregressive multi-turn emission (`<GET>` $\rightarrow$ `<OBS>` $\rightarrow$ `<PATCH>`) and the bridge's live symbol table handle arbitrary-length sessions.

---

## 2. System Topology

```text
[User English Command]
         │
         ▼
┌────────────────────────────────────────────────────────────────┐
│  Layer 1: Looped LLM + O(1) Attributed DFA Logit Mask          │
│  • Model: ByteDance/Ouro-1.4B or Ouro-2.6B (Q8 / BF16)         │
│  • Input: Cached topology header + English command + <OBS>     │
│  • Output: Strictly masked special-token control frames        │
└───────────────────────────────┬────────────────────────────────┘
                                │ Token IDs (<GET>, <PATCH>, <CREATE>, <OBS>)
                                ▼
┌────────────────────────────────────────────────────────────────┐
│  Layer 2: The Controller Bridge (Local Daemon: Rust or Python) │
│  • Token Frame ◄──► HTTP/JSON Codec                            │
│  • Engine Float ◄──► Single-Token Value Scaler (<V_000>..<V_100>)
│  • Live Scene Symbol Table (nodes, edges, ports, aliases)      │
│  • Dynamic DFA Logit Mask Generator                            │
│  • HTTP/2 Keep-Alive Pool + Clamping + Undo/Rollback Stack     │
└───────────────────────────────┬────────────────────────────────┘
                                │ Standard HTTP (GET / POST / PATCH / DELETE)
                                ▼
┌────────────────────────────────────────────────────────────────┐
│  Layer 3: Visualization Engine HTTP Surface                    │
└────────────────────────────────────────────────────────────────┘
```

### Division of Responsibilities

| Responsibility | Looped LLM | Controller Bridge |
| :--- | :--- | :--- |
| **English parsing & perceptual mapping** | Maps artistic phrasing, slang, and relative qualifiers to canonical node/parameter tokens | — |
| **Relative numeric judgment** | Compares normalized `<V_xxx>` values from `<OBS>` and selects target values or `<ABORT>` | — |
| **HTTP mechanics & JSON** | Never sees URLs, headers, UUIDs, or JSON syntax | Executes concurrent `GET`/`POST`/`PATCH`/`DELETE` calls over a persistent pool |
| **Float scaling & precision** | Never parses or emits ASCII decimals | Maps engine floats (linear/log curves) to/from `<V_000>`…`<V_100>` |
| **Syntax & topology safety** | — | Masks illegal transitions, nonexistent IDs, and invalid `<BETWEEN>` targets before Softmax |
| **Reversibility & safety** | — | Clamps out-of-range writes and records pre-patch snapshots for instant undo |

---

## 3. Wire Protocol & Attributed DFA Specification

### 3.1 Minimal Full-Control Opcode Surface
All parameter updates and live graph mutations are expressed through **seven flat opcodes**, keeping the protocol strictly within a General DFA (no recursive nesting or CFG stack overhead):

| Opcode | Flat Token Frame | Bridge HTTP Translation |
| :--- | :--- | :--- |
| **Read State** | `<GET> <TYPE> <IDX> [<PARAM_GROUP>]` | `GET /nodes/{id}` (injects normalized `<OBS>`) |
| **Read Defaults** | `<GET> <DEFAULTS> <TYPE> [<PARAM_GROUP>]` | Served in 0 ms from bridge's local schema cache |
| **Update Param** | `<PATCH> <TARGET> <PARAM> <V_xxx>` | `PATCH /nodes/{id}/params` |
| **Spawn / Splice** | `<CREATE> <TYPE> [<BETWEEN> <SRC> <DST>]` | `POST /nodes` (+ atomic edge rewire if `<BETWEEN>`) |
| **Remove Node** | `<DELETE> <TYPE> <IDX>` | `DELETE /nodes/{id}` |
| **Connect Edge** | `<LINK> <SRC> [<OUT_PORT>] <DST> [<IN_PORT>]` | `POST /edges` |
| **Disconnect** | `<UNLINK> <SRC> <DST>` | `DELETE /edges/{src}/{dst}` |
| **Safe Abort** | `<ABORT> <ERR_CODE>` | No-op + rollback any uncommitted turn state |

* **Chaining & Execution:** Multiple frames in a single turn are joined with `<NEXT>` and terminated with `<CALL>`.
* **Ephemeral Creation Handle (`<LAST>`):** Resolves inside the bridge to the engine ID returned by the preceding `<CREATE>` in the same batch, enabling atomic create-and-patch without an extra round-trip.

### 3.2 Quantized Value Buckets (`<V_000>` – `<V_100>`)
Instead of ASCII numbers, the tokenizer includes 101 dedicated value tokens (`<V_000>` through `<V_100>`) representing 0%–100% normalized parameter range.
* **Geometric Initialization:** Before fine-tuning, initialize `<V_000>`…`<V_100>` in `embed_tokens` and `lm_head` along a smooth linear interpolation (or sinusoidal ramp) between two orthogonal vectors so strict ordinal ordering (`<V_018> < <V_030> < <V_042>`) exists from step zero.

### 3.3 Canonical Execution Patterns

#### Pattern A: Relative Parameter Update (2-Turn Read-Observe-Write)
*Command:* *"Change palette 3 to bring dark regions more towards red, not as red as palette 5."*
```text
Turn 1 (Model):  <GET> <PALETTE> <IDX_3> <DARKS> <NEXT> <GET> <PALETTE> <IDX_5> <DARKS> <CALL>
Bridge (Inject): <OBS> <PALETTE> <IDX_3> <DARKS> <R> <V_018> <G> <V_012> <B> <V_015>
                 <SEP> <PALETTE> <IDX_5> <DARKS> <R> <V_042> <G> <V_010> <B> <V_011> </OBS>
Turn 2 (Model):  <PATCH> <PALETTE> <IDX_3> <DARKS_R> <V_030> <CALL>
```
*(If `palette 3` already had `<R> <V_055>`, Turn 2 emits `<ABORT> <ERR_BOUNDS> <CALL>`.)*

#### Pattern B: Single-Turn Create + Absolute Configure
*Command:* *"Drop a bloom node between shader 2 and output and set its intensity to 30%."*
```text
Turn 1 (Model):  <CREATE> <BLOOM> <BETWEEN> <SHADER> <IDX_2> <OUT> <IDX_0>
                 <NEXT> <PATCH> <LAST> <INTENSITY> <V_030> <CALL>
```

#### Pattern C: Read-First Create + Relative Configure (Zero Orphan Nodes)
*Command:* *"Splice a grade between palette 3 and output, darks warmer than default but below palette 5."*
```text
Turn 1 (Model):  <GET> <DEFAULTS> <GRADE> <DARKS> <NEXT> <GET> <PALETTE> <IDX_5> <DARKS> <CALL>
Bridge (Inject): <OBS> <DEFAULTS> <GRADE> <DARKS> <R> <V_020> ... <SEP> <PALETTE> <IDX_5> ... <R> <V_042> </OBS>
Turn 2 (Model):  <CREATE> <GRADE> <BETWEEN> <PALETTE> <IDX_3> <OUT> <IDX_0>
                 <NEXT> <PATCH> <LAST> <DARKS_R> <V_031> <CALL>
```

### 3.4 Dynamic Graph-Invariant Masking & Prefix Caching
* **Cached Topology Header:** A compact live header (`N:[cam:0,pal:3,pal:5,out:0] E:[0->3,3->0]`, ~30–120 tokens) sits right after the static system prompt. Pure `<PATCH>` commands never invalidate this KV cache; topology mutations only trigger a sub-10 ms delta prefill.
* **Live Attribute Masking:** At every decode step, the bridge's `LogitsProcessor` queries its live symbol table to zero out illegal logits before Softmax:
  * After `<TYPE>`, allow only `<IDX_k>` values that currently exist in the scene.
  * After `<CREATE> <TYPE> <BETWEEN> <SRC>`, allow only `<DST>` nodes directly connected downstream from `<SRC>`.
  * After `<LINK> <SRC>`, mask out `<SRC>` and all upstream ancestors (if the engine is a DAG) plus incompatible port types.
  * After `<TARGET>`, allow only `<PARAM>` tokens belonging to that node's type.

---

## 4. Semantic Grounding ("Baking the Manpage")

Documentation prose is **not** trained directly via next-token prediction. Instead, the engine's manpage is compiled into operational behavior across three tiers:

| Tier | Storage | What Belongs Here | Runtime Cost |
| :--- | :--- | :--- | :--- |
| **1. Core Ontology** | **Baked into weights** (Embeddings + LoRA) | Stable node types (30–150 nodes), parameter physics/polarity, perceptual synonyms, coupled presets, graph idioms | 0 extra prompt tokens |
| **2. Volatile / New Nodes** | **KV-cached system prefix** | Newly added or experimental nodes not yet retrained on, custom user aliases | Near-zero after Turn 1 |
| **3. Long-Tail Plugins** | **On-demand `<GET> <MAN> <TYPE>`** | Rarely used plugins; bridge injects a 30-token dense spec card into `<OBS>` on demand | 1 extra read hop when invoked |

### Weight-Baking Pipeline
1. **Semantic Embedding Anchoring:** Initialize each new node/parameter token row in `embed_tokens` and `lm_head` to the mean embedding of a short descriptive phrase in the base tokenizer (e.g., `<BLOOM>` $\leftarrow$ `"bloom glow halo highlight light bleed"`).
2. **Synthetic Trace Compilation:** Use a single source-of-truth `ontology.yaml` + a cheap frontier API model to generate **10,000–20,000 verified multi-turn traces** covering:
   * **Oblique perceptual paraphrases** (15–30x per parameter without naming the parameter).
   * **Minimal-pair contrastive sets** (e.g., *"glow dimmer"* $\rightarrow$ `<INTENSITY>`, *"glow tighter"* $\rightarrow$ `<RADIUS>`, *"glow hits fewer areas"* $\rightarrow$ raise `<THRESHOLD>`).
   * **Coupled multi-knob shifts & topology idioms** (*"swap blur 2 for glow"* $\rightarrow$ create before delete).
   * **Contradiction / `<ABORT>` traces** and invalid-intent rejections.
   * **Auxiliary Manpage QA (~10%)** linking special tokens to plain-English explanations.
   * **General English Replay (20%–30%)** (e.g., SmolTalk) to prevent language drift.

---

## 5. Model Selection, Hardware Allocation & Performance

### Hardware Split
* **Training Box — M3 Max MacBook Pro (64GB Unified Memory):** Runs BF16 LoRA fine-tuning effortlessly without hitting VRAM ceilings when $R=4$ loops unroll during backpropagation.
* **Always-On Inference Server — RX 6900 XT (16GB VRAM, Ubuntu/ROCm):** Hosts the quantized controller + HTTP bridge over local LAN (<2 ms overhead), keeping inference completely off the Mac's rendering GPU.

### Expected Latency Strata (Q8 Precision, Short Context <8k)
Assuming ~10–15 output tokens for a single-turn command and ~20 total output tokens across a two-turn read-then-write command (with KV prefix caching between turns):

| Model | Static Footprint (Q8) | Decode Speed (6900 XT / M3 Max) | 1-Turn Latency | 2-Turn Latency | Best Fit |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Ouro-1.4B** | ~1.5 GB | 65–135 t/s / 50–105 t/s | ~120–200 ms | ~220–320 ms | Semi-technical visual commands, snappiest feel |
| **Ouro-2.6B** | ~2.7 GB | 34–70 t/s / 27–55 t/s | ~200–350 ms | ~420–560 ms | Creative/idiomatic artistic direction & stronger numeric edge cases |

*(Note: Q8/FP8 is recommended over Q4 to avoid degrading sharp exit-gate thresholds and ordinal comparisons.)*

---

## 6. Training & Serving Stack

### Pinned Training Stack (M3 Max)
* **Dependencies:** PyTorch (MPS) + `transformers==4.54.1` (**must pin `<4.56.0`** for Ouro's `trust_remote_code` recurrent hooks) + `peft` + `accelerate`.
* **Adapters & Unfrozen Layers:** BF16 LoRA (`r=16–32`, `alpha=32–64`) on all attention/MLP projections (`q/k/v/o_proj`, `gate/up/down_proj`), plus `modules_to_save` for `embed_tokens`, `lm_head`, and the **exit-gate linear layer**.
* **Looped Loss Objective:** Preserve Ouro's expected per-loop loss with KL regularization against a uniform prior $\pi$ ($\beta \approx 0.15$) so the exit gate does not collapse onto a single loop depth:
  $$\mathcal{L}(\theta, \phi) = \sum_{t=1}^{R} p_\phi(t \mid x)\,\mathcal{L}_\theta^{(t)}(x) + \beta\,\text{KL}\!\left(p_\phi(\cdot \mid x)\,\|\,\pi(\cdot)\right)$$
* **Memory & Masking:** Enable gradient checkpointing at every loop boundary; mask loss (`-100`) on user prompts and bridge-injected `<OBS>` tokens.

### Serving Path
1. **Prototype (Recommended First):** Plain PyTorch + `transformers==4.54.1` + static KV cache + a ~100-line custom `LogitsProcessor` wrapped in FastAPI. Preserves Ouro's adaptive early exit and avoids ROCm/vLLM build friction.
2. **Production Optimization:** Pin `vllm==0.26.0` (`--trust-remote-code`, Automatic Prefix Caching) on the 6900 XT ROCm box with a custom `LogitsProcessor` for live graph masking.

---

## 7. Phased Implementation Plan & Budget

### Budget Summary
* **Hardware Spend:** **$0** (uses existing M3 Max + RX 6900 XT).
* **API Credits:** **$20–$75 total** (synthetic data generation + LLM-as-a-judge auditing).
* **Total Effort:** **~55–90 active engineering hours** (~3–4 weeks part-time for a 10–20 node MVP).

### Go / No-Go First Weekend Milestone (~10–12 hrs)
Before committing to the full build:
1. Author a **5-node vertical slice** (`Palette`, `Blur`, `Bloom`, `Mix`, `Output`) in `ontology.yaml`.
2. Build a ~200-line headless Python mock engine + basic HTTP bridge.
3. Verify `ByteDance/Ouro-1.4B` loads under `transformers==4.54.1` with a dummy `LogitsProcessor`.
4. Run a 20-minute overfit sanity test (500 traces, 3 epochs) confirming the looped-KL loss converges and custom tokens fire cleanly.

### Full Roadmap

| Phase | Deliverables | Effort | Key Exit Criteria |
| :--- | :--- | :--- | :--- |
| **Phase 0: Spec & Simulator** | `ontology.yaml` (Pydantic v2), token vocab compiler, DFA transition table, headless mock engine, 100 golden test commands | 8–12 hrs | All protocol invariants verified in unit tests |
| **Phase 1: Bridge & Masking** | HTTP bridge daemon, live scene symbol table, `<V_xxx>` float codec, dynamic `LogitsProcessor`, undo stack | 12–20 hrs | Validate protocol live against engine by temporarily pointing bridge at a few-shot frontier API model for 50 real commands |
| **Phase 2: Synthetic Data Factory** | Automated generator emitting 10k–20k simulator-verified traces + minimal pairs + contradictions + 25% English replay | 10–18 hrs | 100% of generated traces execute cleanly on the mock engine; phrasing audited for variety |
| **Phase 3: First LoRA Run** | Semantic embedding anchoring, custom looped-KL training script, 3-epoch BF16 run on M3 Max (~1–3 hrs) | 8–14 hrs | Exit-gate entropy stays healthy; >90% pass rate on golden eval suite |
| **Phase 4: Iteration & Deployment** | Error analysis on negations/coupled knobs, 2–3 data/train cycles, Q8 quantization, deploy on 6900 XT Ubuntu box | 15–25 hrs | >98% valid execution on golden suite; <500 ms end-to-end LAN latency |

---

## 8. Key Risks & Mitigations

* **ROCm / `vLLM` Yak-Shave on RDNA2 (`gfx1030`):** Do not start with vLLM. Ship and validate the full controller on plain PyTorch + `transformers==4.54.1` first; only migrate to `vllm==0.26.0` if you need extra throughput.
* **Protocol Regret Post-Training:** Always test the wire protocol live in Phase 1 using a few-shot prompted frontier model before spending time generating 15k traces or running LoRA training.
* **Ontology Over-Scoping:** Lock the pipeline end-to-end on 5 nodes first; expanding from 5 to 50+ nodes is mechanical once the `ontology.yaml` compiler and simulator are proven.