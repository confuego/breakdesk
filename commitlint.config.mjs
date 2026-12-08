// Rules for commit messages and PR titles (the PR title becomes the squash commit on main).
// Conventional Commits, with the whole first line lowercase.
export default {
  extends: ['@commitlint/config-conventional'],
  rules: {
    'subject-case': [2, 'always', 'lower-case'],
  },
};
