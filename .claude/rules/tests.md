---
paths:
  - 'src/**/*.spec.ts'
  - 'test/*.e2e-spec.ts'
---

# Tests that expect nothing to happen

- A test that expects nothing to happen (not carried, not resolved, not sent) uses a fixture that would produce the action without the one excluded trait. If anything else also excludes it, the test cannot fail.
