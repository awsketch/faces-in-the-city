# inbox/

Put snapshots from the builders page here (all figures mixed, any number).
The next build (`node tools/build.mjs`, run by push) moves each one to its figure:

- `<figure>--ref--<date>.jpg`     → `figures/<figure>/photos/` (match photo)
- `<figure>--test--<date>.jpg`    → `figures/<figure>/tests/`  (checked: would it unlock?)
- `<figure>--nothere--<date>.jpg` → `figures/<figure>/tests/`  (checked: must stay locked)

Files it can't place stay here with a warning. Photos in this folder are never pushed.
