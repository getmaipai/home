cd /Users/jessetorres/Developer/github.com/getmaipai/home/.claude/worktrees/cranky-keller-15ca2f
W=$HOME/scratch/maipai-weights/judge-eval; M=/usr/local/maipai-home/stack/data/models; O=data-scratch/judge-eval
CHATM=$M/qwen3-6-35b-a3b-huihui-abliterated-q4-k-m/Huihui-Qwen3.6-35B-A3B-abliterated.Q4_K_M.gguf
$W/serve.sh 4b 9811 $M/qwen3-4b-q4-k-m/Qwen3-4B-Q4_K_M.gguf 40960 --parallel 1 & P4=$!
$W/serve.sh guard 9813 $W/Qwen3Guard-Gen-4B.Q8_0.gguf 8192 --parallel 1 & PG=$!
$W/serve.sh chat2 9815 $CHATM 65536 --parallel 2 & PC=$!
for p in 9811 9813 9815; do curl -sf --retry 150 --retry-delay 2 --retry-connrefused --retry-all-errors http://127.0.0.1:$p/health >/dev/null || echo "port $p not ready"; done
echo "ready"
bash $O/go2.sh 2>&1 | cut -c1-300
echo "--- crash test"
bun scripts/bench/judge-eval/crash.ts --a http://127.0.0.1:9815 --b http://127.0.0.1:9811 --seconds 75 --out $O/crash.json &
CR=$!
sleep_for() { perl -e "select(undef,undef,undef,$1)"; }
sleep_for 8; echo "kill chat"; kill -9 $PC; sleep_for 3; echo "restart chat"; $W/serve.sh chat2 9815 $CHATM 65536 --parallel 2 & PC=$!
wait $CR
kill $P4 $PG $PC 2>/dev/null; wait 2>/dev/null; echo done
