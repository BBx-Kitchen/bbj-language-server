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

- Every type of the packages in `packages.txt`, with its methods (constructors are left out;
  the language server does not look them up).
- Methods a type inherits from the types it extends or implements are listed on the type too,
  with the description of the declaring type (BBjWindow lists BBjControl's methods).
  Supertypes in `com.basis.bbj.proxyif` are read for this but not written out.
- Description: the Flare page first (a page titled `BBjWindow` or `BBjWindow::addButton`,
  `Interface X::y` for interfaces), else the source javadoc.

## Checking a change

`compare.py OLD_DIR NEW_DIR` lists per package the classes and methods (by name and number of
parameters) that are missing or extra, and the descriptions lost or gained.
