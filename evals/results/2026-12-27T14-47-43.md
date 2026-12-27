# Gold-set eval — 2026-12-27T14:47Z (offline)

Claims: 20

| Metric | Value |
|---|---|
| Decision accuracy | 100% |
| Payable exact match | 100% |
| Payable mean absolute error | INR 0 |
| Field F1 (overall) | 99.0% |
| Field F1 patient_name | 100.0% |
| Field F1 admission_date | 100.0% |
| Field F1 discharge_date | 95.0% |
| Field F1 diagnosis | 100.0% |
| Field F1 total_billed | 100.0% |
| Diagnosis, judged same/narrower | 100% |
| Citations supporting their deduction (judged) | 100% |
| Fraud flags precision / recall | 100% / 100% (tp 2, fp 0, fn 0) |
| Cost per claim (first read, uncached) | INR 3.06 |
| Median latency fetch | 0.0 s |
| Median latency read | 13.8 s |
| Median latency policy | 9.4 s |
| Median latency reason | 0.0 s |
| Median latency adjudicate | 0.0 s |
| Median latency fraud | 0.0 s |
| Median latency finalize | 0.0 s |
| Median latency push | 0.0 s |
| Median latency reconcile | 0.0 s |

| Claim | Type | Decision (got / gold) | Payable (got / gold) | Flags |
|---|---|---|---|---|
| CLM001 | inpatient | approve / approve | 51300 / 51300 |  |
| CLM002 | inpatient | partial / partial | 29900 / 29900 |  |
| CLM003 | inpatient | partial / partial | 83767 / 83767 |  |
| CLM004 | inpatient | approve / approve | 35700 / 35700 |  |
| CLM005 | inpatient | partial / partial | 33733 / 33733 |  |
| CLM006 | inpatient | approve / approve | 84400 / 84400 |  |
| CLM007 | inpatient | approve / approve | 83900 / 83900 |  |
| CLM008 | inpatient | query / query | 43743 / 43743 | total_mismatch |
| CLM009 | inpatient | partial / partial | 100080 / 100080 |  |
| CLM010 | inpatient | partial / partial | 44145 / 44145 |  |
| CLM011 | inpatient | approve / approve | 114500 / 114500 |  |
| CLM012 | inpatient | partial / partial | 40000 / 40000 |  |
| CLM013 | inpatient | partial / partial | 24000 / 24000 |  |
| CLM014 | inpatient | partial / partial | 56080 / 56080 |  |
| CLM015 | inpatient | partial / partial | 59845 / 59845 |  |
| CLM016 | inpatient | query / query | 40000 / 40000 | impossible_dates |
| CLM017 | inpatient | approve / approve | 131400 / 131400 |  |
| CLM018 | inpatient | partial / partial | 24000 / 24000 |  |
| CLM019 | inpatient | partial / partial | 33522 / 33522 |  |
| CLM020 | inpatient | partial / partial | 35000 / 35000 |  |
