# Complexity: Recovery command diagnostics

Tier: S

One command family, one argument parser and an existing pre-dispatch branch plus help copy. One task can carry the parser, executable proof and documentation. No change to valid flags, persisted state, spending limits, authority or architecture. Naming each malformed input requires handling multiple validation branches, correcting the currently ignored options, executable routing and help, beyond a localized hotfix.
