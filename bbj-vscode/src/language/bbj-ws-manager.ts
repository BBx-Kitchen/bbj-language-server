import { AstNode, DefaultWorkspaceManager, FileSystemProvider, LangiumDocument, LangiumDocumentFactory, } from "langium";
import type { TextDocumentProvider } from "langium";
import { LangiumSharedServices } from "langium/lsp";
import { KeyValuePairObject, getProperties } from 'properties-file';
import { CancellationToken, WorkspaceFolder } from 'vscode-languageserver';
import { URI } from "vscode-uri";
import { BBjServices } from "./bbj-module.js";
import type { BBjFormatService } from "./bbj-format-service.js";
import { JavaInteropService } from "./java-interop.js";
import { JavadocProvider } from "./java-javadoc.js";
import { logger } from "./logger.js";
import { builtinFunctions } from "./lib/functions.js";
import { builtinSymbolicLabels } from "./lib/labels.js";
import { builtinVariables } from "./lib/variables.js";
import { builtinBBjAPI } from "./lib/bbj-api.js";

// TODO extend the FileSystemAccess or add an additional service
// to not use 'fs' and 'os' here 
// import fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { builtinEvents } from "./lib/events.js";
import { setTypeResolutionWarnings } from "./bbj-validator.js";
import { setSuppressCascading, setMaxErrors, setCompilerTrigger } from "./bbj-document-validator.js";
import { setParameterHintMode } from "./bbj-inlay-hint-provider.js";
import { resolveConfigPath, extractConsumedConfigContent, consumedConfigSnapshot, type ResolvedConfigPath } from "./config-path-resolver.js";
import { isPathInside } from "./path-containment.js";
import { programPathCandidates, programWorkingDirectory } from "./program-path-resolution.js";
import { TOKENIZED_BBJ_MAGIC_TEXT } from "../tokenized-bbj.js";

export class BBjWorkspaceManager extends DefaultWorkspaceManager {

    private documentFactory: LangiumDocumentFactory;
    private javaInterop: JavaInteropService;
    private javadocProvider: JavadocProvider;
    private formatService: () => BBjFormatService;
    private settings: { prefixes: string[], classpath: string[] } | undefined = undefined;
    private bbjdir = "";
    private classpathFromSettings = "";
    private configPath = "";
    /**
     * The config content the server actually consumes (the PREFIX line), normalized through
     * `consumedConfigSnapshot`. Captured at the same instant `initializeWorkspace` reads the
     * config file — in all three branches (successful read, failed read, no resolved path) —
     * so the hot-reload relevance gate can never describe different bytes than what
     * `initializeWorkspace` actually saw.
     */
    private consumedConfigSnapshotValue = '';
    /**
     * The effective `bbj.compiler.*` configuration, nested one level under `compiler`
     * (e.g. `{ output: { directory: '/tmp/out' } }`), consumed by `bbj/compile`'s
     * `readerFromCompilerConfig` (#571). Seeded at `onInitialize` from the flat
     * `compilerOutputDirectory` initialization option (IntelliJ's channel, since its
     * `createSettings()` object never reaches this class through `onDidChangeConfiguration`)
     * and merged (never replaced) by `setCompilerConfig` when VS
     * Code pushes its full `bbj.compiler` settings object.
     */
    private compilerConfig: Record<string, unknown> = {};
    /** Files outside PREFIX and every workspace folder, loaded only because a USE names them (#751). */
    private readonly looseUseTargets = new Set<string>();
    /**
     * Files that a USE names and that exist, but are not loaded as documents (#764). True for a
     * tokenized file, false for source that the workspace traversal does not index.
     */
    private readonly unloadedUseTargets = new Map<string, boolean>();

    constructor(services: LangiumSharedServices) {
        super(services);
        services.lsp.LanguageServer.onInitialize(params => {
            // Always print startup banner so the output channel is visible
            const version = params.initializationOptions?.version || 'unknown';
            console.log(`BBj Language Server v${version}`);

            // The formatter values stay out of the log; only the other options are shown.
            logger.debug(() => {
                const options = params.initializationOptions;
                const shown = options !== null && typeof options === 'object' && 'formatter' in options
                    ? { ...options, formatter: '[omitted]' }
                    : options;
                return `Initialization options received: ${JSON.stringify(shown)}`;
            });
            if (typeof params.initializationOptions === 'string') {
                // Legacy: just the home directory
                this.bbjdir = params.initializationOptions;
            } else if (params.initializationOptions) {
                // New format: object with home and classpath
                this.bbjdir = params.initializationOptions.home || "";
                this.classpathFromSettings = params.initializationOptions.classpath || "";
                logger.info(`BBj home: ${this.bbjdir}`);
                logger.debug(`Classpath from settings: ${this.classpathFromSettings}`);

                // Extract interop settings and apply to JavaInteropService. Validation and
                // defaults live in setConnectionConfig itself (interop-config.ts); this call
                // site carries no default of its own.
                this.javaInterop.setConnectionConfig(params.initializationOptions.interopHost, params.initializationOptions.interopPort);

                // Extract configPath setting
                this.configPath = params.initializationOptions.configPath || "";

                // Set type resolution warnings based on settings
                const typeResWarnings = params.initializationOptions.typeResolutionWarnings;
                if (typeResWarnings === false) {
                    setTypeResolutionWarnings(false);
                    logger.info('Type resolution warnings disabled');
                } else {
                    setTypeResolutionWarnings(true);
                    logger.info('Type resolution warnings enabled');
                }

                // Set diagnostic suppression settings
                const suppressCascading = params.initializationOptions.suppressCascading;
                if (suppressCascading === false) {
                    setSuppressCascading(false);
                    logger.info('Diagnostic cascading suppression disabled');
                } else {
                    setSuppressCascading(true);
                    logger.info('Diagnostic cascading suppression enabled');
                }

                const maxErrors = params.initializationOptions.maxErrors;
                if (typeof maxErrors === 'number' && maxErrors >= 1) {
                    setMaxErrors(maxErrors);
                    logger.info(`Max displayed errors: ${maxErrors}`);
                } else {
                    setMaxErrors(20);
                }

                // Set compiler trigger mode
                const compilerTrigger = params.initializationOptions.compilerTrigger;
                if (compilerTrigger === 'debounced' || compilerTrigger === 'on-save' || compilerTrigger === 'off') {
                    setCompilerTrigger(compilerTrigger);
                    logger.info(`Compiler trigger mode: ${compilerTrigger}`);
                } else {
                    setCompilerTrigger('debounced');
                }

                // Set compile output directory from the flat initializationOptions key —
                // the load-bearing channel for IntelliJ's "Compile output directory" setting,
                // exactly like compilerTrigger above (#571: IntelliJ's
                // createSettings() object never reaches config.compiler for this class).
                const compilerOutputDirectory = params.initializationOptions.compilerOutputDirectory;
                if (typeof compilerOutputDirectory === 'string' && compilerOutputDirectory.trim().length > 0) {
                    const trimmed = compilerOutputDirectory.trim();
                    this.compilerConfig = { ...this.compilerConfig, output: { directory: trimmed } };
                    logger.info(`Compiler output directory: ${trimmed}`);
                }

                // Set parameter name inlay hint mode (invalid/missing values keep the default)
                setParameterHintMode(params.initializationOptions.inlayHintsParameterNames);

                // Startup channel for the formatter settings: the service keeps only the keys
                // bbj-ls accepts, so the raw object is handed over as the client holds it.
                const formatter = params.initializationOptions.formatter;
                if (formatter !== undefined) {
                    this.formatService().setSettings(formatter);
                }
            }
        });
        this.documentFactory = services.workspace.LangiumDocumentFactory;
        const bbjServices = services.ServiceRegistry.all.find(service => service.LanguageMetaData.languageId === 'bbj') as BBjServices;
        this.javaInterop = bbjServices.java.JavaInteropService;
        this.javadocProvider = bbjServices.java.JavadocProvider;
        // Resolved on first use so the format service is never built while this manager is.
        this.formatService = () => bbjServices.compiler.BBjFormatService;
    }

    override async initializeWorkspace(folders: WorkspaceFolder[], cancelToken?: CancellationToken | undefined): Promise<void> {
        try {
            let prefixfromconfig: string | undefined;

            // Read config.bbx even when no folder is open: the config watcher compares the file
            // with the snapshot taken here, so skipping the read makes it report a change on
            // every start, and the client restarts the server endlessly (#751).
            // Resolve the config file location through the single shared resolver — the only
            // place in the repository that derives a config path from a configured
            // setting or a BBj home fallback.
            const resolvedConfig = this.getResolvedConfigPath();
            if (resolvedConfig.path) {
                try {
                    const configContents = await this.fileSystemProvider.readFile(safeUri(resolvedConfig.path));
                    prefixfromconfig = extractConsumedConfigContent(configContents);
                    this.consumedConfigSnapshotValue = consumedConfigSnapshot(configContents);
                    logger.info(`Loaded config file from resolved path: ${resolvedConfig.path}`);
                } catch (e) {
                    this.consumedConfigSnapshotValue = consumedConfigSnapshot(null);
                    logger.warn(`Failed to load config file from resolved path ${resolvedConfig.path}${resolvedConfig.problem ? ` (${resolvedConfig.problem})` : ''}: ${e}`);
                }
            } else {
                this.consumedConfigSnapshotValue = consumedConfigSnapshot(null);
                logger.warn(`No config path resolved (source: ${resolvedConfig.source}). No prefixes loaded.`);
            }

            if (folders.length > 0) {
                // Read project.properties from EVERY workspace folder — not just folders[0] —
                // and merge their prefixes/classpath. Previously only the first folder's
                // project.properties ever contributed a PREFIX/classpath entry, silently
                // dropping every additional root in a multi-root workspace (#33, P61-D2-015).
                const mergedPrefixes: string[] = [];
                const mergedClasspath: string[] = [];
                for (const folder of folders) {
                    let propcontents = "";
                    const content = await this.fileSystemProvider.readDirectory(this.getRootFolder(folder));
                    const confFile = content.find(file => file.isFile && file.uri.path.endsWith("project.properties"));
                    if (confFile) {
                        propcontents = await this.fileSystemProvider.readFile(confFile.uri);
                    }
                    const folderSettings = parseSettings(propcontents, prefixfromconfig);
                    mergedPrefixes.push(...folderSettings.prefixes);
                    mergedClasspath.push(...folderSettings.classpath);
                }
                this.settings = { prefixes: mergedPrefixes, classpath: mergedClasspath };
            } else {
                this.settings = parseSettings("", prefixfromconfig);
            }

            // initialize javadoc look-up before loading classes.
            const wsJavadocFolders = folders.map(folder =>
                joinPath(safeUri(folder.uri), 'javadoc')
            );
            if (this.bbjdir) {
                wsJavadocFolders.unshift(
                    joinPath(safeUri(this.bbjdir), 'documentation', 'javadoc')
                );
            }
            logger.debug(`JavaDoc provider initialize ${wsJavadocFolders}`);
            await tryInitializeJavaDoc(this.javadocProvider, wsJavadocFolders, this.fileSystemProvider, cancelToken);

            // Use classpath from project.properties if available, otherwise fall back to VS Code settings
            let classpathToUse = this.settings!.classpath;
            
            // Check if classpath is effectively empty (no entries or just one empty string)
            const isClasspathEmpty = classpathToUse.length === 0 || 
                                   (classpathToUse.length === 1 && classpathToUse[0] === "");
            
            if (isClasspathEmpty && this.classpathFromSettings) {
                // The setting value should be wrapped in square brackets
                // For example: if bbj.classpath = "something", we pass ["[something]"]
                classpathToUse = [`[${this.classpathFromSettings}]`];
                logger.debug(`Using classpath from VS Code settings: bbj.classpath="${this.classpathFromSettings}"`);
                logger.debug(() => `Formatted for Java interop: ${JSON.stringify(classpathToUse)}`);
            }
            
            if (classpathToUse.length > 0) {
                logger.debug(() => `Loading classpath with entries: ${JSON.stringify(classpathToUse)}`);
                const loaded = await this.javaInterop.loadClasspath(classpathToUse, cancelToken)
                logger.info(`Java Classes ${loaded ? '' : 'not '}loaded`)
            } else {
                logger.warn("No classpath set. No Java classes loaded.")
            }
            const iiLoaded = await this.javaInterop.loadImplicitImports(cancelToken);
            logger.debug(`Implicit Java imports ${iiLoaded ? '' : 'not '}loaded`)
        } catch (e) {
            // Setup failed partway through (a malformed project.properties file, an
            // unexpected throw inside parseSettings()/loadClasspath()/loadImplicitImports()).
            // this.settings is left in whatever state existed at the throw point; surface the
            // failure via logger.error so it is visible instead of silent (P61-D2-016).
            logger.error(`Workspace initialization failed: ${e}`);
        }

        return await super.initializeWorkspace(folders, cancelToken);
    }

    override shouldIncludeEntry(entry: { isFile: boolean; isDirectory: boolean; uri: URI }): boolean {
        // Filter files to only include BBj source extensions (.bbj, .bbjt)
        // .bbl excluded — library files are not user-editable source (#369)
        // This prevents Langium from trying to index .class files or other non-language files
        if (entry.isFile) {
            const path = entry.uri.path.toLowerCase();
            if (!path.endsWith('.bbj') && !path.endsWith('.bbjt') && !path.endsWith('.bbx') && !path.endsWith('.src')) {
                return false;
            }
        }
        // Note: tokenized files (starting with '<<bbj>>') are loaded like any other; the document
        // validator does not check them, and findTokenizedUseTarget() recognizes them for USE
        return super.shouldIncludeEntry(entry);
    }

    protected override async loadAdditionalDocuments(
        _folders: WorkspaceFolder[],
        collector: (document: LangiumDocument<AstNode>) => void
    ): Promise<void> {
        // Load library
        collector(this.documentFactory.fromString(builtinFunctions, URI.parse('bbjlib:///functions.bbl')));
        collector(this.documentFactory.fromString(builtinVariables, URI.parse('bbjlib:///variables.bbl')));
        collector(this.documentFactory.fromString(builtinSymbolicLabels, URI.parse('bbjlib:///labels.bbl')));
        collector(this.documentFactory.fromString(builtinEvents, URI.parse('bbjlib:///events.bbl')));
        collector(this.documentFactory.fromString(builtinBBjAPI, URI.parse('bbjlib:///bbj-api.bbl')));
    }

    public getSettings() {
        return this.settings;
    }

    /**
     * Root URIs of the open workspace folders. They serve as working-directory candidates for
     * relative program paths (USE/DECLARE `::path::`, RUN/CALL): the root that contains a
     * document is its working directory (#378).
     */
    public getWorkspaceFolderUris(): URI[] {
        return this.folders?.map(folder => this.getRootFolder(folder)) ?? [];
    }

    public getBBjDir() {
        return this.bbjdir;
    }

    /**
     * Records a file that was loaded from the directory of a loose file because a USE names it.
     * It counts as an external document from then on, exactly like a USE target in PREFIX.
     */
    public registerLooseUseTarget(documentUri: URI): void {
        this.looseUseTargets.add(documentUri.toString());
    }

    /**
     * Records what the document builder found at `uri`: a tokenized file (true), source that is
     * not loaded (false), or nothing to remember (undefined). Returns whether that is news.
     */
    public recordUnloadedUseTarget(uri: URI, tokenized: boolean | undefined): boolean {
        const key = uri.toString();
        if (this.unloadedUseTargets.get(key) === tokenized) {
            return false;
        }
        if (tokenized === undefined) {
            this.unloadedUseTargets.delete(key);
        } else {
            this.unloadedUseTargets.set(key, tokenized);
        }
        return true;
    }

    /**
     * The file that BBj finds first for the USE path `path` in `documentUri`, when that file is
     * tokenized. Answers from memory: a loaded document decides by its own text, any other file
     * by what the document builder recorded.
     */
    public findTokenizedUseTarget(path: string, documentUri: URI): URI | undefined {
        const candidates = programPathCandidates(path, documentUri, this.getWorkspaceFolderUris(), this.settings?.prefixes ?? []);
        for (const uri of candidates) {
            const document = this.langiumDocuments.getDocument(uri);
            const tokenized = document
                ? document.textDocument.getText().startsWith(TOKENIZED_BBJ_MAGIC_TEXT)
                : this.unloadedUseTargets.get(uri.toString());
            if (tokenized !== undefined) {
                return tokenized ? uri : undefined;
            }
        }
        return undefined;
    }

    /**
     * The directory whose files `documentUri` can USE although no workspace traversal indexed
     * them: its own, when the document lies under no workspace folder. Undefined for documents
     * inside a folder, and for PREFIX library files that are not open.
     */
    public looseWorkingDirectory(documentUri: URI, textDocuments: TextDocumentProvider | undefined): URI | undefined {
        if (documentUri.scheme !== 'file') {
            return undefined;
        }
        if (this.getWorkspaceFolderUris().some(root => root.scheme === 'file' && isPathInside(root.fsPath, documentUri.fsPath))) {
            return undefined;
        }
        if (this.isClosedLibraryDocument(documentUri, textDocuments) && !this.looseUseTargets.has(documentUri.toString())) {
            return undefined;
        }
        return programWorkingDirectory(documentUri, []);
    }

    public isExternalDocument(documentUri: URI): boolean {
        if (this.looseUseTargets.has(documentUri.toString())) {
            return true;
        }
        if (this.settings?.prefixes) {
            for (const prefix of this.settings?.prefixes) {
                // TODO check that document is part of the workspace folders
                // Membership is decided on path segments (issue #579), not a raw string
                // prefix -- a sibling directory that merely shares a name prefix (e.g.
                // /libs/foo2 against the prefix /libs/foo) is not external.
                if (prefix.length > 0 && isPathInside(URI.file(prefix).fsPath, documentUri.fsPath)) {
                    return true;
                }
            }
        }
        return false;
    }

    /**
     * Whether `documentUri` is a library file (in PREFIX, or a loose USE target) that is not open
     * in an editor. Such a document is loaded only so USE statements can resolve: it is not validated or compiled and
     * is linked by member signature only. Every document that is open gets full language support
     * wherever it lives on disk, so a PREFIX file stops being a closed library document the
     * moment the client opens it. `textDocuments` is the caller's own text-document store, so
     * "open" means what the caller already means by it.
     */
    public isClosedLibraryDocument(documentUri: URI, textDocuments: TextDocumentProvider | undefined): boolean {
        return this.isExternalDocument(documentUri) && !textDocuments?.get(documentUri);
    }

    public setConfigPath(path: string): void {
        this.configPath = path;
    }

    /**
     * The one shared answer to "which file is the BBj config file", derived from this
     * instance's current `configPath`/`bbjdir` fields through the single shared resolver.
     */
    public getResolvedConfigPath(): ResolvedConfigPath {
        return resolveConfigPath({ configPathSetting: this.configPath, bbjHome: this.bbjdir });
    }

    /**
     * The snapshot the hot-reload relevance gate compares against: the normalized consumed
     * config content (see `consumedConfigSnapshot`) captured at the instant `initializeWorkspace`
     * last read the resolved config path. Set in all three read branches, so a file going
     * missing after a successful earlier read is a detectable transition rather than a stale
     * leftover value.
     */
    public getConsumedConfigSnapshot(): string {
        return this.consumedConfigSnapshotValue;
    }

    /** The effective `bbj.compiler.*` configuration, nested one level under `compiler` (#571). */
    public getCompilerConfig(): Record<string, unknown> {
        return this.compilerConfig;
    }

    /**
     * Merge `config` into the current compiler configuration: keys present in `config` win,
     * keys absent from it keep their current value. This is a merge (never a wholesale
     * replace) so a VS Code settings push that carries no output directory can never erase
     * the `compilerOutputDirectory` seed set at `onInitialize` (#571).
     */
    public setCompilerConfig(config: Record<string, unknown> | undefined): void {
        if (!config) {
            return;
        }
        this.compilerConfig = { ...this.compilerConfig, ...config };
    }
}

export function parseSettings(input: string, prefixfromconfigbbx: string | undefined): { prefixes: string[], classpath: string[] } {

    const props: KeyValuePairObject = getProperties(input);
    let cp = "";
    if (props.classpath) {
        cp = resolveTilde(props.classpath);
    }

    let pfx = ""
    if (props.PREFIX) {
        pfx = props.PREFIX;
    } else if (prefixfromconfigbbx)
        pfx = prefixfromconfigbbx;

    return { prefixes: collectPrefixes(pfx), classpath: cp.split(path.delimiter) };
}

export function safeUri(input: string): URI {
    return input.startsWith('file://') ? URI.parse(input) : URI.file(input);
}
export function joinPath(base: URI, ...segments: string[]): URI {
    const path = [base.path, ...segments].join('/');
    const normalized = path.replace(/\/+/g, '/');
    return base.with({ path: normalized });
}

export function collectPrefixes(input: string): string[] {
    return input.split(" ").map(entry => resolveTilde(entry.trim().slice(1, -1)))
}

export function resolveTilde(input: string): string {
    return input.replaceAll('~', os.homedir())
}

async function tryInitializeJavaDoc(javadocProvider: JavadocProvider, wsJavadocFolders: URI[], fileSystemProvider: FileSystemProvider, cancelToken: CancellationToken = CancellationToken.None) {
    try {
        if (!javadocProvider.isInitialized()) {
            return await javadocProvider.initialize(wsJavadocFolders, fileSystemProvider, cancelToken);
        }
    } catch (e) {
        console.error(e);
    }
}

