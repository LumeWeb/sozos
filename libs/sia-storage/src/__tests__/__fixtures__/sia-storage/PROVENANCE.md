# Test-only Sia Storage consumer fixture

Upstream: https://github.com/SiaFoundation/sia-storage-app
Commit: `e649e717d1e73e97241030acc48bff01b0c25e8d`
License: upstream LICENSE copied here (MIT).

fileMetadata.ts and contentHash.ts are actual upstream source; only imports changed to local files/shim. files.ts extracts the upstream FileMetadata and related kind/hash types, and adds `| undefined` to four optional fields so the extracted types compile under `exactOptionalPropertyTypes` — the decoder assigns them from a partial parse. logger.ts is a no-op test shim. Runtime schema dependency: existing pinned zod 4.4.3 (lockfile); no runtime fetch or workspace-absolute imports. The decoder includes the actual completeness predicate used by syncDownEvents.ts to admit files (lines 356–368). Source bytes verified against git show at the commit before copying. SHA-256 of original source:

- `packages/core/src/encoding/fileMetadata.ts`: `5d8b88e8c1bc72740a27294a6f3e92b1fd4686d15d1e5e5501c8c4ed04be8340`
- `packages/core/src/lib/contentHash.ts`: `3dfcc83226f71f614faaea9f480361b62c7bf283725c91cb0bcdaa2435c56518`
- `packages/core/src/types/files.ts`: `3f3f939b98eddf2016647aa2304e22cf9530aafbbe540fc56bb3f012b47a6d8f`
- `packages/core/src/services/syncDownEvents.ts`: `bf2bc53e2b578206eb1700fe4b0eccdb4b740b6fd5dc59adad70f9eefe8c77e0`
- `LICENSE`: `2b2dc0f7383f8202c1af2d3a1791066830e2ac86f59d714f99882bc5f8653e89`

Acceptance here proves source-contract compatibility only, never deployed/native sync.
