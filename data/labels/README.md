# Category labels (training data)

`labels.jsonl` — one JSON object per line, produced by `scripts/export-labels.ts` (re-run to refresh).

| field | meaning |
|---|---|
| `house`, `external_id` | item key |
| `title`, `description` (≤600 chars), `image_url` | model input (first image; image bytes are NOT stored here) |
| `label` | allarop taxonomy key (`main/sub`), set **only** when `status = approved` |
| `status` | `approved` (≥3 of 4 models agree, or Sonnet breaks a 2-vote tie), `majority`, `disputed` |
| `votes` | per-model answers: `nemotron` (NVIDIA), `gemma4` (Google), `luna` (OpenAI gpt-6-luna), `qwen4` (Alibaba, local; only asked when the three hosted models disagree), `sonnet` (Anthropic, tiebreak) |
| `label_source` | `consensus4` / `consensus5-sonnet` |

Use for training: take `status = approved` rows as labels; `majority`/`disputed` are the hard cases and are **not** gold. Build a held-out test set that is human-checked before training. Approved rows are biased toward easy items.

## Caveats
- Item text and image URLs belong to the auction houses; this file is a research snapshot of what allarop displays.
- Labels are model outputs. Some providers' terms restrict using their outputs to train other models; `votes` records who voted so those rows/votes can be filtered (`luna` = OpenAI, `gemma4` = Google). Check terms before training.
