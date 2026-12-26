# Intake origin: refresh-published-stacked-prs-and-explain-routed-f

Source-Ref: jstoup111/ai-conductor#3269
Owner: jstoup111

<<< INBOUND sourceRef=jstoup111/ai-conductor#3269 digest=b9550a90fe080afea32bf6172c9de7ce2800371791155342871cce6776106c83 >>>
## Desired outcome

- When a routed fix changes an already-published child, that child's PR gets a comment saying what changed and why: the finding, and the routing decision that placed it there.
- The comment is posted once per routed fix. A resumed or retried routing does not post duplicates.
- Children that were not changed get no comment. Unpublished children and single-PR features see no comments.
- The comment goes through the guarded GitHub operation path and appears in the operation audit.
<<< END INBOUND >>>
