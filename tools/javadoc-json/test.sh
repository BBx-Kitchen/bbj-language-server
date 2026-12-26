#!/bin/sh
# Runs the generator test (test/GeneratorTest.java, sources in test/fixture) and, if there is a
# python3, the test of compare.py (test/compare_test.py).
# Needs a JDK 21 or later on the PATH (or JAVA_HOME).
set -eu
here=$(cd "$(dirname "$0")" && pwd)
java=${JAVA_HOME:+$JAVA_HOME/bin/}java
javac=${JAVA_HOME:+$JAVA_HOME/bin/}javac
classes=$(mktemp -d)
trap 'rm -rf "$classes"' EXIT
"$javac" -d "$classes" "$here"/src/*.java "$here"/test/GeneratorTest.java
"$java" -cp "$classes" GeneratorTest "$here/test/fixture"
if command -v python3 >/dev/null; then python3 "$here/test/compare_test.py"; else echo "no python3: compare_test skipped"; fi
