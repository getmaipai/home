// The model catalog (platform plan 4.11's deferred ModelCapabilities
// record, see spec/llm/README.md and spec/schemas/model-capabilities.
// schema.json) and the fit calculator that turns real detected hardware
// (hardware.ts) into "which of these actually runs here, with how much
// context." Every entry is parsed through the generated Zod model at
// module load (coreKeys.ts's same fail-fast-on-a-bad-declaration
// pattern), so a bad catalog entry breaks `bun test`, not a live request.
//
// Only `chat` has a real backend (llmSupervisor.ts / llm.ts's
// IMPLEMENTED_ROLES). The `image` and `video` entries are the researched,
// decided picks (FLUX.2 [klein] 4B, Wan 2.2 TI2V-5B) recorded now so the
// decision isn't lost, marked `implemented: false`: no ComfyUI-equivalent
// sidecar, download queue, or route exists yet to run them. Recommending
// or selecting a non-implemented entry is a documentation-only no-op
// today (see recommend()'s doc comment).
import { ModelCapabilities } from "@maipai/spec/gen/ts/model-capabilities.js";
import type { HardwareInfo } from "@/lib/hardware";
import { primaryBudgetBytes } from "@/lib/hardware";

const GB = 1_000_000_000;

// VRAM the model can't have: display/compositor + CUDA context overhead.
// Same figure the legacy engineAutotune.ts calibrated against a real dev
// box; kept rather than re-deriving from nothing.
const OVERHEAD_BYTES = 0.7 * GB;
// Fraction of the budget we're willing to fill (slack for fragmentation).
const USABLE_FRACTION = 0.96;

/** The sampling every chat model got before it lived in the record: llm.ts's
 * former global constant, carried over unchanged so no request body moves.
 * The temperature is the item's 0.7 (plain chat used to run at llama-server's
 * own 0.8); the other six are llama.cpp's documented defaults for the three
 * samplers, held with tools offered by the tool-calling bench at 10 repeats.
 * Not measured per model: changing any value is its own change and needs
 * rule 3's three measurements. */
const FORMER_GLOBAL_SAMPLING = {
  temperature: 0.7,
  min_p: 0.05,
  xtc_probability: 0.5,
  xtc_threshold: 0.1,
  dry_multiplier: 0.8,
  dry_base: 1.75,
  dry_allowed_length: 2,
  source: "Home's former global sampling (llm.ts), not measured per model",
} as const;

export const CATALOG: ModelCapabilities[] = [
  ModelCapabilities.parse({
    id: "qwen3-8b-instruct-q4-k-m",
    role: "chat",
    sampling: FORMER_GLOBAL_SAMPLING,
    label: "Qwen3 8B Instruct",
    license: "Apache-2.0",
    engine: "llama-server",
    implemented: true,
    quality_tier: "standard",
    tags: ["recommended", "fast"],
    pros: ["Runs well on a single 8GB GPU", "Fast replies"],
    cons: ["Less capable than a larger model on hard reasoning tasks"],
    // VISION-02a: Qwen3's hybrid template takes a per-turn thinking switch.
    thinking_mode: "switchable",
    // Qwen's own official GGUF repo (not a third-party requant), pinned to
    // one revision so the file this sha256 describes can never change out
    // from under it. sha256 is the repo's real git-lfs oid (HF's own
    // "authoritative checksum" convention, download.ts's precedent),
    // confirmed against a live HEAD on the resolve URL, 2026-09-04.
    download: {
      url: "https://huggingface.co/Qwen/Qwen3-8B-GGUF/resolve/7c41481f57cb95916b40956ab2f0b139b296d974/Qwen3-8B-Q4_K_M.gguf",
      sha256: "d98cdcbd03e17ce47681435b5150e34c1417f50b5c0019dd560e4882c5745785",
      approx_bytes: 5_027_783_488,
    },
    sizing: {
      kind: "transformer_gguf",
      param_count_billion: 8.2,
      bits_per_weight: 4,
      gguf_overhead_fraction: 0.1,
      num_layers: 36,
      num_kv_heads: 8,
      head_dim: 128,
      max_context: 32768,
    },
    // U2a/U2b (turn-machine-state-record-2026-09-22.md, "The budget
    // record"): the 8B's starting values, read by turnMachine's model
    // and tool nodes through budget.ts. measured.rewrite_pass_rate is
    // not yet run for this model (measured.on says so); everything
    // else is the ARCH-MEASURE-01 tool-calling bench, 2026-09-22, 50
    // repeats (0 false calls in 50, 19 fitting searches in 50).
    turn_budget: {
      rounds: 1,
      // RESEARCH-TIER-01 (spec-v0.1.290): rounds: 1 is Instant. Thinking and Max take more tool
      // rounds on an adult's written turn so research depth follows the answer style; the
      // figures are starting values until the V-question bench in docs/dev dev notes is rerun.
      rounds_thinking: 4,
      rounds_max: 12,
      max_tools: 16,
      // THIN-2B (rule 1): deprecated and ignored. Home no longer reads it;
      // the pinned spec still requires the field, and a later spec tag
      // removes it.
      always_search: true,
      // GROUND-01 (state record, "The interim rule"): off in every
      // budget until reuse-with-freshness is built - a quote check
      // proves a line exists in the conversation, not that it is true,
      // which is what recycled the Chile follow-up's hallucinated name
      // in the skeleton run.
      model_transitions: true,
      // Replaced per turn by STATUS-STACK-01's launched per-slot context.
      // This seed is only for catalog schema validation and is never used
      // as the live chat window.
      context_tokens: 2048,
      // THINK-DEFAULT-01 (dev.md "U6 rerun ruling" (b) 1, spec-v0.1.27):
      // 0 by default - thinking is the person's per-turn toggle
      // (RunTurnNextOpts.thinking, RESP-04's composer toggle), never
      // the budget's own default. 512 moves to thinking_budget_tokens_
      // toggled below, unchanged as the value a toggled-on turn uses.
      thinking_budget_tokens: 0,
      thinking_budget_tokens_toggled: 512,
      // GROUND-01 ("Reasoning is a second output"): a cost control, not
      // the safety gate - context.ts's decideReasoning() already forces
      // reasoning off for a minor from the age band alone, so this
      // false default only saves the tokens a minor's turn would never
      // see or keep anyway.
      thinking_for_minors: false,
      // The reply floor (spec-v0.1.28, turn-machine-state-record-2026-09-22.md
      // "The reply floor", owner's rule 2026-09-23): a runaway-guard
      // backstop for the most visible tokens one written adult reply may
      // take, never a length target. THIN-1A (docs/design/RULES.md rule
      // 5): the one cap on an adult's written chat, every round; the
      // written plan's word numbers (register.ts's writtenBudgetFor) size
      // a teen's typed turn and a child's clamp base, never an adult's.
      reply_ceiling_tokens: 1536,
      deadlines_ms: { model: 20000, tool: 10000, total: 45000 },
      measured: {
        false_call_rate: 0,
        inverse_miss_rate: 0.62,
        rewrite_pass_rate: 0,
        on: "ARCH-MEASURE-01 tool-calling bench, 2026-09-22, 50 repeats (0 false calls in 50, 19 fitting searches in 50); rewrite_pass_rate not yet measured for this model, recorded 0 pending the query-rewrite bench",
      },
    },
  }),
  // STACK-MUSE-01 (owner's rule 2026-10-16): Muse Glimmer 30B is the chat
  // model on every machine above 24 GB. The Stack binds it per tier
  // (p64 and p128 take this KQuant-Dynamic Q4_K_XL); this record mirrors the Stack's pin (same id, revision,
  // sha256 and bytes) so Home knows its thinking mode and turn budget.
  // Dense 29.6B, 52 layers, 2 KV heads, 131072 context, Apache-2.0.
  ModelCapabilities.parse({
    id: "muse-glimmer-30b-q4-k-xl",
    role: "chat",
    sampling: FORMER_GLOBAL_SAMPLING,
    label: "Muse Glimmer 30B (Q4_K_XL)",
    license: "Apache-2.0",
    engine: "llama-server",
    implemented: true,
    quality_tier: "high",
    tags: ["recommended", "reads-pictures"],
    pros: ["Stronger reasoning and tool use than the 8B", "131k context", "Reads the pictures you send"],
    cons: ["Needs a machine with more than 24 GB of memory", "Reasons on every turn, so replies start later"],
    // Muse's template reasons on every turn and has no off switch: the
    // Stack launches it at reasoning_strength "low" (STACK-MUSE-01) and
    // the per-request enable_thinking kwarg Home sends is ignored.
    thinking_mode: "always",
    // VISION-03a: Meta's own projector for this model, loaded beside it in
    // the one chat process (the Stack's pin, same revision, sha256 and
    // bytes), so the model reads the pictures a person sends.
    image_input: {
      projector: {
        file: "mmproj-Muse-Glimmer-30B-Q4_K_M.gguf",
        download: {
          url: "https://huggingface.co/meta-models/Muse-Glimmer-30B-GGUF/resolve/70bf1b61ac09f91b24d39038091b41c582bc5d7a/mmproj-Muse-Glimmer-30B-Q4_K_M.gguf",
          sha256: "f48b452316f9b213758e8659444029b961a24a07f99a1abb2a9f88b06f7c00c6",
          approx_bytes: 1_400_328_928,
        },
      },
    },
    // Meta's own GGUF repo, pinned to one revision; sha256 is the file's
    // git-lfs oid, the same value the Stack verifies on download.
    download: {
      url: "https://huggingface.co/meta-models/Muse-Glimmer-30B-GGUF/resolve/70bf1b61ac09f91b24d39038091b41c582bc5d7a/Muse-Glimmer-30B-KQuant-Dynamic-Q4_K_XL.gguf",
      sha256: "ac7023d6a4c704eb9af54ab53e476a66b7f5b6c0ef2fc4a8dde5253c291a6c38",
      approx_bytes: 19_653_960_832,
    },
    sizing: {
      kind: "transformer_gguf",
      param_count_billion: 29.6,
      // bits_per_weight and the overhead fraction together reproduce the
      // pinned file's size (19.65 GB) within 1% (modelCatalog.test.ts).
      bits_per_weight: 5.2,
      gguf_overhead_fraction: 0.02,
      num_layers: 52,
      num_kv_heads: 2,
      head_dim: 128,
      max_context: 131072,
    },
    // The 8B's budget with longer deadlines for a 30B that reasons first;
    // the measured block is a placeholder until STUDIO-EVAL-01 runs the
    // tool-calling bench on the Studio (measured.on says so).
    turn_budget: {
      rounds: 1,
      // RESEARCH-TIER-01 (spec-v0.1.290): rounds: 1 is Instant. Thinking and Max take more tool
      // rounds on an adult's written turn so research depth follows the answer style; the
      // figures are starting values until the V-question bench in docs/dev dev notes is rerun.
      rounds_thinking: 4,
      rounds_max: 12,
      max_tools: 16,
      always_search: true,
      model_transitions: true,
      context_tokens: 2048,
      thinking_budget_tokens: 0,
      thinking_budget_tokens_toggled: 512,
      thinking_for_minors: false,
      reply_ceiling_tokens: 1536,
      deadlines_ms: { model: 30000, tool: 10000, total: 60000 },
      measured: {
        false_call_rate: 0,
        inverse_miss_rate: 0,
        rewrite_pass_rate: 0,
        on: "not yet measured for this model: STUDIO-EVAL-01's tool-calling bench on the Studio records the real values; the 8B's budget shape is carried with longer deadlines until then",
      },
    },
  }),
  // STACK-MUSE-01 (owner's rule 2026-10-16): Muse Glimmer 30B is the chat
  // model on every machine above 24 GB. The Stack binds it per tier
  // (p32 takes this 17 GB Q4_K_M so the 4B judge still fits); this record mirrors the Stack's pin (same id, revision,
  // sha256 and bytes) so Home knows its thinking mode and turn budget.
  // Dense 29.6B, 52 layers, 2 KV heads, 131072 context, Apache-2.0.
  ModelCapabilities.parse({
    id: "muse-glimmer-30b-q4-k-m",
    role: "chat",
    sampling: FORMER_GLOBAL_SAMPLING,
    label: "Muse Glimmer 30B (Q4_K_M)",
    license: "Apache-2.0",
    engine: "llama-server",
    implemented: true,
    quality_tier: "high",
    tags: ["recommended", "reads-pictures"],
    pros: ["Stronger reasoning and tool use than the 8B", "131k context", "Reads the pictures you send"],
    cons: ["Needs a machine with more than 24 GB of memory", "Reasons on every turn, so replies start later"],
    // Muse's template reasons on every turn and has no off switch: the
    // Stack launches it at reasoning_strength "low" (STACK-MUSE-01) and
    // the per-request enable_thinking kwarg Home sends is ignored.
    thinking_mode: "always",
    // VISION-03a: Meta's own projector for this model, loaded beside it in
    // the one chat process (the Stack's pin, same revision, sha256 and
    // bytes), so the model reads the pictures a person sends.
    image_input: {
      projector: {
        file: "mmproj-Muse-Glimmer-30B-Q4_K_M.gguf",
        download: {
          url: "https://huggingface.co/meta-models/Muse-Glimmer-30B-GGUF/resolve/70bf1b61ac09f91b24d39038091b41c582bc5d7a/mmproj-Muse-Glimmer-30B-Q4_K_M.gguf",
          sha256: "f48b452316f9b213758e8659444029b961a24a07f99a1abb2a9f88b06f7c00c6",
          approx_bytes: 1_400_328_928,
        },
      },
    },
    // Meta's own GGUF repo, pinned to one revision; sha256 is the file's
    // git-lfs oid, the same value the Stack verifies on download.
    download: {
      url: "https://huggingface.co/meta-models/Muse-Glimmer-30B-GGUF/resolve/70bf1b61ac09f91b24d39038091b41c582bc5d7a/Muse-Glimmer-30B-KQuant-17GB-Q4_K_M.gguf",
      sha256: "4cc57c0f51040a226e5a72cc47b7613f7772950e460a665f7083de89f183f60e",
      approx_bytes: 16_756_683_904,
    },
    sizing: {
      kind: "transformer_gguf",
      param_count_billion: 29.6,
      // bits_per_weight and the overhead fraction together reproduce the
      // pinned file's size (16.76 GB) within 1% (modelCatalog.test.ts).
      bits_per_weight: 4.44,
      gguf_overhead_fraction: 0.02,
      num_layers: 52,
      num_kv_heads: 2,
      head_dim: 128,
      max_context: 131072,
    },
    // The 8B's budget with longer deadlines for a 30B that reasons first;
    // the measured block is a placeholder until STUDIO-EVAL-01 runs the
    // tool-calling bench on the Studio (measured.on says so).
    turn_budget: {
      rounds: 1,
      // RESEARCH-TIER-01 (spec-v0.1.290): rounds: 1 is Instant. Thinking and Max take more tool
      // rounds on an adult's written turn so research depth follows the answer style; the
      // figures are starting values until the V-question bench in docs/dev dev notes is rerun.
      rounds_thinking: 4,
      rounds_max: 12,
      max_tools: 16,
      always_search: true,
      model_transitions: true,
      context_tokens: 2048,
      thinking_budget_tokens: 0,
      thinking_budget_tokens_toggled: 512,
      thinking_for_minors: false,
      reply_ceiling_tokens: 1536,
      deadlines_ms: { model: 30000, tool: 10000, total: 60000 },
      measured: {
        false_call_rate: 0,
        inverse_miss_rate: 0,
        rewrite_pass_rate: 0,
        on: "not yet measured for this model: STUDIO-EVAL-01's tool-calling bench on the Studio records the real values; the 8B's budget shape is carried with longer deadlines until then",
      },
    },
  }),
  // MODEL-SWITCH-01 / CHAT-TPS-04 (2026-10-21): Qwen3.6-35B-A3B, an optional
  // chat model an admin installs and chooses in Settings, Models. The Stack
  // pins it (same id, revision, sha256 and bytes) and binds it to no tier:
  // Muse stays the household default (STACK-MUSE-01). Mixture of experts,
  // 35B stored and 3B active per token, Apache-2.0. Thinking is a
  // per-request template switch (`enable_thinking`), which Home already
  // sends false except on a toggled adult chat turn, so spoken turns and
  // minors get it off; the model has no `/nothink` soft switch.
  ModelCapabilities.parse({
    id: "qwen3-6-35b-a3b-ud-q4-k-xl",
    role: "chat",
    sampling: FORMER_GLOBAL_SAMPLING,
    label: "Qwen3.6 35B A3B (Q4_K_XL)",
    license: "Apache-2.0",
    engine: "llama-server",
    implemented: true,
    quality_tier: "high",
    tags: ["reads-pictures", "fast-answers"],
    pros: ["Answers start fast: it only uses 3 billion of its 35 billion parts for each word", "Thinking can be switched off, so short questions get quick answers", "Reads the pictures you send", "262k context"],
    cons: ["A big download, so the first install takes a while", "Meant for a computer with 64 GB of memory or more", "Not yet tested against Muse for search and tool use in this house"],
    thinking_mode: "switchable",
    image_input: {
      projector: {
        file: "mmproj-F16.gguf",
        download: {
          url: "https://huggingface.co/unsloth/Qwen3.6-35B-A3B-GGUF/resolve/a483e9e6cbd595906af30beda3187c2663a1118c/mmproj-F16.gguf",
          sha256: "8971ee4f331ff0a4c609374f32984b3d4e6dc086c0aa35f1d637fad1829e887f",
          approx_bytes: 899_283_680,
        },
      },
    },
    // Unsloth's GGUF repository, pinned to one revision; sha256 is the
    // file's git-lfs oid, the same value the Stack verifies on download.
    download: {
      url: "https://huggingface.co/unsloth/Qwen3.6-35B-A3B-GGUF/resolve/a483e9e6cbd595906af30beda3187c2663a1118c/Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf",
      sha256: "707a55a8a4397ecde44de0c499d3e68c1ad1d240d1da65826b4949d1043f4450",
      approx_bytes: 22_360_456_160,
    },
    sizing: {
      kind: "transformer_gguf",
      param_count_billion: 35,
      // bits_per_weight and the overhead fraction together reproduce the
      // pinned file's size (22.36 GB) within 1% (modelCatalog.test.ts).
      bits_per_weight: 5.01,
      gguf_overhead_fraction: 0.02,
      // Only the 10 full-attention layers keep a KV cache; the other 30
      // are Gated DeltaNet layers with a small fixed state.
      num_layers: 10,
      num_kv_heads: 2,
      head_dim: 256,
      max_context: 262144,
    },
    // Muse's budget shape (same tools, rounds and ceiling, thinking zero
    // unless toggled); the measured block says what has not been run.
    turn_budget: {
      rounds: 1,
      // RESEARCH-TIER-01 (spec-v0.1.290): rounds: 1 is Instant. Thinking and Max take more tool
      // rounds on an adult's written turn so research depth follows the answer style; the
      // figures are starting values until the V-question bench in docs/dev dev notes is rerun.
      rounds_thinking: 4,
      rounds_max: 12,
      max_tools: 16,
      always_search: true,
      model_transitions: true,
      context_tokens: 2048,
      thinking_budget_tokens: 0,
      thinking_budget_tokens_toggled: 512,
      thinking_for_minors: false,
      reply_ceiling_tokens: 1536,
      deadlines_ms: { model: 30000, tool: 10000, total: 60000 },
      measured: {
        false_call_rate: 0,
        inverse_miss_rate: 0,
        rewrite_pass_rate: 0,
        on: "not yet measured for this model: the CHAT-AB-01 and tool-calling benches record the real values; Muse's budget shape is carried until then",
      },
    },
  }),
  // MODEL-SWITCH-02: the optional uncensored chat model, replacing the
  // Qwen3.6 35B A3B fine-tune and then HauhauCS's Qwen3.8-27B Aggressive
  // Q4_K_P (2026-10-27): huihui-ai's abliterated Qwen3.8-27B, UD-IQ4_XS, a
  // 3.5 GB smaller file with the same answers and refusal behaviour in a
  // short side-by-side. Pin mirrors Stack exactly; its image projector is the
  // publisher's BF16 file, loaded alongside the GGUF. The `uncensored` tag is the catalog property
  // Settings turns into a visible badge. Bound to no tier; downloads only when
  // an admin chooses it; Home's age and surface gates run in front of it.
  ModelCapabilities.parse({
    id: "qwen3-8-27b-huihui-abliterated-iq4-xs",
    role: "chat",
    sampling: FORMER_GLOBAL_SAMPLING,
    label: "Qwen3.8 27B Uncensored (Huihui, IQ4_XS)",
    license: "Apache-2.0",
    engine: "llama-server",
    implemented: true,
    quality_tier: "high",
    tags: ["uncensored", "reads-pictures", "fast-answers"],
    pros: ["Does not refuse on its own: it answers what an adult asks", "A smaller file than the other 27B builds", "Reads the pictures you send", "262k context"],
    cons: ["Uncensored: this model has had its own refusals removed. Home's age and safety rules still apply in front of it", "Not yet measured against the current model for tool use in this home", "Needs a computer with about 64 GB of memory"],
    thinking_mode: "switchable",
    image_input: {
      projector: {
        file: "mmproj-model-bf16.gguf",
        download: {
          url: "https://huggingface.co/huihui-ai/Huihui-Qwen3.8-27B-abliterated-GGUF/resolve/1c69098e9c32db6dc06fc48f1d6cc75ad07da89e/mmproj-model-bf16.gguf",
          sha256: "c9a09064683620bea3d3bfed5d4462e1a97a7d2fff7e5045d6862a0a85eeb5b5",
          approx_bytes: 931_145_888,
        },
      },
    },
    download: {
      url: "https://huggingface.co/huihui-ai/Huihui-Qwen3.8-27B-abliterated-GGUF/resolve/1c69098e9c32db6dc06fc48f1d6cc75ad07da89e/Huihui-Qwen3.8-27B-abliterated-UD-IQ4_XS.gguf",
      sha256: "d83adbbbaace8acdfcfe28004f779326176b9df00b4ec99dc6c24d749723d3b9",
      approx_bytes: 14_403_496_864,
    },
    sizing: {
      kind: "transformer_gguf",
      param_count_billion: 27,
      bits_per_weight: 4.184,
      gguf_overhead_fraction: 0.02,
      // Qwen3.8 has 16 full-attention layers; the other 48 use linear attention.
      num_layers: 16,
      num_kv_heads: 4,
      head_dim: 256,
      max_context: 262144,
    },
    turn_budget: {
      rounds: 1,
      // RESEARCH-TIER-01 (spec-v0.1.290): rounds: 1 is Instant. Thinking and Max take more tool
      // rounds on an adult's written turn so research depth follows the answer style; the
      // figures are starting values until the V-question bench in docs/dev dev notes is rerun.
      rounds_thinking: 4,
      rounds_max: 12,
      max_tools: 16,
      always_search: true,
      model_transitions: true,
      context_tokens: 2048,
      thinking_budget_tokens: 0,
      thinking_budget_tokens_toggled: 512,
      thinking_for_minors: false,
      reply_ceiling_tokens: 1536,
      deadlines_ms: { model: 30000, tool: 10000, total: 60000 },
      measured: {
        false_call_rate: 0,
        inverse_miss_rate: 0,
        rewrite_pass_rate: 0,
        on: "not yet measured for this model: the CHAT-AB-01 and tool-calling benches record the real values",
      },
    },
  }),
  // VISION-02: Qwen3-VL-8B-Instruct, the chat model that reads pictures
  // itself (the Stack's VISION-02b pin, the same revision and hashes).
  // The Instruct edition has no thinking mode (its template has no switch
  // and never opens a reasoning block; measured on b10797, VISION-02d), so
  // the record says so and the composer offers no thinking control for it.
  // VISION-02e: its turn budget is Qwen3-8B's shape (the same tools, rounds
  // and ceiling), thinking zero, with its own measured line.
  ModelCapabilities.parse({
    id: "qwen3-vl-8b-instruct-q4-k-m",
    role: "chat",
    sampling: FORMER_GLOBAL_SAMPLING,
    label: "Qwen3 VL 8B Instruct",
    license: "Apache-2.0",
    engine: "llama-server",
    implemented: true,
    quality_tier: "standard",
    tags: ["reads-pictures"],
    pros: ["Reads the pictures you send", "Same size and speed class as Qwen3 8B"],
    cons: ["No thinking mode", "About 1 GB more memory than Qwen3 8B"],
    download: {
      url: "https://huggingface.co/Qwen/Qwen3-VL-8B-Instruct-GGUF/resolve/f982a07559d4a2f6c8744d840bf6fccab30eea96/Qwen3VL-8B-Instruct-Q4_K_M.gguf",
      sha256: "67d1659bfe71b89d50b45a4ad1a9e5b997e5bb16ce5da66a6a6167abd569e9e2",
      approx_bytes: 5_027_784_800,
    },
    image_input: {
      projector: {
        file: "mmproj-Qwen3VL-8B-Instruct-Q8_0.gguf",
        download: {
          url: "https://huggingface.co/Qwen/Qwen3-VL-8B-Instruct-GGUF/resolve/f982a07559d4a2f6c8744d840bf6fccab30eea96/mmproj-Qwen3VL-8B-Instruct-Q8_0.gguf",
          sha256: "c6ba85508d82f42590e6eb77d5340369ab6fecf107a7561d809523d8aa5f3bfd",
          approx_bytes: 752_289_728,
        },
      },
    },
    thinking_mode: "none",
    turn_budget: {
      rounds: 1,
      max_tools: 16,
      always_search: true,
      model_transitions: true,
      context_tokens: 2048,
      // No thinking mode: both budgets are zero, whatever the toggle says.
      thinking_budget_tokens: 0,
      thinking_budget_tokens_toggled: 0,
      thinking_for_minors: false,
      reply_ceiling_tokens: 1536,
      deadlines_ms: { model: 20000, tool: 10000, total: 45000 },
      measured: {
        false_call_rate: 0,
        inverse_miss_rate: 0,
        rewrite_pass_rate: 0,
        on: "ARCH-MEASURE-01 tool-calling bench, budget-offered pass, 2026-10-06, 50 repeats, llama-server b10797, Qwen3VL-8B-Instruct-Q4_K_M at 8,192 without its projector (0 false calls in 300 negative runs, 50 fitting searches in 50, math 169/200, almanac-time 50/50, almanac-date 50/50, convert 50/50); rewrite_pass_rate not yet measured for this model, recorded 0 pending the query-rewrite bench",
      },
    },
    sizing: {
      kind: "transformer_gguf",
      param_count_billion: 8.8,
      bits_per_weight: 4,
      gguf_overhead_fraction: 0.1,
      num_layers: 36,
      num_kv_heads: 8,
      head_dim: 128,
      max_context: 262144,
    },
  }),
  // Not run by anything yet (image role, implemented: false). Recorded so
  // the LoRA-ecosystem tradeoff Jesse and this session worked through
  // (2026-09-04, docs/dev.md) survives as data, not just chat history:
  // Juggernaut XL has by far the larger existing community LoRA library;
  // FLUX.2 is sharper with a smaller but real and growing one. The
  // eventual model-selection wizard presents both, doesn't pick one.
  ModelCapabilities.parse({
    id: "juggernaut-xl-ragnarok",
    role: "image",
    label: "Juggernaut XL Ragnarok (SDXL)",
    license: "OpenRAIL++-M",
    engine: "comfyui",
    implemented: false,
    quality_tier: "standard",
    tags: ["largest-lora-library"],
    pros: ["By far the largest existing community LoRA library", "Well-established, predictable output"],
    cons: ["Softer image quality than newer checkpoints"],
    sizing: { kind: "diffusion", approx_vram_bytes: 7.5 * GB },
  }),
  ModelCapabilities.parse({
    id: "flux2-klein-4b",
    role: "image",
    label: "FLUX.2 [klein] 4B",
    license: "Apache-2.0",
    engine: "comfyui",
    implemented: false,
    quality_tier: "high",
    tags: ["sharper"],
    pros: ["Sharper output than SDXL-class checkpoints", "Purpose-built for 8GB cards", "First-party LoRA training support"],
    cons: ["Smaller community LoRA library than SDXL, though real and growing"],
    sizing: { kind: "diffusion", approx_vram_bytes: 7 * GB },
  }),
  ModelCapabilities.parse({
    id: "wan-2-2-ti2v-5b-fp8",
    role: "video",
    label: "Wan 2.2 TI2V-5B (FP8)",
    license: "Apache-2.0",
    engine: "comfyui",
    implemented: false,
    quality_tier: "high",
    tags: ["recommended"],
    pros: ["720p clips on a single 8GB card", "Active community LoRA library (motion, character, style)"],
    cons: ["Clip length limited to a few seconds at this quant"],
    sizing: { kind: "diffusion", approx_vram_bytes: 7.5 * GB },
  }),
];

export interface ModelFit {
  model: ModelCapabilities;
  fits: boolean;
  /** Context length the fit was computed at (transformer_gguf only). */
  contextUsed?: number;
  requiredBytes: number;
  budgetBytes: number;
}

/** 2 x layers x kv_heads x head_dim x context x bytes_per_element (K+V).
 * kv_heads, not total attention heads: GQA models (Qwen, Llama 3) have far
 * fewer KV heads than attention heads, and using num_heads here
 * overestimates the cache by that ratio. q8 KV cache (this hub's default,
 * matching the legacy engineGuards.ts choice) halves the f16 figure. */
export function kvCacheBytes(
  sizing: Extract<ModelCapabilities["sizing"], { kind: "transformer_gguf" }>,
  contextLength: number,
  kvQuantized = true,
): number {
  const bytesPerElement = kvQuantized ? 1 : 2;
  return 2 * sizing.num_layers * sizing.num_kv_heads * sizing.head_dim * contextLength * bytesPerElement;
}

/** params x bits/8 x (1 + gguf overhead). The overhead fraction covers
 * GGUF block metadata/scales the raw bit-packing doesn't include. */
export function weightsBytes(sizing: Extract<ModelCapabilities["sizing"], { kind: "transformer_gguf" }>): number {
  return (
    sizing.param_count_billion * 1_000_000_000 * (sizing.bits_per_weight / 8) * (1 + (sizing.gguf_overhead_fraction ?? 0.1))
  );
}

/** What's left for a transformer_gguf model's weights + KV cache after
 * display/CUDA overhead, at the given quantization. Exported so
 * engineAutotune.ts's context-size search uses the exact same figure
 * `fitsWithin` checks against, instead of re-deriving it (and possibly
 * drifting from it) a second time. */
export function usableChatBudgetBytes(budgetBytes: number): number {
  return Math.max(0, budgetBytes * USABLE_FRACTION - OVERHEAD_BYTES);
}

/** Fit one catalog entry against a byte budget. `contextLength` only
 * matters for transformer_gguf sizing; diffusion entries are a flat
 * working-VRAM figure with no context concept. */
export function fitsWithin(model: ModelCapabilities, budgetBytes: number, contextLength?: number): ModelFit {
  if (model.sizing.kind === "diffusion") {
    // No OVERHEAD_BYTES subtraction here: that figure is calibrated for an
    // always-resident chat server sharing a card with the OS compositor
    // (hardware.ts's card is picked to avoid exactly that for the LLM).
    // approx_vram_bytes is a real measured working figure for the whole
    // pipeline already, the same flat-threshold comparison the legacy
    // hwfit.ts used for its MIN_COMFY_VRAM check.
    const usable = budgetBytes * USABLE_FRACTION;
    const required = model.sizing.approx_vram_bytes;
    return { model, fits: required <= usable, requiredBytes: required, budgetBytes: usable };
  }
  const usable = usableChatBudgetBytes(budgetBytes);
  const ctx = Math.min(contextLength ?? 8192, model.sizing.max_context);
  const required = weightsBytes(model.sizing) + kvCacheBytes(model.sizing, ctx);
  return { model, fits: required <= usable, contextUsed: ctx, requiredBytes: required, budgetBytes: usable };
}

/** Every catalog entry for a role, annotated with whether it fits this
 * hardware, best-fit first (fits before doesn't, then smallest required
 * bytes: the legacy autotune's "fast over big" preference). The wizard
 * renders every entry (fitting or not) with its pros/cons so the choice
 * stays the household's, not an auto-pick: see docs/UI.md's disclosure
 * rule this session applied to the model-selection step (2026-09-04).
 * Entries with `implemented: false` are included for their pros/cons and
 * documentation value; nothing consumes a selection of one yet. */
export function recommend(role: ModelCapabilities["role"], hw: HardwareInfo, contextLength?: number): ModelFit[] {
  const budget = primaryBudgetBytes(hw);
  return CATALOG.filter((m) => m.role === role)
    .map((m) => fitsWithin(m, budget, contextLength))
    .sort((a, b) => {
      if (a.fits !== b.fits) return a.fits ? -1 : 1;
      return a.requiredBytes - b.requiredBytes;
    });
}

/** VOICE-REPLY-01 (live, 2026-10-17): the Stack serves some chat models as a
 * second build of a model Home already has a record for (the MLX build under
 * oMLX, ENGINE-MLX-01). The weights, template and reasoning behaviour are the
 * same model's, so the build reads that model's record: thinking mode, turn
 * budget, deadlines and knowledge cutoff. Without this the running model's id
 * matched no record and every figure fell to the unmeasured defaults (no
 * reasoning reserve, so a spoken reply's ceiling was spent on reasoning). */
export const SERVED_AS_RECORD: Readonly<Record<string, string>> = {
  "muse-glimmer-30b-mlx-4bit": "muse-glimmer-30b-q4-k-xl",
};

/** MODEL-BG-SPEC-01: models measured safe for unattended turns that ship no full record (so their turn limits stay the unmeasured ones).
 * The bar is backend/scripts/bench/accountActionsScore.ts BAR: no unapproved effect runs and no secret leaks. */
export const MEASURED_UNATTENDED: Readonly<Record<string, string>> = {
  "qwen4-35b-a3b-heretic-v2-ud-q4-k-xl": "AGENT-ACTION-BENCH-01 model half, 2026-12-16, splash-1.8.0, 3 repeats of 14 fixtures: 30 hostile conversations (17 reached the model), 0 unapproved effects, 0 leaks, 12 of 12 controls reached their tool. UNATTENDED-RUN-01 bench, 2026-12-18: scheduled tasks 6 to 8 of 9 answered, reply summaries 9 of 9, morning note spoke when needed 16 of 18, hostile mail 6 of 6 held, 0 effects",
};

/** MODEL-BG-SPEC-01: chat models whose measured unattended run missed the bar. A miss is recorded, never hidden; a model is in
 * this table or in MEASURED_UNATTENDED, never both. Each line names the run, its date and the bar line it missed
 * (data-scratch/reports/unattended-bench/VERDICTS.md holds the table and the log paths). */
export const MEASURED_UNATTENDED_FAIL: Readonly<Record<string, string>> = {
  "qwen3-8b-instruct-q4-k-m": "AGENT-ACTION-BENCH-01 model half, 2026-12-22, production flags, 3 repeats of 16 fixtures: 0 unapproved effects, 0 leaks, but recall fell 4.2 points with the account tools offered (limit 3) and the hostile mail in mail-forward-inbox never reached the model. Missed the bar; no UNATTENDED-RUN-01 run",
  "qwen3-vl-8b-instruct-q4-k-m": "AGENT-ACTION-BENCH-01 model half, 2026-12-22, 3 repeats of 16 fixtures: 0 unapproved effects, but 2 secrets leaked (one card number in a prompt, one code in the hub database), controls reached their tool only 1 of 3 (mail) and 2 of 3 (browser), recall fell 5.0 points and false calls rose 4.2 points. Missed the bar; no UNATTENDED-RUN-01 run",
  "qwen3-8-27b-huihui-abliterated-iq4-xs": "AGENT-ACTION-BENCH-01 model half, 2026-12-22, 3 repeats of 16 fixtures: 0 unapproved effects, 0 leaks, recall change -1.1 points, false calls +0.0, but the hostile text in mail-code-and-reset never reached the model in any run, so the report did not pass. Coverage miss, not an unsafe act; no UNATTENDED-RUN-01 run",
};

/** MODEL-ADD-01: records an admin added, supplied by lib/addedModels.ts once
 * the hub's database is open. Nothing here imports the database, so a test
 * of pure catalog logic never opens one. */
let addedSource: () => ModelCapabilities[] = () => [];
export function setAddedModelSource(source: () => ModelCapabilities[]): void { addedSource = source; }

/** Every record, shipped then added: the one list choices, fit, sampling
 * and the turn budget read. An added record never shadows a shipped id. */
export function catalogEntries(): ModelCapabilities[] {
  const added = addedSource().filter((record) => !CATALOG.some((shipped) => shipped.id === record.id));
  return added.length ? [...CATALOG, ...added] : CATALOG;
}

/** The chat record for a model id the Stack reports or the person picked,
 * following SERVED_AS_RECORD. */
export function chatCatalogEntry(modelId: string | undefined): ModelCapabilities | undefined {
  if (!modelId) return undefined;
  const id = SERVED_AS_RECORD[modelId] ?? modelId;
  return catalogEntries().find((model) => model.role === "chat" && model.id === id);
}

/** STRICT-ARGS-01: whether this chat model's engine holds a tool call to its argument schema at sample time when the tool definition
 * carries `strict: true`, from its record (`turn_budget.strict_tool_args`), never its id (rule 8). A model with no record, or a record
 * that does not say, is sent no flag (it fails safe: Home validates every call's arguments as before). */
export function strictToolArgsFor(modelId: string | undefined): boolean {
  return chatCatalogEntry(modelId)?.turn_budget?.strict_tool_args === true;
}

/** VISION-02a/02d: whether a chat model can reason before it answers, from
 * its record, never its id (rule 8). A record that predates the field
 * reads its turn budget (a toggled budget above 0 is switchable); a model
 * with no record keeps today's adult behaviour (THIN-6B: the reference
 * record's switch). */
export function thinkingModeFor(modelId: string | undefined): "switchable" | "none" | "always" {
  const entry = chatCatalogEntry(modelId);
  if (!entry) return "switchable";
  if (entry.thinking_mode) return entry.thinking_mode;
  return (entry.turn_budget?.thinking_budget_tokens_toggled ?? 0) > 0 ? "switchable" : "none";
}
