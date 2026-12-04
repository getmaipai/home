# Free gains and placement: more speed and quality without more memory (2026-12-02)

Read-only research. Nothing was edited, committed or switched. Evidence: Home worktree code and reports, the Stack checkout at `c55f2c50`, the live process list on the Studio (`ps`, read only), the installed Splash 1.7.0 binary's own usage text, and web sources. Strength marks: (measured here), (vendor), (secondary), (estimate).

Fixed goal as corrected by Jesse: family and household data never leaves the home. Rules and past reports are claims to test.

## Bottom line

The biggest free wins are about the prompt cache and about who uses the GPU when, not about new models. Three things cost zero or negative memory and target the slowest moments people actually feel: (1) the 4 to 6 s first turn after every restart, fixed by Splash's persistent cache on the hub's own disk, which is off for a privacy reason that does not hold under the corrected goal; (2) the voice prefill of 1.1 to 1.4 s, fixed by warming the prompt from the partial transcript; (3) the judge's 5.7 GB, of which about 3.2 GB is a 40,960-token KV cache the helper jobs do not need. Moving more work to the Neural Engine is a smaller win than it sounds: speech recognition is already off the GPU (Parakeet int8 on CPU), and the M5's new matrix units sit inside the GPU, not the Neural Engine.

## What runs where today (measured here, `ps` and code)

| Role | Engine | Unit | Resident |
|---|---|---|---|
| Chat 35B-A3B Q4_K_M plus draft | Splash 1.7.0, `--max-cache-disk 0`, `--idle-release off`, KV int8 default | GPU (Neural Engine flag at default) | about 22 GB (Metal, not in RSS) |
| Judge and Helper, Qwen3-4B | llama-server b12589, `-c 40960`, KV q8_0, `--cache-reuse 256` | GPU | 5.7 GB |
| Embed, nomic v1.5 | llama-server, `-ngl all` | GPU | 0.2 GB |
| STT, Parakeet TDT 0.6B v2 int8, Silero VAD | sherpa-onnx, `provider: "cpu"`, 2 threads | CPU | 1.7 GB |
| Voice, VoxCPM2 bf16 | mlx-audio server | GPU | 5.1 GB |
| Video, swap, upscale encodes | ffmpeg `libx264` / `libx265` | CPU | n/a |
| Not Home: StackChan's own llama-server (Qwen2.5-1.5B) and `speech_server.py` | separate project | GPU, CPU | 1.3 GB, 0.3 GB |

Splash 1.7.0's own usage text lists flags the Stack does not use yet: `--persistent-cache on|off`, `--cache-dir`, `--max-cache-disk-writes`, `--ane on|off`, `--expert-memory`, `--sparse-kv-memory`, `--kv-spill always`, `--kv-window-trim on|off`, `--cached-states int8|exact`, `--kv-format int8|bf16`, `--decode-share`, `--relaunch-context` (measured here, binary usage line).

## 1. Streaming and perceived speed

**What Home does.** Token streaming through `assistant-stream`; a sentence-grain gate for children and teens, adult text streamed as generated (rule 10). Voice already streams by sentence: the voice roadmap measures context build 0.25 s, chat first token 1.1 to 1.4 s, first sentence +0.3 s, Stack speech first audio 0.45 to 0.65 s, about 2.4 s typical end of speech to first sound against a 1.3 s target (measured here, 2026-11-20 report; those numbers predate the 35B switch, which cut first token to about 0.33 to 0.4 s in the lab).

**Better products.** Pipecat and hosted voice stacks flush the first chunk at a clause, later ones at sentences; good voice-to-voice is quoted at 500 to 800 ms (secondary).

Gains available:
- **Early prefill warm (voice roadmap item a).** Send the prompt up to the person's words while they still talk, so the real turn prefills only the words. Gain 0.5 to 1 s per voice turn (our roadmap's estimate). Memory zero. Splash 1.7.2 reuses the shared prompt part when volatile context changes (vendor), the main blocker the roadmap named. Needs volatile blocks after the stable prefix. Measure: `bun run voice:latency`, `cache_n`.
- **Clause-first chunking.** Flush the first spoken chunk at the first comma after about 6 words, then sentences. Gain 0.1 to 0.3 s on long opening sentences. Memory zero. Risk: odd prosody on the first chunk. Measure: `tts_stack_ms` and listening.
- **Thinking off or tiny on voice turns.** Every thinking token delays the first sentence. Confirm what Home sends for spoken turns; a 2,000-token budget at about 150 tok/s is up to 13 s of silence in the worst case.
- **Tool intent from streamed arguments.** Splash 1.7.5 preserves streamed JSON tool arguments (vendor). The UI can show "Checking the weather in Boston" as soon as the arguments arrive instead of after the call. Perceived only, zero memory.
- **Barge-in must free the GPU.** Confirm a cut-in or Stop ends Splash decoding (GPU power drops within 100 ms in `powermetrics`); a half-cancelled generation steals bandwidth from the next turn.

## 2. Caching

**Prefix cache shape.** Other reports already found the prompt is not append-only and that Splash 1.7.1 to 1.7.5 fix much of the reuse (2.5 to 2.9 times faster new chats with a shared system prompt and tools, vendor). That stays the first job; I do not repeat it.

**Persistent cache on the hub's SSD: turn it on.** The Stack hard-codes `--max-cache-disk 0` "because it is the turn itself" (SPLASH-DISK-01), and the 2026-11-12 review kept `--persistent-cache` off for privacy. Under the corrected goal this is wrong: the cache stays on the hub's disk beside the SQLite file that already holds every conversation. The cost of keeping it off is measured: every ship or restart empties the cache, and the next turn takes 4 to 6 s (measured here). Gain: first turn after restart near the normal 0.4 s; long conversations resume without full prefill. Memory: zero RAM. Disk: cap 8 to 16 GB (default up to 32 GiB); 1.7.4 cut SSD writes 68% (vendor) and `--max-cache-disk-writes` caps wear. Conditions: cache under the Stack's data folder, excluded from backups, inside FileVault, and wiped whole when a person or conversation is deleted (prefix-keyed caches cannot be pruned per conversation). Measure: first-token time after `bun restart`, SSD bytes per day (`iostat`).

**Keep-warm.** Chat resident; video 2 min, music 5, image 10, helper 5, coding 15: sound. Gap: after a restart nothing primes the shared system prefix. One boot request (system prompt and tools, no person data) makes the first real turn a cache hit.

**Do not build** a semantic or response cache (stale facts, crosses people and age bands). A short-lived cache for public lookups (weather per place, currency) saves a network trip, not GPU; minor.

**KV sharing between roles:** two processes cannot share KV; the win is retiring the second one for background jobs (section 4).

## 3. Quantization without memory growth

- **KV:** Splash already stores KV and cached recurrent states as int8; the judge runs q8_0. Keep both. q4 KV hurts tool calls and long documents (one benchmark, cited in the earlier review). Any Gemma model needs bf16 KV. The embed role's KV flags do nothing useful (STACK-EMBED-FLAGS-01).
- **Weights at the same size.** The live 35B is a plain Q4_K_M from a community quantizer. An importance-matrix build at the same size (for example the `i1-Q4_K_M` variant or a UD-Q4_K_XL) usually lowers divergence: Unsloth's table shows mean KLD 0.0137 for UD-Q4_K_XL against 0.0192 for Q4_K_M on a Qwen3.5 MoE (vendor, other model). Gain: quality at zero memory. Risk: Splash's `model-check gguf` may reject some tensor types, the DFlash2 draft acceptance may shift, and Unsloth's own thread reports tool-call failures on one UD build. Measure: KLD against bf16 on 200 real prompts, the tool bench, CHAT-AB-01, draft acceptance.
- **MXFP4 and NVFP4** save bandwidth but Apple GPUs compute in bf16 (secondary); Ollama claims NVFP4 halves q4_K_M's quality loss on one model (vendor). Splash does not take them. Watch only.
- **Below Q4** buys little: the draft already makes decode cheap (149 tok/s), and the voice lab rejected 3-bit and q4_0 KV. Quantizing the 1.05 GB draft saves 0.5 GB at some acceptance risk; skip.

## 4. Memory-neutral speed and quality

- **Shrink the judge's window.** Qwen3-4B has 36 layers and 8 KV heads of 128: about 78 KB per token at q8_0, so `-c 40960` holds about 3.2 GB of KV (estimate that matches the measured 2.5 GB file plus 5.7 GB resident). Titles, memory judging and reactions need a few thousand tokens. Launch at 8,192 to 16,384 for helper work, relaunch at full size only when Reduced chat is entered. Gain: 1.9 to 2.6 GB back. Risk: a long memory batch overflowing; the Stack already measures that. Note rule 4 covers chat engines; the helper is not one.
- **Run background judging on the resident 35B.** Splash takes up to eight concurrent requests and ages background ones after 10 s (1.7.2, vendor). Moving titles, memory judging and persona checks onto the 35B at background priority, and loading the 4B only for Reduced chat or as a fallback, returns about 5.7 GB and likely improves judgments (the 4B's recorded precision is 33.3%). Risk: a judge call during a live turn slows first token. Mitigation below. Measure: chat first-token p95 with the judge running, `judge-eval.ts`.
- **Schedule background work at idle.** Today judge, embed and memory jobs fire right after a reply; the 4B runs in another process, and Metal has no priority between processes. Hold them until the reply has streamed and speech has finished, then run them in one batch. Gain: removes GPU contention on the next turn's first token. Memory zero. Measure: first-token time on a second message sent 2 s after the first reply.
- **Max (177B).** 70 to 74 GB resident, about 27 GB streamed from SSD. Splash's unset `--expert-memory`, `--sparse-kv-memory` and `--kv-window-trim` (undocumented in the README) could budget the expert cache so voice and the judge stay resident during Max, at some tok/s cost. Measure tok/s, peak memory, SSD reads.
- **Not now:** expert pruning and layer skipping (no bench of our own); NPU MoE offload (arXiv 2604.18788) has no engine we can run.
- **Duplicate weights:** StackChan's own Qwen2.5-1.5B and speech server hold about 1.6 GB beside the hub; the StackChan session should decide whether it can call the hub's helper.

## 5. CPU, GPU and Neural Engine placement

**Facts that change the picture.** The M5's new matrix units are inside the GPU cores (Apple and secondary). MLX uses them (3.3 to 4.1 times faster first token than M4, vendor; Qwen3 8B prefill 158 to 579 tok/s on M5 Max, secondary). No reliable llama.cpp numbers exist, so the llama-server judge may leave prefill speed unused. Splash uses its own kernels; its README says only the dense 27B uses the Neural Engine for prefill by default.

Placement verdicts:
- **STT (Parakeet):** already on CPU, int8, off the GPU. FluidAudio's CoreML Parakeet runs on the Neural Engine at about 110 times real time on an M4 Pro (vendor), and would lower CPU load and maybe latency. Cost: a Swift worker, a new Stack engine kind with its own hash and health checks. Medium value; only if CPU contention shows up during video encodes.
- **Embeddings:** nomic on GPU, 0.2 GB, small per call. Low value either way; batch background embeds at idle (item 3).
- **Reranker (to fill):** CPU or Neural Engine is fine for 20 short pairs; an ANE cross-encoder reports 0.8 ms per pair on M5 Pro (vendor, ANEForge). Start with llama-server `--reranking` on CPU to keep the GPU clear.
- **TTS (VoxCPM2 bf16 on GPU):** speech synthesis decodes in parallel with chat decode, and both are bandwidth-bound. Measure chat tok/s while speaking. If it drops more than 15%, prefer synthesizing sentence N+1 only after chat has finished or paused, or test the 4-bit build (4.5 GB against 7 GB, also a memory gain).
- **Splash `--ane` on the 35B:** the Stack comment says "the Neural Engine stays on (the benchmark's setting)", but that benchmark was the dense 27B. Run an A/B on the live model: first token, power on `ane_power`. If the MoE never uses it, nothing changes; if it does, FluidAudio would compete with it.
- **OCR and image preprocessing:** Apple Vision text recognition and foreground masks run on the Neural Engine and are already used for masks. Using Vision OCR before calling the picture reader for screenshots and documents saves GPU time and VLM tokens.
- **Video and audio encode:** all `libx264`/`libx265` on CPU. VideoToolbox (`h264_videotoolbox`, `hevc_videotoolbox`) uses the media engines, freeing CPU for STT and Bun during long jobs. Use it for previews and intermediates; keep x264 where final quality per bit matters.
- **VAD, wake word, tokenization, vector search, n-gram lookup:** CPU, trivial. Leave. Small encoders on CPU (M4 and later have SME matrix units, secondary) are a fair home for background work.

How to measure contention: `sudo powermetrics --samplers gpu_power,ane_power,cpu_power -i 500` during a chat turn with and without a judge call, VoxCPM2 speech and an embed batch; record first-token ms, tok/s and `memory_pressure`.

## Ranked list

1. **Persistent Splash cache on the hub's disk**, capped 8 to 16 GB, wiped on deletion. Fixes the 4 to 6 s first turn after every ship; zero RAM.
2. **Early prefill warm from the partial transcript.** 0.5 to 1 s per voice turn; zero memory.
3. **Hold background judge, embed and memory work until reply and speech finish.** Clears first-token contention.
4. **Judge window down to 8,192 or 16,384 for helper work.** 1.9 to 2.6 GB back.
5. **Background judging on the 35B; 4B only for Reduced.** About 5.7 GB back; gate on JUDGE-QUALITY-01 and first-token p95.
6. **Prime the shared prefix at boot.** Covers restarts until item 1 lands.
7. **Clause-first speech chunk, tool intent from streamed arguments, GPU stop on barge-in.** 0.1 to 0.3 s perceived.
8. **Importance-matrix or UD quant of the same 35B at the same size.** Quality at zero memory.
9. **Measure VoxCPM2 against chat decode; Splash `--ane` A/B on the 35B.**
10. **Max `--expert-memory` and `--kv-window-trim`; VideoToolbox for intermediates; Parakeet on the Neural Engine only if CPU contention shows.**

## Settings likely stale

- `--max-cache-disk 0` and SPLASH-DISK-01 "always off": the privacy premise does not hold under the corrected goal; the measured cost is 4 to 6 s after every restart.
- The voice roadmap's "not worth it: disk cache" (2026-11-20): same reason.
- Judge `-c 40960`: sized for Reduced chat, costs about 3.2 GB of KV for helper jobs.
- Splash pin 1.7.0 and its settings label "Splash 1.7.0": 1.7.5 is out with prefix, memory and tool-call fixes.
- The Stack comment that the Neural Engine is on "as the benchmark's setting": the benchmark was the dense 27B; unverified for the 35B MoE.
- KV quant flags on the embed role (STACK-EMBED-FLAGS-01).
- STT `--threads 2` default: untested against 4 on a 40-core GPU machine with idle performance cores; cheap to measure.

Sources: https://raw.githubusercontent.com/incoai/splash/main/README.md , https://alphasignal.ai/news/inco-ai-s-splash-1-3-0-cuts-mac-prefill-wait-by-1-49x-for-coding-agents , https://machinelearning.apple.com/research/exploring-llms-mlx-m5 , https://www.macstories.net/linked/max-weinbach-on-the-m5s-neural-accelerators/ , https://huggingface.co/FluidInference/parakeet-tdt-0.6b-v3-coreml , https://github.com/FluidInference/FluidAudio , https://huggingface.co/aneforge/reranker , https://insiderllm.com/guides/apple-neural-engine-llm-inference/ , https://unsloth.ai/docs/models/qwen3.5/gguf-benchmarks , https://ollama.com/blog/mlx-performance , https://developer.apple.com/forums/thread/806102 , https://arxiv.org/pdf/2604.18788 , https://arxiv.org/pdf/2603.05413 , https://www.assemblyai.com/blog/tts-latency
