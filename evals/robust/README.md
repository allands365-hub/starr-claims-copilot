# Robustness set (degraded copies of gold claims)

Hidden claims will not look exactly like the pack. This set re-makes 12 gold claims as worse phone photos,
one kind of damage per claim, so a failure points at its cause: **sideways** and **upside-down** (rotation baked
into the pixels, no EXIF tag), **skewed** 4°, **blurred**, **low-res** (520 px wide, JPEG quality 30) and **dim**.
Expected answers are the gold answers. Regenerate with `npx tsx scripts/make-robust-set.ts`.

Result (recorded 23 Dec 2026): 12/12 decisions, 12/12 exact payable amounts, field F1 98.3% (the one miss is
CLM016's discharge date, which no document prints; see ../README.md), fraud precision/recall 100/100.

```bash
npm run eval -- --set robust            # offline, from the committed cache
npm run eval -- --set robust --record   # live read
```
