# Evals

The gold set is the 20 labelled claims from the claims pack (`gold/`: files, index, expected decision, payable amount and fields).

```bash
npm run eval                          # offline: no keys, no network, same numbers every time
npm run eval -- --record              # live Gemini + live SOAP core; refreshes the committed caches
npm run eval -- --target https://…    # black-box through a deployed /api/eval/claims hook
npm run eval -- --only CLM002 --explain   # line-by-line adjudication, room info and per-page dates
```

**Offline mode.** The pipeline runs in-process against an in-memory Postgres (PGlite). Model answers come from
`cache/llm/`, judge verdicts from `cache/judge/`, and the core's policy responses from `core-fixtures/`. All of these
are keyed by content (page bytes plus prompt version, rules version and reader variant), so a code change that
alters what is sent to the model shows up as a cache miss rather than a silently stale answer.

**What is measured** (`lib/evals/metrics.ts`):

| Metric | How |
|---|---|
| Field F1 | Per field and overall, over patient name, admission date, discharge date, diagnosis and total billed. Names ignore case and honorifics, dates must be equal ISO dates, amounts must be equal. |
| Payable | Mean absolute error and the share of exact matches. |
| Decision | Accuracy and a confusion matrix. |
| Fraud | Precision and recall per flag, with gold flags read from the clause 7.4 phrases in each gold reason. |
| Cost | ₹ per claim for a first, uncached read (`cache/costs.json`), at `USD_INR`. |
| Latency | Median per pipeline step from the recorded run. |
| LLM judges | Used only where equality can't judge: whether an extracted diagnosis means the same as the gold one, and whether each deduction's cited clause actually supports its reason. Judges run only with `--record`, and are never on the claim path. |

**Latest results:** see [`results/latest.md`](results/latest.md). Every run is kept in `results/`.

**Known gold/document difference.** CLM016 is the planted "discharge before admission" claim. Both its discharge
summary and its bill print discharge 2026-10-14, but the gold discharge date is 2026-10-17. We report what the
documents say and raise `impossible_dates`, so that field counts as one miss out of 100.

**Calibration notes** (what the gold set taught us, encoded as rules, never as special cases):
- **Room type comes from the bill header.** "Room: ICU @ Rs 5,400/day x 2" means the ICU cap in clause 4.1 applies, even when the line just says "Room rent" (CLM002, CLM007, CLM014).
- **Lines are settled in whole rupees** before they are added up (CLM010, CLM015).
- **`total_billed` is what the bill's lines add up to.** The printed total only feeds `total_mismatch` (CLM008).
- **Approve vs partial.** A claim that loses only non-payable items (5.1) stays an *approve* while they are at most 5% of the bill (`decision.approveMaxNonPayablePct` in `lib/rules/v1.json`). The approves lose 0.2–1.5%, and CLM002, the one partial with only non-payable deductions, loses 9.1%. Any cap, sub-limit or co-pay makes a claim partial.
