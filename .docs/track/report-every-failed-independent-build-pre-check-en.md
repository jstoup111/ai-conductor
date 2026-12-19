# Track: Report every failed independent BUILD pre-check entry

Track: product

Scope boundary: Opt in to running all independent pre-check entries serially and reporting all failures by position and complete command. Bound the opt-in count and combined command size. Preserve existing defaults, aggregate execution, and both BUILD gates. No repository adoption or automatic correction.

Project maintainers gain a configuration choice and operators see failures formerly hidden by earlier errors.
