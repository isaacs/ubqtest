# Notes for agents

## Versions and the change log

"SemVer Policy" in `README.md` says what is a breaking change, a
feature, and a fix. Put each change in one of those classes before
you add it to `CHANGELOG.md`.

How `CHANGELOG.md` is organized:

- One section for each minor or major version, newest first. A
  section has a few short themes, not one entry for each commit.
- A fix that breaks nothing gets no entry, unless it is severe.
  Such an entry goes at the end of the section of the current
  minor version.
- A feature goes in the section of the next minor version. Start
  that section if it is not there.
- A breaking change goes in the "Breaking" list at the top of the
  section of the next major version, with the fix that a user
  must make. If the top section is a minor version that is not
  released, rename it to the next major version.
- Do not change the section of a released version.
- Do not change the version in `package.json`. The release does
  that.
