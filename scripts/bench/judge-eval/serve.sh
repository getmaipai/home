#!/bin/bash
# usage: serve.sh NAME PORT MODEL CTX [extra flags...]   scratch llama-server, loopback only, production flags
B=/usr/local/maipai-home/stack/data/engines/llama-server/b12589/llama-server
W=$HOME/scratch/maipai-weights/judge-eval
name=$1; port=$2; model=$3; ctx=$4; shift 4
exec $B --model "$model" --port $port -c $ctx --host 127.0.0.1 -fa on -ngl all --reasoning off -ub 1024 --no-webui --metrics --jinja --cache-reuse 256 --cache-ram 1024 --checkpoint-min-step 0 --ctx-checkpoints 8 -ctk q8_0 -ctv q8_0 "$@" > $W/logs/$name.log 2>&1
