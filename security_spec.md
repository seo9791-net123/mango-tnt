# Firestore Security Specification (Phase 0 TDD)

## 1. Data Invariants
1. `/site_config/main`: Publicly readable via single-document `get` (`list` disabled). Only verified admin users (`isAdmin()`) can create or update `/site_config/main`, with `updatedAt == request.time`, `updatedBy == request.auth.uid`, and strict key/type/size checks.
2. `/visitor_stats/total`: Only verified admins can `get` the total visitor count. Unauthenticated visitors can initialize (`count == 1`) or atomically increment (`incoming.count == existing.count + 1`) with `updatedAt == request.time`. Arbitrary overwrites, decrements, or deletions are denied.
3. `/visitor_daily/{dateKey}`: `dateKey` must match `^[0-9]{4}-[0-9]{2}-[0-9]{2}$`. Only verified admins can `get` daily counts. Visitors can initialize (`count == 1`, `dateKey == path`) or atomically increment (`incoming.count == existing.count + 1`, `dateKey` immutable) with `updatedAt == request.time`.
4. `/admins/{uid}`: Readable only by the authenticated owner or an admin; client writes are denied.
5. `/test/connection`: Read-only `get` for startup connectivity check.

## 2. Adversarial Payloads Blocked ("Dirty Dozen")
1. Unauthenticated `setDoc` / `updateDoc` on `/site_config/main` -> `PERMISSION_DENIED` (`isAdmin()` fails).
2. Authenticated non-admin user updating `/site_config/main` -> `PERMISSION_DENIED`.
3. Spoofed admin email with `email_verified: false` -> `PERMISSION_DENIED`.
4. Shadow field injection (`extraField: true` or `isAdmin: true`) on `/site_config/main` -> `PERMISSION_DENIED` (`hasOnly` check).
5. Client-forged `updatedAt` timestamp on `/site_config/main` -> `PERMISSION_DENIED` (`updatedAt == request.time`).
6. Oversized `download_url` (> 2048 chars) or `html_data` (> 200 keys) -> `PERMISSION_DENIED`.
7. Unauthenticated `get` or `list` on `/visitor_stats/total` or `/visitor_daily/2026-12-05` -> `PERMISSION_DENIED`.
8. Arbitrary jump increment on `/visitor_stats/total` (`count: 99999`) -> `PERMISSION_DENIED` (`count == existing.count + 1`).
9. Decrementing `/visitor_daily/2026-12-05` (`count: 0`) -> `PERMISSION_DENIED`.
10. Invalid `dateKey` path poisoning (`/visitor_daily/invalid-key-with-1kb-junk`) -> `PERMISSION_DENIED` (`isValidDateKey`).
11. Mutating `dateKey` inside `/visitor_daily/2026-12-05` during update -> `PERMISSION_DENIED` (`affectedKeys().hasOnly(['count', 'updatedAt'])`).
12. Deleting `/site_config/main`, `/visitor_stats/total`, or `/visitor_daily/*` -> `PERMISSION_DENIED`.
