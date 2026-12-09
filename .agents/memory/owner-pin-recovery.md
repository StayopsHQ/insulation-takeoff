---
name: Owner PIN recovery
description: The Insulation app's single-user password recovery boundary.
---

Recovery uses a Cloudflare Worker secret rather than email. It resets only the first-created administrator account; it does not let the PIN reset team-member accounts.

**Why:** The user requested one private owner PIN, no email delivery, no additional recovery provider, and no migration or deployment without separate approval.

**How to apply:** Keep the PIN out of source, browser-visible configuration, logs, and chat. Require a strong configured value, limit attempts using existing login-rate-limit storage, and revoke the administrator's sessions after reset. Do not broaden recovery to other accounts or reintroduce email without approval.
