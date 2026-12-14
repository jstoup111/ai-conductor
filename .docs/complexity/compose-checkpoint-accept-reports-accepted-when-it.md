# Complexity: Trustworthy Composer checkpoint acceptance

Tier: S

One command can reject an invalid request through its existing error path. The checkpoint and its production change-set adapter already have access to the run record and artifact contents. No change to persistence, providers, authentication, CLI flags, or delivery is needed.

The scope exceeds a hotfix. Clean requests with and without prior acceptance, unrelated dirty files, unreadable evidence and a failing change-set adapter require distinct checks across the command and checkpoint boundaries. The existing digest policy and fail-closed reliability requirement settle the approach.
