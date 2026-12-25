# Engineering and QA reports

This directory contains historical verification artifacts. The current developer-facing setup and configuration guidance lives in the root [README](../../README.md) and [configuration reference](../../CONFIGURATION.md); the release history lives in [CHANGELOG](../../CHANGELOG.md).

| Report | Scope |
| --- | --- |
| [RC3 reproduction and remediation](RC3_REPRODUCTION_AND_REMEDIATION_REPORT.md) | Reproductions, fixes, regression coverage and current RC3 release gates. |
| [RC3 external security review brief](RC3_EXTERNAL_SECURITY_REVIEW_BRIEF.md) | Scope, threat model, priority attack surfaces, reproduction commands and required reviewer output. |
| [Deep QA report](QA_DEEP_REPORT.md) | Historical Gemini audit findings and RC3 follow-up disposition. |
| [QA remediation report](QA_REMEDIATION_REPORT.md) | Earlier remediation notes from the hardening cycle. |
| [RC2 verification](RC2_VERIFICATION_REPORT_2026-12-25.md) | RC2-specific verification snapshot. |
| [Reverification report](REVERIFICATION_REPORT_2026-12-25.md) | Earlier verification rerun and notes. |
| [RC2 reproduction results](RC2_AFTER_REPRO.json) | Machine-readable RC2 reproduction output. |
| [RC2 Doctor output](RC2_DOCTOR.json) | Machine-readable RC2 Doctor snapshot. |

These reports are point-in-time evidence, not a substitute for checking the current branch, commit and CI result. Always prefer the latest CI run and the current RC3 remediation report when evaluating release readiness.
