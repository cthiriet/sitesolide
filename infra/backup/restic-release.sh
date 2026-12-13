# The restic the backup component runs: restic's own release, not Debian's,
# whose 0.18.0 trails the fixes. Read by bin/deploy-backup.sh, which lays the
# binary at /usr/local/bin/restic, and by `sitesolide upgrade`, which compares
# the machine's binary with these fingerprints.
#
# To move to a new release: download SHA256SUMS, SHA256SUMS.asc and the two
# linux_*.bz2 from https://github.com/restic/restic/releases, verify the
# signature against restic's key, CF8F 18F2 8445 7597 3F79 D4E1 91A6 868B D3F7 A907
# (doc/020_installation.rst of restic's repository), check the archives
# against SHA256SUMS, then write here the archives' fingerprints and those of
# the decompressed binaries. Nothing else changes.
RESTIC_VERSION=0.20.0
RESTIC_ARCHIVE_SHA256_ARM64=1188daded239bccb5952a01d2ad33e77a0d3dc34f9d9fc1e7fdda618d44938ef
RESTIC_ARCHIVE_SHA256_AMD64=0ccd9fa7885074a24603b051e01bf9bd8b5e45d6a1791e9d9887e9e9372107f7
RESTIC_BINARY_SHA256_ARM64=763416877dfa22cd26ac032b9cf45ea3f3363c6dad1070fa97044e4b7cf90e7b
RESTIC_BINARY_SHA256_AMD64=c109579d3a1a4d26094bef5400ac5645fceb1043414c05f51b8fb48272001c72
