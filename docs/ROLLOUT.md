# Discovery and rollout plan

## Discovery: what we learnt in week one

| What | What it means for the build |
|---|---|
| 40,000 claims a month, 10–40 pages each, 4-day turnaround, and the regulator wants it faster | Officers spend most of their time reading. The copilot reads; the officer checks. |
| Every limit in the three policies is arithmetic: room-rent cap and proportion (4.1, 4.2), cataract sub-limits (4.3), non-payables (5.1), co-pay (6.1), waiting periods (3.1, 3.2) | All of it can be computed exactly. Only reading the documents needs a model. |
| Member data (plan, date of birth, sum insured, first policy start) lives only in the legacy SOAP core | The core is needed to work out every claim, not just at the end. It is slow (2–6 s) and its sessions expire, hence the shared session and retries. |
| The room type is printed only in the bill header ("ICU @ Rs 5,400/day x 2") | We read it explicitly. It decides which cap applies (3 of the 20 gold claims). |
| The client will change scope mid-week | Rules are versioned data, so a change is a new rules file plus tests plus an eval re-run. |

## Pilot

**Who.** 5 claims officers at one processing hub, for 4 weeks, on cashless and reimbursement in-patient claims under the three retail plans.

| Weeks | Mode | What officers do | Exit criteria |
|---|---|---|---|
| 1–2 | **Shadow** | Officers process claims as today. The copilot runs on the same claims, and its proposals are compared afterwards. | Payable within ₹500 of the officer on ≥ 95% of claims. No missed fraud case that an officer caught. |
| 3–4 | **Assisted** | Officers work from the workbench: they check the highlighted sources, then approve or override with a reason. | Officer agreement ≥ 90%. Turnaround < 1 day. Officers say they would keep it. |
| After | **Scale** | All hubs. Claims with a clean approve and no flags go to a fast lane with sampled review. | Signed off by the claims head and compliance. |

Weekly review with the officers: every override is read and grouped (reading error, rule gap, policy interpretation). Rule gaps become rules-file changes, each shipped with a changelog entry and an eval run.

## Success metrics

| Metric | Today | Pilot target | Where it is measured |
|---|---|---|---|
| Claim turnaround, median | 4 days | < 1 day | /metrics: upload to officer decision |
| Officer time per claim | not measured | −50% | /metrics: ready to decided, plus a time study in week 1 |
| Officer agreement (no override) | n/a | ≥ 90% | /metrics |
| Payable within ₹500 of the final decision | n/a | ≥ 95% | `officer_actions` against the automated result |
| Planted fraud caught | n/a | 100% of planted cases, false alarms < 5% of claims | Fraud precision and recall in the eval, plus officer feedback |
| Field accuracy on the gold set | n/a | F1 ≥ 97% | `npm run eval` (now 99.0%) |
| Cost per claim | officer time | < ₹10 of model spend | /metrics (now about ₹3) |

## Risks

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Officers trust the number without checking it | Medium | High | Every number links to its highlighted source, overrides are one click away, and shadow mode comes first. Agreement above 98% gets a sample audit to check for rubber-stamping. |
| A bad scan, phone photo or handwriting is misread | High | Medium | The reader returns null rather than guessing. A missing bill or date makes the claim a query. Handwritten names don't raise flags. Officers see the page. |
| The rules file is set up wrong | Medium | High | Clause text is extracted from the PDFs by script. Engine tests cover every plan against every clause path. The gold eval runs on every rules change. Versions are dated, and old claims keep their version. |
| The model changes or drifts | Medium | Medium | The model id is pinned, the prompt is versioned, and the cache is keyed by prompt and variant. Re-run the gold eval before any model change. |
| The SOAP core is slow, down, or expires sessions | High | Medium | Shared session renewed proactively, backoff retries, idempotent pushes, and reconciliation. A claim never loses its result because a push failed. |
| Rate limits from the reader | Medium | Medium | Content cache, backoff, and an optional fallback reader (never for Hindi). |
| Gaming the duplicate check (same bill, new claim) | Medium | High | Bill number, same stay and identical page checks across all claims, with evidence. |
| Data leaves India | Low | High | See below. |

## Data residency

| Component | Today (pilot sandbox, synthetic data) | Production |
|---|---|---|
| App and API | Vercel functions, Mumbai `bom1` | Same, or on-prem with Docker Compose |
| Database and documents | Supabase, Mumbai `ap-south-1` | Same, or on-prem Postgres plus MinIO in the insurer's DC |
| Document reader | Gemini API (not region-pinned; acceptable only for the synthetic pack) | Vertex AI Gemini in `asia-south1` (Mumbai) with data residency on, or a self-hosted vision model on-prem |
| Fallback reader | OpenAI (outside India), off by default | Off, or Azure OpenAI in Central India |
| SOAP core | The insurer's system | The insurer's system |
| Logs and audit | Postgres in Mumbai | Same, retained per IRDAI record-keeping rules |

Nothing personal is written to logs outside the database. Model calls carry only the document pages of the claim being read, never other claims.
