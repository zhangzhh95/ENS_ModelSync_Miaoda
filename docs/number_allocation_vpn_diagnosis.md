# Number allocation request diagnosis (2026-10-15)

## Observed production failure

- Release commit: `8cba0de327dc1899708425127d97eda09c50827e`.
- At 16:22:09, 16:22:22 and 16:22:34 (Asia/Shanghai), browser request logs
  contained only `modelType`, `count` and `requestKey`. All three target IDs
  were absent before the requests reached the gateway.
- Representative trace: `041b097d2ce871f3611a68188acab539`.
- The service reached `loadTarget` with undefined project/system IDs. Drizzle
  produced `WHERE p.id= AND s.id=`, causing PostgreSQL error `42601` and HTTP 500.
- Identity lookup completed on this representative trace. Other requests in
  the same time window had identity conversion failures; those are separate
  observations and do not prove the cause of this allocation failure.
- The user reports all three selectors displayed selected values, and that
  the failure occurs with VPN enabled but not with VPN disabled.

## Correction

- Submit number allocation as a form, using the named select controls' actual
  values at submission time. Do not rely exclusively on React state, which
  can differ from browser-restored form values.
- Validate each selected ID, active configuration and parent relationship.
  A missing subsystem must not silently become system-level allocation.
- Log `number_target_state_recovered` when actual control values differ from
  component state, allowing follow-up diagnosis without logging credentials.
- Validate target IDs before backend SQL. Preserve optional system-level
  semantics for existing callers of `loadTarget`.
- Prevent concurrent clicks while an allocation request is in progress.

## Verification boundary

The missing-parameter SQL failure is proven by the production trace. The VPN's
specific role in causing form/state divergence has not been reproduced.
Regression tests cover actual form snapshots, missing/invalid IDs, explicit
system-level selection, stale configuration and mismatched hierarchy.
An authenticated VPN-on/VPN-off browser retest remains necessary to confirm
the user's original trigger after deployment. Do not report that comparison
as completed based only on unit tests or a successful release.
