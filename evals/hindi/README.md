# Hindi claim set (synthetic)

The claims pack has no Hindi pages, so this set was made to measure the Hindi bonus. `CLM-H01` is a claim for an
existing policy member (STH2400074) with a typed Hindi bill, a typed Hindi discharge summary whose dates use
Devanagari digits (०१/१२/२०२६), a **handwritten Hindi prescription**, and an English ID card. Pages are rendered
from `src/*.html` (Noto Sans Devanagari and the Kalam handwriting font).

Expected answer by construction: approve, INR 26,700 (INR 27,000 billed, minus INR 300 attendant diet under 5.1).

```bash
npm run eval -- --set hindi            # offline, from the committed cache
npm run eval -- --set hindi --record   # live read
```
