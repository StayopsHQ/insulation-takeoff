---
name: Private correction learning
description: Privacy and safety decisions for learning from review edits
---

Review correction learning belongs to the individual user, never the shared job
or a global model. A teammate's administrative access must not grant access to
another user's teaching examples.

**Why:** The user requested personalized learning while keeping users' examples
isolated, even though jobs and measurements can be shared.

**How to apply:** Keep private examples out of shared measurement metadata.
Distinguish example persistence from the explicit confirmation that saves job
measurements. Clear private caches when identity changes.

Learned numeric changes must remain explicit proposals, not automatic value
substitutions. Repeated category/terminology corrections may apply only when the
new source independently supports them. Explicit new speech takes precedence;
conflicting examples must not override it.

**Why:** A correction to one recording's height, bay count or spacing is not a
rule for future construction measurements.

**How to apply:** Preserve original inputs, show proposed changes and undo,
revalidate with the deterministic engine, and do not count automatic changes or
acceptance of old suggestions as new teaching evidence. Use deterministic
post-processing rather than adding paid model requests or prompt tokens.
