# Track: Refresh published stacked PRs and explain routed fixes exactly once

Track: product

Scope boundary: The operator chose the full routed repair and reviewer notification path for intact published stacks in #3269, option A on 2026-12-25. Reuse selected work from the parked implementation #3579 in three independently verified children, activating only in the last. Preserve the block on unplaced leaf work (#3860), existing protections on unrelated rewrites, and ordinary single-PR behavior. Exclude adoption after a partial merge (#3268).

Reviewers need to understand what changed after review, and operators need to resume safely after interruption. One large implementation PR would avoid internal restacks but combine push authority, comments and activation in one review. The chosen split isolates each risk with a stable file owner.

Verified at 1d070e9e33: publishedStackRefusal prevents admission and routed exit. The parked implementation at 4eb0afba16 still has eight open findings and its cross-flow proof pending. No parked branch or completion evidence is an execution baseline. No unverified scope assumption remains.
