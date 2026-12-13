# Refresh release CI and guard consumer migrations

## Technical Approach

Follow decision D5 of the bot-owned release PR ADR. Refresh the generated branch from the
commit used for release attribution, and use the existing migration authoring check to
reject the unsafe commands observed in the 1.7.0 proposal.

## Tasks

1. Exercise release maintenance with a local Git remote. Verify a changed base rebuilds the
   release commit, unchanged inputs preserve the tip, and concurrent or unrelated edits survive.
2. Exercise the migration checker with consumer-relative commands and a feature budget raise.
   Verify it rejects those forms and accepts a harness-rooted refresh and operator guidance.
