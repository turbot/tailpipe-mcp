## Kind: design

PR #9 (Dependabot, `dependabot/npm_and_yarn/multi-790e0dac6c`, head ff11b4f) cannot be cleared without a commit.

- Feedback: the Blocking finding asks for the owed build and test checks and a proof record.
- Why not actioned: the head has no gate manifest (develop gained `.claude/fleet/gates.yml` in #12), so the checks cannot run on it. Dependabot answered the `@dependabot rebase` request with "only users with push access can use that command", so it will not update the branch. Only a commit (merging develop in) fixes this, and Dependabot branches get no fleet commit unless the dispatcher takes the PR over.
- Recommendation: the dispatcher takes the branch over on the posted `fleet-dependabot-fix` mark and runs a fix round (`gates sync`, owed checks, push). Otherwise a person closes the PR or asks `@dependabot recreate`. Note also issue #13 and PR #10 overlap on the same packages.
