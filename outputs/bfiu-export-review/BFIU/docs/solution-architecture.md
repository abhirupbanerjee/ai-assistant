# Solution architecture

## Current private prototype

The project stores the workbook, slide deck, Word design and reporting register. A separate linked Site has a private hosted preview. The native export identifies revision 12f8b4c1-9205-4f8f-98ad-41619e0b1d81. Its four files contain a static front end and a hosting manifest. The script embeds six synthetic count triples. It does not load the workbook at runtime.

~~~mermaid
flowchart LR
    W[Catalogue workbook] -->|Build time reference| J[Embedded sample in app.js]
    J --> F[Period and sector selection]
    F --> C[Aggregate counts and calculate K05 and K06]
    C --> V[Dashboard and reconciliation]
    V --> Q[Local questions about the visible scope]
~~~

The host supplies visitor sign-in. The manifest records that setting and an empty collection list. The exported files cannot reproduce the host's access controls. The original design references Dev v2. The technical design was saved at record 3 and a test observation at record 4. Treat the older reference as a reconciliation task.

## Proposed operational boundary

1. Intake supplies a controlled obligation register, validity decisions and window evidence. Keep identifiable material outside the dashboard.
2. A validator checks source revision, expected population, permitted sectors and consistent snapshot. Reject duplicates and incomplete batches. Preserve the prior accepted snapshot on failure.
3. A calculation service pins the approved rules to the accepted batch and produces counts, rates and provenance. Version corrections explicitly.
4. A server authorises the requested view before returning data. Give the executive view pooled totals only. Record access, changes, reasons and recovery actions independently.

These are design requirements. The preview does not implement a production ingestion service, role enforcement, audit store or recovery workflow. Use synthetic data until those controls and applicable reporting rules are independently verified.
