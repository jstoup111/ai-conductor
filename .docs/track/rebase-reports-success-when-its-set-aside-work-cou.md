# Track: Detect failed restoration of work after a rebase

Track: technical

Scope boundary: #3824 covers failed autostash restoration after feature replay, including retry and continuation. Stop before subsequent work runs on an unmerged tree, identify the saved work for recovery and preserve successful restoration. Keep the existing Git commands, paused-rebase conflict handling and re-kick cleanup policy.

The approved replay already sets work aside. Validate restoration at completion and use the existing human recovery path when it fails. This preserves the operator's edits without letting a conflict resolver guess their intent. Committing dirty files first would alter feature history and depart from the approved replay. Refusing all dirty trees would also stop clean restorations.

Verified on d19de3f416 in src/conductor/src/engine/rebase.ts and in a local Git 2.53 replay. Git returned zero with an unmerged index and preserved the local edits in a stash. The engine classified a zero exit before inspecting that index. No assumption about the frequency or cause of past daemon incidents is required.
