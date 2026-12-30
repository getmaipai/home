---
title: "Test hub: connect a client"
type: reference
audience: developer
---

# Test hub: connect a client

Start a private hub with demo data, make a limited key, and send a text chat turn from your own client. The hub listens on this computer only, on a port between 8800 and 8899.

## Commands

```bash
bash scripts/test-hub.sh start
bash scripts/test-hub.sh key
bash scripts/test-hub.sh url
bash scripts/test-hub.sh stop
```

- `start` wraps `bash scripts/dev.sh start --own`: the demo household, a dev data folder under `data/dev/`, never the family's data.
- `key` makes a new key and prints it once. It expires in 7 days. Withdraw it with `bash scripts/test-hub.sh key --revoke <id>`.
- `bash scripts/test-hub.sh --self-test` runs the whole contract below on a fresh demo household, then stops the hub. It wipes the earlier demo data and refuses to run while the test hub is running.

The model runs in the Stack on the same computer. Without a running Stack, chat answers that the engine is unavailable.

## Sign in

Send the key as a bearer token. There is no other sign-in step.

```
Authorization: Bearer <key>
```

The key has one permission, `turn`: it sends chat turns as the demo person Sage, and nothing else. It cannot read settings, people or files. A missing, wrong, expired or withdrawn key gets `401`.

## Send a text turn

`POST /v1/chat/completions` with JSON. The base address is what `url` prints, for example `http://127.0.0.1:8804`.

```bash
curl -N "$URL/v1/chat/completions" -H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' \
  -d '{"model":"maipai","stream":true,"messages":[{"role":"user","content":"Say hello."}]}'
```

- The hub reads only the last `user` message. It keeps the conversation itself, so earlier messages you send are ignored.
- Turns are answered as speech: short, plain text.
- A conversation continues until 30 minutes pass without a turn.
- Too many turns get `429`. A body over 256 KiB is refused.

## Read the stream

With `"stream": true` the answer is server-sent events:

1. `data: {"choices":[{"delta":{"role":"assistant"}}]}`
2. `data: {"choices":[{"delta":{"content":"..."}}]}`, one or more times. Join the `content` values in order.
3. `data: {"choices":[{"delta":{},"finish_reason":"stop"}]}` (`content_filter` when a safety check ended the answer).
4. `data: [DONE]`

With `"stream": false` you get one JSON body with `choices[0].message.content`.

## Answer an approval card

Some actions are asked about before they happen. Over this door the card is the answer text: a question that ends the turn. Your next turn answers it.

| Turn you send | Answer you get |
| --- | --- |
| `Remind Marlow to take out the bins at 6 pm.` | `Set a reminder for Marlow?` |
| `yes` | The reminder is set, and the answer says so. |

- Answer with `yes` or `no` as the very next turn, within 15 minutes. Any other turn leaves the card unanswered.
- The door has no card object, no card id and no buttons. A client that shows its own buttons sends `yes` or `no`.
- The signed-in endpoints under `/api/approvals` are not open to this key.
