#!/usr/bin/env bash
set -euo pipefail

# Deletes the container packages that hold the intermediate -build images. The
# add-on image is promoted from them into its own package, so nothing pulls
# them afterwards. Exits non-zero if any of them is still there at the end.
#
# Environment variables:
#   BUILD_IMAGE_NAME         The combined -build package. The per-arch packages
#                            are named <arch>-<BUILD_IMAGE_NAME>.
#   ARCHITECTURES            JSON array of the architectures that were built.
#   GITHUB_REPOSITORY_OWNER  Set automatically by Actions.
#   GH_TOKEN                 A token with packages: write, from a repository
#                            with the admin role on the packages. GitHub gives
#                            that role to the repository that publishes them.

# The names are spelled out because GitHub refuses to list an account's
# packages for a workflow token (HTTP 400).
packages=("$BUILD_IMAGE_NAME")
for arch in $(jq -r '.[]' <<< "$ARCHITECTURES"); do
  packages+=("${arch}-${BUILD_IMAGE_NAME}")
done

failed=0
for package in "${packages[@]}"; do
  path="/users/${GITHUB_REPOSITORY_OWNER}/packages/container/${package}"

  # A 404 from DELETE can also mean that the token has no admin role, so only a
  # 404 from this read counts as gone. It happens when a failed run is re-run.
  if ! response=$(gh api "$path" 2>&1); then
    if [[ "$response" == *"(HTTP 404)"* ]]; then
      echo "${package} is already gone"
    else
      echo "::error::Could not read ${package}: ${response}"
      failed=1
    fi
    continue
  fi

  if response=$(gh api -X DELETE "$path" 2>&1); then
    echo "Deleted ${package}"
  else
    echo "::error::Could not delete ${package}: ${response}"
    failed=1
  fi
done

exit "$failed"
