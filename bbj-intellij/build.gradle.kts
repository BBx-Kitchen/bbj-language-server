import org.jetbrains.intellij.platform.gradle.IntelliJPlatformType
import org.jetbrains.intellij.platform.gradle.tasks.PrepareSandboxTask

plugins {
    id("java")
    id("org.jetbrains.intellij.platform")
}

group = "com.basis.bbj"
version = providers.gradleProperty("version").getOrElse("0.1.0")

java {
    // Java 21: the IntelliJ 2025.3 platform classes are Java 21 class files, and every
    // supported IntelliJ runs on Java 21. The foojay resolver provisions it.
    sourceCompatibility = JavaVersion.VERSION_21
    targetCompatibility = JavaVersion.VERSION_21
    toolchain {
        languageVersion = JavaLanguageVersion.of(21)
    }
}

// The LSP4IJ the plugin compiles, tests and runs against (dependency and runIdeLocal below).
val lsp4ijVersion = "0.31.2"
// The oldest LSP4IJ the debugger accepts at run time; the same value as
// BbjDebugAdapterDescriptor.MIN_LSP4IJ_VERSION. Older than the one above, so that a plugin update
// does not force an LSP4IJ update. Before raising lsp4ijVersion, also run the tests against this one.
val minLsp4ijVersion = "0.30.1"

repositories {
    mavenCentral()
    intellijPlatform {
        defaultRepositories()
    }
}

dependencies {
    intellijPlatform {
        // 2025.3 = the sinceBuild below: compile and runIde on the oldest supported release.
        // intellijIdea = the unified IntelliJ IDEA (Community is no longer published for plugin
        // builds: idea:ideaIC:2025.3 does not resolve).
        // The newest 2025.3 patch: users run the patched release. 2025.3.0 logged errors from
        // its bundled Kubernetes plugin at project open; 2025.3.6.3 did not (2026-11-27).
        intellijIdea("2025.3.6.3")
        bundledPlugin("org.jetbrains.plugins.textmate")
        // The spellchecker (BbjSpellcheckingStrategy) is an IDE module since 2025.x, not core.
        bundledModule("intellij.spellchecker")
        // The plugin descriptor cannot constrain the version of a dependency plugin the IDE
        // resolves at run time (no version attribute exists on <depends>), so this pin decides
        // only what the code compiles and tests against. Tracking the Marketplace's current
        // release keeps that classpath aligned with what users actually run (#571).
        plugin("com.redhat.devtools.lsp4ij:$lsp4ijVersion")
        pluginVerifier()
        zipSigner()
    }

    testImplementation(platform("org.junit:junit-bom:6.1.3"))
    testImplementation("org.junit.jupiter:junit-jupiter")
    testRuntimeOnly("org.junit.platform:junit-platform-launcher")
    // IntelliJ 2024.3 and later start the test JVM with classes that reference JUnit 4
    // (org.junit.runners.model.Statement); without it no test starts. Runtime only.
    testRuntimeOnly("junit:junit:4.13.2")
}

tasks.withType<Test>().configureEach {
    useJUnitPlatform()
}

tasks.named("buildPlugin") {
    dependsOn(tasks.named("test"))
}

intellijPlatform {
    pluginConfiguration {
        name = "BBj Language Support"
        version = project.version.toString()

        vendor {
            name = "BASIS International Ltd."
            email = "support@basis.cloud"
            url = "https://basis.cloud"
        }

        description = file("src/main/resources/META-INF/description.html").readText()

        changeNotes = """
            <h3>Debugger for BBj programs</h3>
            <ul>
              <li>Debug As BBj Program in the editor menu and the Project view's BBj Run submenu, and a BBj Debug run configuration</li>
              <li>Breakpoints, stepping, frames and variables (arrays, templates, objects), watches and expressions, program output</li>
              <li>DWC and BUI apps: the browser opens with a debug token once the breakpoints are set</li>
              <li>Needs BBj 27.00 or later, installed with the installer feature BBj Language/Debug Servers (under Development Environment, not ticked by default), and the debug server switched on in BBj.properties: com.basis.debugServer.addr=127.0.0.1\:4711\:true</li>
              <li>Requires IntelliJ IDEA 2025.3 or later and LSP4IJ $minLsp4ijVersion or later</li>
            </ul>
            <h3>Formatting and Denumber for BBj files</h3>
            <ul>
              <li>Reformat Code formats BBj files: the whole file, a selection, and on save through the Actions on Save settings</li>
              <li>A Formatter section on the BBj settings page with all 15 formatter settings, applied after the language server restarts</li>
              <li>A Denumber BBj Program action (Tools menu and editor context menu) and a banner on line-numbered programs; the denumbered text stays in the editor until you save</li>
              <li>Formatting and Denumber need BBj 26.03 or later and a running BBjServices</li>
              <li>Known issue: setting Line ending to CRLF stops formatting (lsp4ij issue #381); keep it at KEEP</li>
            </ul>
        """.trimIndent()

        ideaVersion {
            // 253 = IntelliJ 2025.3: about the last year of releases (2025.3, 2026.1, 2026.2,
            // 2026.3 in November 2026). Kevin, 2026-11-27. The former minimum, 2024.2, also
            // admitted releases that show "IDE error occurred" at every start (2024.2 to 2024.2.5,
            // 2024.3 to 2024.3.1.1: JavaVersion.parse rejects Java 25+, which the Gradle/Java table
            // IntelliJ downloads from JetBrains now lists; fixed by JetBrains in IDEA-364446).
            sinceBuild = "253"
            untilBuild = provider { null }
        }
    }

    pluginVerification {
        ides {
            // recommended() takes the newest release of each major version from sinceBuild on,
            // so for 2025.3 that is the newest patch, not the first release that sinceBuild = 253
            // admits. 2025.3 = build 253.28294.334, the first 2025.3 release (JetBrains product
            // releases list, 2026-11-30).
            recommended()
            create(IntelliJPlatformType.IntellijIdea, "2025.3")
        }
    }

    publishing {
        token = providers.gradleProperty("intellijPlatformPublishingToken")
        // Channel to publish to on JetBrains Marketplace. Defaults to "default" (the
        // stable channel) so releases are unaffected; preview builds pass
        // -PintellijChannel=preview to publish snapshots to a separate opt-in channel.
        channels = listOf(providers.gradleProperty("intellijChannel").getOrElse("default"))
    }
}

val copyTextMateBundle by tasks.registering(Copy::class) {
    from("${projectDir}/../bbj-vscode/") {
        include("syntaxes/bbj.tmLanguage.json")
        include("syntaxes/bbx.tmLanguage.json")
        include("bbj-language-configuration.json")
        include("bbx-language-configuration.json")
    }
    into(layout.buildDirectory.dir("resources/main/textmate/bbj-bundle"))
}

// #517 (BUILD-03): copyLanguageServer (below) and the prepareSandbox customisation
// are both Copy-style consumers of the shared language-server bundle built by
// bbj-vscode. A Copy task (or PrepareSandboxTask from(...) block) with a missing
// source silently no-sources instead of failing, which would otherwise let
// buildPlugin ship a plugin archive with no language server inside it. This task
// is the single execution-time guard both consumers depend on (D-09); it never
// runs at configuration time (D-10), so a clean clone can still run `tasks`,
// `dependencies`, `test`, `wrapper`, and `updateDaemonJvm` without the bundle
// present. It does not, and must never, produce the bundle itself (D-11) — that
// remains the developer's or CI's job.
val verifyLanguageServerBundle by tasks.registering {
    val bundleFile = layout.projectDirectory.file("../bbj-vscode/out/language/main.cjs").asFile
    // Never up to date: this is a cheap presence/size check, not a build product,
    // and it must re-run every time a dependent task runs.
    outputs.upToDateWhen { false }
    doLast {
        // Enforce only when a task that actually ships the bundle is part of this
        // build's task graph (D-10: buildPlugin/prepareSandbox/runIde may fail).
        // `assemble`/`build` are included too (#517 CR-01): `jar` is on the
        // standard assemble/build lifecycle and packages main.cjs unconditionally
        // (see the `jar` task below), so `./gradlew build` — the exact command
        // CLAUDE.md's IntelliJ section documents — would otherwise silently ship
        // a plugin jar with no language server. `:jar` itself is deliberately NOT
        // added here: `copyLanguageServer` (and therefore this task) is ALSO
        // reached from `test`'s IntelliJ Platform Gradle Plugin sandbox
        // composition (prepareTestSandbox -> composedJar -> instrumentedJar ->
        // jar -> copyLanguageServer) even though the JUnit tests never touch the
        // bundle themselves — that pre-existing coupling (confirmed present
        // before this check was added) must not make `test` fail on a clean
        // clone, and `test` never puts `assemble`/`build` in its own task graph.
        val packagingRequested = gradle.taskGraph.hasTask(":buildPlugin") ||
            gradle.taskGraph.hasTask(":prepareSandbox") ||
            gradle.taskGraph.hasTask(":runIde") ||
            // runIdeLocal (registered below only with -PrunIdeLocalPath) and its own sandbox.
            gradle.taskGraph.hasTask(":runIdeLocal") ||
            gradle.taskGraph.hasTask(":prepareSandbox_runIdeLocal") ||
            gradle.taskGraph.hasTask(":assemble") ||
            gradle.taskGraph.hasTask(":build")
        if (packagingRequested && (!bundleFile.exists() || bundleFile.length() == 0L)) {
            throw GradleException(
                """
                Missing or empty shared language-server bundle.

                Expected file: ${bundleFile.absolutePath}

                Fix: build bbj-vscode first:
                    cd bbj-vscode && npm ci && npm run build

                In CI, this file is supplied by the download-artifact step rather than
                built by Gradle — do not add an npm/Node invocation here.
                """.trimIndent()
            )
        }
    }
}

// Deliberately NOT under build/resources/main: that directory is
// sourceSets.main.output.resourcesDir, which the standard Java plugin makes
// classes/compileTestJava/test transitively depend on. Landing main.cjs there
// (as this task used to) makes verifyLanguageServerBundle's failure propagate
// into `test` via classes -> processResources's overlapping-output detection,
// breaking D-10's "test keeps working without the bundle" requirement. Packaging
// (the `jar` task below) pulls this directory in explicitly instead.
val copyLanguageServer by tasks.registering(Copy::class) {
    dependsOn(verifyLanguageServerBundle)
    from("${projectDir}/../bbj-vscode/out/language/") {
        include("main.cjs")
    }
    into(layout.buildDirectory.dir("language-server-bundle"))
}

val copyWebRunner by tasks.registering(Copy::class) {
    from("${projectDir}/../bbj-vscode/tools/") {
        include("web.bbj")
        include("em-login.bbj")
        include("em-validate-token.bbj")
    }
    into(layout.buildDirectory.dir("resources/main/tools"))
}

tasks.named("processResources") {
    dependsOn(copyTextMateBundle)
    dependsOn(copyWebRunner)
}

// main.cjs (as a classpath-resource fallback bundled inside the plugin jar) is
// packaged directly from copyLanguageServer's own output directory rather than
// through sourceSets.main.output/processResources — see the comment on
// copyLanguageServer above for why. This keeps the dependency on
// verifyLanguageServerBundle scoped to packaging tasks (jar and, via it,
// buildPlugin) and out of classes/compileTestJava/test's task graph.
tasks.named<Jar>("jar") {
    dependsOn(copyLanguageServer)
    from(layout.buildDirectory.dir("language-server-bundle")) {
        into("language-server")
    }
}

// prepareSandbox, and prepareSandbox_runIdeLocal of the runIdeLocal task below: the same
// language server, TextMate grammars and tools in every sandbox an IDE is started from.
tasks.withType<PrepareSandboxTask>().matching { it.name == "prepareSandbox" || it.name.startsWith("prepareSandbox_") }.configureEach {
    dependsOn(verifyLanguageServerBundle)
    from("${projectDir}/../bbj-vscode/out/language/") {
        include("main.cjs")
        into("${pluginName.get()}/lib/language-server")
    }
    from(layout.buildDirectory.dir("resources/main/textmate")) {
        into("${pluginName.get()}/lib/textmate")
    }
    from("${projectDir}/../bbj-vscode/tools/") {
        include("web.bbj")
        include("em-login.bbj")
        include("em-validate-token.bbj")
        into("${pluginName.get()}/lib/tools")
    }
}

tasks {
    runIde {
        args = listOf(System.getProperty("user.home") + "/tinybbj")
    }
}

// runIdeLocal: the plugin in an IntelliJ already installed on this machine, for checking it in
// the versions users run (runIde starts the oldest supported one, the compile target).
// Nothing is downloaded for the IDE; the sandbox (config, system, plugins) is separate from that
// installation's own settings.
//   ./gradlew runIdeLocal -PrunIdeLocalPath="/Applications/IntelliJ IDEA.app" --args=<project dir>
providers.gradleProperty("runIdeLocalPath").orNull?.let { localIde ->
    intellijPlatformTesting.runIde.register("runIdeLocal") {
        localPath = file(localIde)
        plugins {
            plugin("com.redhat.devtools.lsp4ij", lsp4ijVersion)
        }
    }
}
