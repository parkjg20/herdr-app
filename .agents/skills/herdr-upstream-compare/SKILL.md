---
name: herdr-upstream-compare
description: Check current herdrdev/herdr-app master for a requested feature or a feature in the local Herdr fork, then compare behavior so the user can choose upstream or keep the customization.
---

# Compare Herdr features with upstream

1. Identify the feature and the behavior the user relies on. Inspect the current branch, working tree, and relevant local commits. Include unstaged and staged changes when they affect the feature. For a feature that only exists as a request, use the requested behavior as the comparison baseline.
2. Resolve the current `refs/heads/master` from `https://github.com/herdrdev/herdr-app.git` with `git ls-remote`. Pin the commit SHA and inspect its tree. Use local objects if available, or use GitHub source at the pinned SHA or a temporary Git checkout outside the working tree. `origin/master` is the fork's branch. If the current upstream head or relevant source cannot be verified, report what is unknown and identify any older snapshot used.
3. Trace the relevant entry points, implementation, defaults, and tests on both sides. Use merged PRs or commit history to explain changes, and confirm the code is reachable on the pinned master before counting it as shipped on that branch. Classify the feature as equivalent, partial, absent, or unverified. Check Windows and macOS behavior, migration for existing settings or data, and interactions with other custom changes where relevant. Distinguish source inspection from native testing.
4. Summarize the user-visible differences, cite upstream with SHA-pinned source links and point to the local files or commits. Explain what switching would preserve or lose, including any required migration, and what maintaining the custom feature entails. Recommend an option with a reason and ask the user to choose between adopting upstream for this feature and keeping the customization. Present a hybrid if a concrete gap justifies it.

Keep the comparison read-only for the working tree and refs. Wait for the user's choice before changing code or integrating upstream. A choice about one feature does not authorize syncing the entire branch. Follow `AGENTS.md` when implementing the chosen option.
