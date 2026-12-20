#!/usr/bin/env bash
# Vercel "Ignored Build Step": exit 0 skips this build, exit 1 builds.
#
# Skips only when nothing changed under frontend/ or docs/ since the last
# deployment Vercel made for this branch: the site reads nothing else at build.
# Builds are most of the Vercel bill ($24.74 of $30.58 for 2026-12-06 to
# 12-20), and about 1 in 5 commits on main touched only analysis/, rules, CI
# or notes. Any doubt builds: no previous deployment (a branch's first push),
# a previous commit missing from Vercel's shallow clone, or a failed diff.
set -u
base="${VERCEL_GIT_PREVIOUS_SHA:-}"
head="${VERCEL_GIT_COMMIT_SHA:-HEAD}"
[ -n "$base" ] || { echo "Building: no previous deployment to compare with."; exit 1; }
git cat-file -e "${base}^{commit}" 2>/dev/null || { echo "Building: previous commit not in this clone."; exit 1; }
changed=$(git diff --name-only "$base" "$head") || { echo "Building: diff failed."; exit 1; }
[ -n "$changed" ] || { echo "Building: no file list to judge."; exit 1; }
if printf '%s\n' "$changed" | grep -qE '^(frontend|docs)/'; then
  echo "Building: frontend/ or docs/ changed."
  exit 1
fi
echo "Skipping build: nothing under frontend/ or docs/ changed since ${base:0:7}."
exit 0
