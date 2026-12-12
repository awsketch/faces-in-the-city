# inbox/

Put the session ZIP from the builders page (**Export ZIP**) here, or single snapshots (all figures mixed, any number).
ZIPs are unpacked first and then moved to `inbox/.unpacked/`.
The next build (`node tools/build.mjs`, run by push) moves each one to its figure:

- `<figure>--ref--<date>.jpg`     → `figures/<figure>/photos/` (match photo)
- `<figure>--test--<date>.jpg`    → `figures/<figure>/tests/`  (checked: would it unlock?)
- `<figure>--nothere--<date>.jpg` → `figures/<figure>/tests/`  (checked: must stay locked)

Files it can't place stay here with a warning. Photos in this folder are never pushed.
