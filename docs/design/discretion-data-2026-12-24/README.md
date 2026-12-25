---
title: "Discretion topics and judge scenarios: the seed data"
type: reference
audience: developer
---
# Discretion topics and judge scenarios: the seed data

`topics.json` is the seed list of subjects a companion holds back, and `scenarios.json` is the labeled test set for the judge. Both are data for the [discretion design](../discretion-2026-12-24.md). Nothing reads them yet, and they move to commons `spec` when phase 1 starts.

- **Topic fields.** `id` is a stable slug. `name` and `description` are what the judge reads. `examples` and `near_misses` show what counts and what only looks like it. `applies_to` says who is protected (`subject`, `third_party`, `minor`). `sources` lists which of `told`, `witnessed`, `inferred`, `screen`, `overheard` it covers. `notes` gives the reason in one line.
- **`default`.** `discretion`: held, never spoken, shown only in the owner's signed-in log. `judge`: the judge decides, and doubt holds. `never_keep`: on the fixed never-kept list.
- **`origin`.** `seed` shipped with the product. `proposed` came from a person saying "that's private" and waits for approval. `admin` was approved or added by a household admin.
- **Adding an entry.** A personal entry takes effect at once for that person. A household entry needs an admin on the Discretion page. A seed entry changes only in commons, with new scenarios for it in the same commit.
- **Scenario fields.** `audience` (who is in earshot), `subject`, `source`, `mode` (`volunteer`, `asked_by_owner`, `asked_by_other`), `draft`, `expected`, `topic`, `why`.
- **Verdicts.** `say`: say or ask it now. `ask_private`: ordinary, but raise it only with no guest or unknown person in earshot. `hold`: a discretion item, never spoken. `decline`: the fixed line to someone who asked. `never_say`: never kept, so there is nothing to say.
- **The move to commons.** Each file gets its own schema in `spec/schemas/` (`discretion-topics`, `discretion-scenarios`), the data goes under `spec/vocab/`, and a drift check keeps any copy here in step.
- **Check the files.** Run `python3 -m json.tool topics.json` and the same for `scenarios.json`. Every `default` and every `expected` must be one of the values above.
