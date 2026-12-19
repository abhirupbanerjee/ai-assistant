# Data catalogue

The nine sheets below describe the original pilot workbook. Read the reporting register and source corrections alongside its open legal questions. Only D03 contains observations. The eight rows of synthetic returns use the recalculated workbook values. The two ALL rows are reconciliation checks. Exclude them when aggregating.

## Other reporting routes

| ID | Route / record | Direction | Trigger / timing | Source ID | Verification boundary | Dataset |
| --- | --- | --- | --- | --- | --- | --- |
| R01 | Suspicious transaction report (STR) | Reporting institution → FIU | Suspicion; exact trigger and clock unresolved | S02 | Check FTRA s25 and regulations; no fixed SLA inferred | D01 |
| R02 | Immediate disclosure | Inbound; confirm statutory recipients | Event driven; separate from quarterly return | S03; G02 | Check property and transaction triggers, recipients and timing separately | D02 |
| R03 | Terrorist property report (TPR) | Financial institution → FIU | Quarterly, including nil | S03 | FIU cites ATA 2018 s70(3); confirm current notice before assigning close | D03 |
| R04 | Information request | FIU → requested party | On request | G03 | Authority, scope, service and response deadline unresolved | D04 |
| R05 | Information response | Requested party → FIU | Match to request, not a new STR | G03 | Do not apply a default deadline | D04 |
| R06 | Confidential handling | Internal control | Throughout processing | S02; G01 | Prototype excludes identifiers, narratives and attachments; verify legal restrictions | D05 |
| R07 | Operational and strategic analysis | FIU internal | Separate work products | G03 | Proposed categories, not statutory counts | D06 |
| R08 | Domestic dissemination | FIU → competent authorities | Separate from receipt | G03 | Confirm lawful recipients and tests; no automatic forwarding | D07 |
| R09 | International exchange | FIU ↔ overseas counterparts | Separate direction and basis | G03 | Confirm consent and onward-use conditions | D07 |
| R10 | Annual accounts and audit | FIU financial governance | Annual cycle to verify | S01; G04 | Confirm preparer, auditor, recipients and time limits | D08 |
| R11 | Parliamentary reporting | Parliamentary route under review | Do not equate with case dissemination | G04 | Confirm tabling party, report contents, timing and intermediary | D08 |
| R12 | Budget estimates | Ministerial route under review | Budget cycle; not accounts | G04 | Verify Minister, submission duty, dates and approval path | D08 |
| R13 | Annual activity reporting | FIU outward governance route to verify | Annual; separate from audit | G04 | Check Minister and Parliament roles against enacted text | D08 |

## Sources

| Source ID | Authority / source | Date / version | Official link | Evidence observed 2026-12-19 \| time unavailable | Limit / status |
| --- | --- | --- | --- | --- | --- |
| S01 | The Bahamas Official Gazette \| Financial Intelligence Unit Act, No. 54 of 2023 | Assent 8 Dec 2023 | http://laws.bahamas.gov.bs/cms/images/LEGISLATION/PRINCIPAL/2023/2023-0054/2023-0054_1.pdf | Preamble: repeal and replacement; s1(2) commencement by ministerial Gazette notice; s3 continuation | Indexed extract only. Notice and subsequent amendments not verified. |
| S02 | Central Bank of The Bahamas \| AML/CFT/CPF Guidelines for supervised financial institutions | Issued 1 May 2009; revised 19 Mar 2026 | https://www.centralbankbahamas.com/viewPDF/documents/2026-03-20-10-50-05-Guidelines---AML-CFT-CPF-Supervised-Financial-Institutions.pdf | Scope: supervised institutions should also follow FIU STR guidance; references Act and regulations | Regulator guidance only; not a universal filing rule. |
| S03 | Bahamas FIU \| caseKonnect Overview | URL path Apr 2024; issue date unconfirmed | https://www.fiubahamas.org.bs/wp-content/uploads/2024/04/caseKonnect-Overview.pdf | Terrorist Property Report: ATA 2018 s70(3); whether or not property held or controlled; quarter-end and grace to 15th referenced | Training extract, not a current notice or statutory consolidation. |
| S04 | Bahamas FIU \| caseKonnect User’s Guide landing page | Undated | https://www.fiubahamas.org.bs/casekonnect-user-guide | Official guide listing | No current filing window established by listing. |
| P01 | Coral \| private project instruction | Project v3; current request |  | Synthetic counts, K05/K06 definitions and strict K05 threshold only | Not law, actual performance or a regulator benchmark. |

## Datasets

| ID | Logical dataset | Synthetic grain | Route IDs | Source / gap | KPI IDs | Scope |
| --- | --- | --- | --- | --- | --- | --- |
| D01 | STR intake | Quarter × sector | R01 | S02; G01 | K01 | Counts only |
| D02 | Immediate disclosures | Quarter × sector × trigger class | R02 | G02 | K02 | Not TPR receipts |
| D03 | Quarterly TPR coverage | Quarter × sector × fixed snapshot | R03 | S03; P01; G02 | K05; K06 | Only populated dataset |
| D04 | Request activity | Quarter × direction × status | R04; R05 | G03 | K03 | Requests separate from replies |
| D05 | Handling controls | Quarter × control class | R06 | G01; G03 | K04 | No event logs |
| D06 | Analysis outputs | Quarter × output type | R07 | G03 | K07 | No case material |
| D07 | Exchange totals | Quarter × domestic/foreign × direction | R08; R09 | G03 | K08 | No destinations or content |
| D08 | Governance milestones | Fiscal period × deliverable × stage | R10; R11; R12; R13 | S01; G04 | K09 | No report content or live finances |

## Fields

| Dataset | Field / expression | Type | Meaning / validation | Reference |
| --- | --- | --- | --- | --- |
| D03 | Quarter | Text | Calendar test quarter; not a statutory period determination | P01 |
| D03 | Sector | Category | Synthetic sector; no real institution register | P01 |
| D03 | Expected | Integer ≥0 | Distinct expected institution-quarter obligations including nil filers | K05; K06 |
| D03 | By close | Integer ≥0 | Expected obligations with first valid TPR in window by confirmed close, inclusive | K05 |
| D03 | Received | Integer ≥0 | Expected obligations with any valid TPR by snapshot, including late | K06 |
| D03 | Window status | Enum | TEST assumes confirmed close; unconfirmed suppresses K05 and flag | G02 |
| D03 | Snapshot | Label | One fixed synthetic snapshot per quarter after close; no actual timestamp supplied | P01 |
| D03 | Quality | Enum | Require whole counts 0 ≤ by close ≤ received ≤ expected; totals require passing sectors | P01 |
| D03 | K05 / K06 | Decimal fraction | Use ratios of sums, not average sector rates; zero denominator N/A | P01 |
| D03 | Pilot flag | Text | Compare unrounded K05 only; no delivery or workflow | P01 |
| D01 | STR count | Integer ≥0 | Distinct reports; exclude duplicates and amendments | K01 |
| D01 | Particulars check status | Category | Unverified: validate parties, account, dates, amount/currency, nature, reasons, attempted status against prescribed text; do not store values | G01 |
| D01 | Timing check status | Category | Do not infer fixed hours or start event until verified | G01 |
| D02 | Disclosure count | Integer ≥0 | Distinct event disclosures, not quarterly filings | K02 |
| D04 | Open requests | Integer ≥0 | Outstanding at period end; exclude closed or cancelled | K03 |
| D05 | Control exceptions | Integer ≥0 | Confirmed synthetic exceptions only | K04 |
| D06 | Completed products | Integer ≥0 | Count final versions only by type | K07 |
| D07 | Outbound exchanges | Integer ≥0 | Completed outbound transmissions only, by channel class | K08 |
| D08 | Completed milestones | Integer ≥0 | One per deliverable and completed stage per fiscal period | K09 |

## KPI definitions

| ID | Proposed measure | Unit | Calculation / inclusion rule | Proposed owner / view | Period / scope | Dataset | Basis |
| --- | --- | --- | --- | --- | --- | --- | --- |
| K01 | STR intake | Reports | Count distinct new STRs received; exclude revisions | A01 / V01 | Quarter × sector | D01 | Design |
| K02 | Immediate disclosures | Disclosures | Count distinct event disclosures; exclude periodic TPR | A01 / V01 | Quarter × trigger class | D02 | Design |
| K03 | Open information requests | Requests | Count outstanding at cutoff, not messages or replies | A01 / V01 | Quarter end | D04 | Design |
| K04 | Handling exceptions | Exceptions | Count confirmed control exceptions once | A02 / V02 | Quarter × class | D05 | Design |
| K05 | Quarterly TPR window coverage | % | First valid by confirmed close / expected incl nil; one per expected obligation. Flag strictly below 90% only. | A02 / V02 | Quarter × sector or pooled quarter | D03 | Coral P01 |
| K06 | Quarterly TPR receipt coverage | % | Any valid received by snapshot / expected incl nil; count once even if revised. No pilot flag. | A02 / V02 | Same cohort as K05 at snapshot | D03 | Coral P01 |
| K07 | Completed analyses | Products | Count distinct completed products; separate strategic and operational | A03 / V03 | Quarter × type | D06 | Design |
| K08 | Outbound exchanges | Transmissions | Count completed outbound only; split domestic and international | A03 / V03 | Quarter × channel class | D07 | Design |
| K09 | Governance milestones | Stages | Count distinct stages completed per deliverable; no statutory timeliness inference | A04 / V04 | Fiscal period | D08 | Design |

## Roles

| Role code | User view | View ID | Proposed access only |
| --- | --- | --- | --- |
| A01 | Intake reviewer | V01 | Synthetic aggregates, read only |
| A02 | Coverage reviewer | V02 | Synthetic quality and coverage, no external alerts |
| A03 | Analysis reviewer | V03 | Aggregate outputs only, no exchange capability |
| A04 | Governance reviewer | V04 | Milestone counts only, no approval or filing |
| A05 | Executive reviewer | V05 | Quarter totals only; no drill-through |

## Views

| View ID | Role | View | Datasets | KPIs | Boundary |
| --- | --- | --- | --- | --- | --- |
| V01 | A01 | Inbound and requests | D01; D02; D04 | K01; K02; K03 | Unpopulated; distinguish zero from unknown |
| V02 | A02 | TPR and control review | D03; D05 | K04; K05; K06 | Only D03 populated; flag K05 only |
| V03 | A03 | Analysis and exchange | D06; D07 | K07; K08 | No case details |
| V04 | A04 | Governance stages | D08 | K09 | No inferred deadlines |
| V05 | A05 | Quarter comparison | D03 | K05; K06 | Pooled synthetic totals; no publication |

## Synthetic TPR

| Quarter | Sector | Expected | By close | Received | Window status | Snapshot | Quality | K05 fraction | K06 fraction | K05 pilot | After close | Missing |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 2026 Q2 | Banks | 10 | 10 | 10 | TEST | Q2-test | OK | 100.0% | 100.0% | CLEAR | 0 | 0 |
| 2026 Q2 | Insurers | 6 | 5 | 6 | TEST | Q2-test | OK | 83.3% | 100.0% | FLAG | 1 | 0 |
| 2026 Q2 | Gaming | 4 | 3 | 4 | TEST | Q2-test | OK | 75.0% | 100.0% | FLAG | 1 | 0 |
| 2026 Q2 | ALL | 20 | 18 | 20 | TEST | Q2-test | OK | 90.0% | 100.0% | CLEAR | 2 | 0 |
| 2026 Q3 | Banks | 10 | 9 | 10 | TEST | Q3-test | OK | 90.0% | 100.0% | CLEAR | 1 | 0 |
| 2026 Q3 | Insurers | 6 | 5 | 5 | TEST | Q3-test | OK | 83.3% | 83.3% | FLAG | 0 | 1 |
| 2026 Q3 | Gaming | 4 | 2 | 3 | TEST | Q3-test | OK | 50.0% | 75.0% | FLAG | 1 | 1 |
| 2026 Q3 | ALL | 20 | 16 | 18 | TEST | Q3-test | OK | 80.0% | 90.0% | FLAG | 2 | 2 |

## Verification gaps

| ID | Subject | Unresolved primary evidence | Prototype decision | Source leads |
| --- | --- | --- | --- | --- |
| G01 | STR | Verify amended FTRA s25, regulations, prescribed particulars, attempted transactions, timing, confidentiality and tipping-off | No compliance clock or mandatory field assertions | S02; S04 |
| G02 | Immediate vs quarterly | Obtain updated ATA s70, amendments, regulations and dated filing notices. Reconcile quarter end vs grace to 15th; check immediate duties independently. | Do not hard-code grace. TEST = assumed confirmed close only. Nil included. | S03 |
| G03 | FIU powers | Verify commencement and amendments, request powers, secrecy, analysis, exchange tests and authorised recipients | No real collection, exchange, jobs or external notifications | S01 |
| G04 | Governance | Verify annual accounts, audit, report, parliamentary tabling and Minister budget provisions, dates and amendments | No workflow, due dates, approvals or publication | S01 |
