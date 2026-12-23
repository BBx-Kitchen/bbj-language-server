#!/bin/sh
# Regenerates the javadoc JSON files the BBj language server shows on hover
# (bug 35686). Needs a JDK 21 or later on the PATH (or JAVA_HOME).
#
#   generate.sh BBJ_SRC_COM COMPONENTS BBJDOCS OUT_DIR
#
#   BBJ_SRC_COM  checkout of svn://svn.basis.cloud/bbj/trunk/com
#   COMPONENTS   clone of https://git.basis.cloud/BASIS/components
#   BBJDOCS      clone of ssh://git@codereview.basis.cloud/diffusion/DOC/bbjdocs.git
#   OUT_DIR      where the <package>.json files go (examples/javadoc in this repository)
#
# Writes nothing and exits 1 if a package in OUT_DIR would disappear or lose more than a
# tenth of its descriptions. ALLOW_LOSS=1 in the environment writes anyway.
set -eu
[ $# -eq 4 ] || { sed -n '2,14p' "$0"; exit 2; }
here=$(cd "$(dirname "$0")" && pwd)
java=${JAVA_HOME:+$JAVA_HOME/bin/}java
javac=${JAVA_HOME:+$JAVA_HOME/bin/}javac
classes=$(mktemp -d)
trap 'rm -rf "$classes"' EXIT
"$javac" -d "$classes" "$here"/src/*.java
"$java" -cp "$classes" JavadocJson \
    --flare "$3" \
    --packages "$here/packages.txt" \
    --prefix com.basis.bbj.proxies --prefix com.basis.util --prefix com.basiscomponents \
    --inherit-prefix com.basis.bbj.proxyif \
    --out "$4" ${ALLOW_LOSS:+--allow-loss} \
    "$1" "$2"
