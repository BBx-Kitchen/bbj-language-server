# Javadoc JSON generator

Makes the `<package>.json` files in `examples/javadoc`, which the language server reads
(`bbj-vscode/src/language/java-javadoc.ts`) and which Package_Trunk_BBj copies into
`package_bbjlanguageserver.jar` (SVN `trunk/InstallFiles/install/build-bbjlanguageserver.xml`,
target `jsonFiles`). Bug 35686: these files were put together by hand; this replaces that.

## Inputs

| Input | Gives |
|---|---|
| BBj trunk `com` (SVN) | classes, methods, parameter names and types, return types, supertypes of `com.basis.bbj.proxies*` and `com.basis.util*`; source javadoc as the fallback description |
| BASIS/components (git.basis.cloud) | the same for `com.basiscomponents*`, with their javadoc |
| bbjdocs (MadCap Flare sources, codereview.basis.cloud) | the description of each BBj object and method page, with a `[Docs](...)` link to the page on documentation.basis.cloud (links inside the text become plain text, because the hover escapes them) |

## Run

```sh
tools/javadoc-json/generate.sh ~/svn/trunk/com ~/git/components ~/git/bbjdocs examples/javadoc
```

Needs JDK 21 or later; about 10 seconds. Only the sources are parsed, no classpath is needed.

## What it does

- Every public type of the packages in `packages.txt`, with the methods BBj code can call:
  public and protected (a BBj class that extends the type can call or override a protected
  method); interface members unless private. Private and package-private methods and
  non-public types are left out (bug 35686, Stephan 2026-12-23); `--all-visibility` keeps them.
- Fields by the same rules (interface constants such as `BBjThinClient.USER_PROPERTIES_COOKIES`,
  enum constants), and constructors (public and protected) under `constructors`. The hand-made
  files had constructors as methods named `<init>`; the language server does not look
  constructors up yet.
- Methods and fields a type inherits from the types it extends or implements are listed on the
  type too, with the description of the declaring type (BBjWindow lists BBjControl's methods).
  Constructors are not inherited.
  Supertypes in `com.basis.bbj.proxyif` are read for this but not written out.
- Description: the Flare page first (a page titled `BBjWindow` or `BBjWindow::addButton`,
  `Interface X::y` for interfaces; the section under the heading `Description`), else the source
  javadoc, with `@param`, `@return`, `@throws` and `@deprecated` as plain-text paragraphs
  (an `@param` without text stays as `Parameter p_x`, as the hand-made files listed it).
  The Flare description runs to the next `h2` heading, but includes a `Note:` box (a
  `div class="note"` with its own `h2`). Pages are `.htm` and, for about 130 newer ones, `.html`.
- Flare pages that need a rule:
  - A class page title can be `BBjPrintPreview Methods`, `BBjHttpSession (Deprecated)` or
    `BBjWebManager / BBjBuiManager` (one page for both names).
  - BBjBuiManager has no pages of its own: BBjWebManager (which extends it and adds nothing)
    is its current name, and its pages are used (`PAGE_NAME` in `JavadocJson.java`).
  - A page named `Class_method.htm` whose title names another method of the class has a
    copy-paste error in either the title or the file name (`bbjeditbox_getmaxlength.htm` titled
    `BBjEditBox::setMaxLength`). It is used for both names, but only where no other page has one.

## Checking a change

`test.sh` runs `test/GeneratorTest.java` on the small source tree in `test/fixture`: which
methods and types are written, inherited methods with the base class's description (also from
a package-private base class), block tags as text. The language-server side (hover on an
inherited method) is `bbj-vscode/test/hover-java-inherited.test.ts`.

`compare.py OLD_DIR NEW_DIR` lists per package the classes and methods (by name and number of
parameters) that are missing or extra, and the descriptions lost or gained; at the end the class
descriptions, fields and constructor descriptions lost, one per line. Against the hand-made
files (`git archive 4139941c^ examples/javadoc`) all of these are 0 as of 2026-12-23; the
methods missing there are private and package-private.

## When an input is incomplete

The generator compares with the files it is about to replace. If a listed package would disappear
or lose more than a tenth of its descriptions, it writes nothing, lists the packages and exits 1:
usually a source is missing or the documentation pages moved. If the loss is intended, run it with
`ALLOW_LOSS=1`.

## Jenkins

`jenkins.sh` is the job: it checks out the three trunk folders it reads (`com/basis/bbj/proxies`,
`com/basis/bbj/proxyif`, `com/basis/util`, sparse), clones components and bbjdocs (shallow; kept
in `.javadoc-json-work` and updated on later runs), runs `generate.sh`, and copies the files plus
`SOURCES.txt` (the input revisions) to `javadoc-json-artifacts/`.

```sh
tools/javadoc-json/jenkins.sh            # files as build artifacts only, nothing committed
tools/javadoc-json/jenkins.sh --push     # also commit examples/javadoc and push to origin main if it changed
```

The commit message names the input revisions and carries `[skip ci]`, so it publishes no preview
build. The job needs svn, git, JDK 21, read access to bbjdocs over ssh, and for `--push` a
credential that can push to BBx-Kitchen/bbj-language-server. `jenkins.sh --help` lists the options
and the environment variables for other sources.
