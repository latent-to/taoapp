#!/bin/bash

# Exit on error
set -e

# Get the latest version tag
LATEST_TAG=$(git describe --tags --abbrev=0 2>/dev/null || echo "v0.0.0")
echo "Current version: $LATEST_TAG"

# Parse the version components
if [[ $LATEST_TAG =~ v([0-9]+)\.([0-9]+)\.([0-9]+) ]]; then
  MAJOR="${BASH_REMATCH[1]}"
  MINOR="${BASH_REMATCH[2]}"
  PATCH="${BASH_REMATCH[3]}"
  
  # Function to check if a tag exists
  tag_exists() {
    git rev-parse "$1" >/dev/null 2>&1
  }
  
  # Increment patch version
  PATCH=$((PATCH + 1))
  
  # Create the new version tag
  NEW_TAG="v$MAJOR.$MINOR.$PATCH"
  
  # Keep incrementing if the tag already exists
  while tag_exists "$NEW_TAG"; do
    echo "Tag $NEW_TAG already exists, trying next version..."
    PATCH=$((PATCH + 1))
    NEW_TAG="v$MAJOR.$MINOR.$PATCH"
  done
  
  echo "Creating new tag: $NEW_TAG"
  git tag "$NEW_TAG"
  
  echo "Pushing tag to origin..."
  git push origin "$NEW_TAG"
  
  echo "Version bumped successfully to $NEW_TAG"
else
  echo "Error: Could not parse version from tag $LATEST_TAG"
  echo "Expected format: vX.Y.Z (e.g., v0.6.18)"
  exit 1
fi 