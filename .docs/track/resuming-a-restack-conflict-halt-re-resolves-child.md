# Track: Reuse accepted child resolutions after restack aborts

Track: technical

Scope boundary: jstoup111/ai-conductor#3599. Recover lower-child work across aborted restacks, for automatic and operator-provided tips. Keep matching tips, preserve existing safety checks, re-resolve invalidated results with an explicit reason, and expose the outcome for each child through the existing event stream. Include fresh execution and recovery after conflict, ownership refusal, pre-move refusal and successful rollback.

The operator confirmed approach C on November 8 and selected recovery-first delivery on December 25. The November 15 approval narrows automatic reuse to exact context. Explicit operator tips retain their existing halt-record tolerance. #3599 owns the common implementation. #3632 retains further optimization and reporting after #3861. No fold, publication change, new model, separate telemetry channel or spending report here.

At e0be1a419f (verified, 100%), restack-executor.ts checks a recorded operator tip before replay but does not retrieve a previous automatic acceptance. restack-conflict-record.ts requires the feature's current conflict to match the child, so later conflicts can orphan earlier answers. The shipped #3872 has no withdrawn fold operation. No new product workflow is required.

Chosen M approach: keep accepted results keyed by child and inputs across aborts. Keeping the aborted journal open would complicate replanning and rollback. Deferring all recovery to the combined L build would leave stability blocked on the withdrawn reporting contract. The operator selected the independent first delivery.

Scope check: consumer-facing engine behavior used by stacked projects, provider agnostic, no new skill or registration. Durable Git state authorizes reuse under event-spine exception C. Reuse and invalidation are occurrences on the existing event stream.
