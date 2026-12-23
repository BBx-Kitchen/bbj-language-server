#!/bin/sh
# Jenkins job for the javadoc JSON files (bug 35686): fetches the inputs,
# runs generate.sh, and either keeps the files as build artifacts or commits
# and pushes them to bbj-language-server main.
#
#   jenkins.sh [--push] [--work DIR] [--artifacts DIR]
#
# Run it from a bbj-language-server checkout (the job's workspace). Needs
# svn, git, and JDK 21 or later (JAVA_HOME or the PATH). Network access:
# svn.basis.cloud, git.basis.cloud, and ssh to codereview.basis.cloud for
# bbjdocs (the job's key needs read access there).
#
#   --push           if a file changed, commit examples/javadoc and push the
#                    commit to PUSH_REMOTE PUSH_BRANCH (needs a key or token
#                    that can push to BBx-Kitchen/bbj-language-server).
#                    Without --push nothing is committed.
#   --work DIR       where the inputs are checked out (default: .javadoc-json-work
#                    in the checkout). Kept between runs, so later runs only update.
#   --artifacts DIR  where the generated files are copied for archiving
#                    (default: javadoc-json-artifacts in the checkout).
#
# Environment, to point at other sources (defaults in brackets):
#   BBJ_SVN_URL     [svn://svn.basis.cloud/bbj/trunk/com]
#   COMPONENTS_URL  [https://git.basis.cloud/BASIS/components.git]   branch COMPONENTS_BRANCH [master]
#   BBJDOCS_URL     [ssh://git@codereview.basis.cloud/diffusion/DOC/bbjdocs.git]   branch BBJDOCS_BRANCH [master]
#   ALLOW_LOSS      set to 1 to accept files that lose many descriptions (see generate.sh)
#   PUSH_REMOTE     [origin]   PUSH_BRANCH [main]   (only with --push)
#
# Exit status: 0 = done (changed or not), 1 = failure, 2 = usage.
set -eu

usage() { sed -n '2,29p' "$0" | sed 's/^# \{0,1\}//'; exit 2; }

repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
push=0
work=$repo/.javadoc-json-work
artifacts=$repo/javadoc-json-artifacts
while [ $# -gt 0 ]; do
    case $1 in
        --push) push=1 ;;
        --work) [ $# -ge 2 ] || usage; work=$2; shift ;;
        --artifacts) [ $# -ge 2 ] || usage; artifacts=$2; shift ;;
        -h|--help) usage ;;
        *) echo "unknown argument: $1" >&2; usage ;;
    esac
    shift
done

BBJ_SVN_URL=${BBJ_SVN_URL:-svn://svn.basis.cloud/bbj/trunk/com}
COMPONENTS_URL=${COMPONENTS_URL:-https://git.basis.cloud/BASIS/components.git}
COMPONENTS_BRANCH=${COMPONENTS_BRANCH:-master}
BBJDOCS_URL=${BBJDOCS_URL:-ssh://git@codereview.basis.cloud/diffusion/DOC/bbjdocs.git}
BBJDOCS_BRANCH=${BBJDOCS_BRANCH:-master}

mkdir -p "$work"
svncom=$work/com
components=$work/components
bbjdocs=$work/bbjdocs

# BBj trunk: only the three folders the generator reads (sparse checkout).
if [ ! -d "$svncom/.svn" ]; then
    svn checkout --non-interactive --depth empty "$BBJ_SVN_URL" "$svncom"
    svn update --non-interactive --depth empty "$svncom/basis" "$svncom/basis/bbj"
fi
svn update --non-interactive --set-depth infinity \
    "$svncom/basis/bbj/proxies" "$svncom/basis/bbj/proxyif" "$svncom/basis/util"
svnrev=$(svn info --show-item revision "$svncom")

# git inputs: shallow clone once, then fetch and reset to the branch head.
fetch() { # url branch dir
    if [ ! -d "$3/.git" ]; then
        git clone --quiet --depth 1 --branch "$2" "$1" "$3"
    else
        git -C "$3" fetch --quiet --depth 1 origin "$2"
        git -C "$3" reset --quiet --hard FETCH_HEAD
    fi
    git -C "$3" rev-parse --short HEAD
}
comprev=$(fetch "$COMPONENTS_URL" "$COMPONENTS_BRANCH" "$components")
docsrev=$(fetch "$BBJDOCS_URL" "$BBJDOCS_BRANCH" "$bbjdocs")
echo "inputs: trunk r$svnrev, components $comprev, bbjdocs $docsrev"

"$repo/tools/javadoc-json/generate.sh" "$svncom" "$components" "$bbjdocs" "$repo/examples/javadoc"

rm -rf "$artifacts"
mkdir -p "$artifacts"
cp "$repo"/examples/javadoc/*.json "$artifacts/"
printf 'trunk r%s\ncomponents %s\nbbjdocs %s\n' "$svnrev" "$comprev" "$docsrev" > "$artifacts/SOURCES.txt"

cd "$repo"
git add --all examples/javadoc
if git diff --cached --quiet -- examples/javadoc; then
    echo "examples/javadoc unchanged"
    exit 0
fi
git diff --cached --stat -- examples/javadoc | tail -1
if [ $push -eq 0 ]; then
    git reset --quiet -- examples/javadoc
    echo "changed; not committed (no --push)"
    exit 0
fi
# [skip ci]: a documentation update publishes no preview build.
git -c user.name="${GIT_AUTHOR_NAME:-BASIS Jenkins}" -c user.email="${GIT_AUTHOR_EMAIL:-jenkins@basis.cloud}" \
    commit --quiet -m "chore(javadoc): regenerate javadoc JSON (trunk r$svnrev, components $comprev, bbjdocs $docsrev) [skip ci]" \
    -- examples/javadoc
git push --quiet "${PUSH_REMOTE:-origin}" HEAD:"${PUSH_BRANCH:-main}"
echo "pushed $(git rev-parse --short HEAD)"
