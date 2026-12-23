#!/bin/sh
# Runs the generator test (test/GeneratorTest.java) on the fixture sources in test/fixture.
# Needs a JDK 21 or later on the PATH (or JAVA_HOME).
set -eu
here=$(cd "$(dirname "$0")" && pwd)
java=${JAVA_HOME:+$JAVA_HOME/bin/}java
javac=${JAVA_HOME:+$JAVA_HOME/bin/}javac
classes=$(mktemp -d)
trap 'rm -rf "$classes"' EXIT
"$javac" -d "$classes" "$here"/src/*.java "$here"/test/GeneratorTest.java
"$java" -cp "$classes" GeneratorTest "$here/test/fixture"
