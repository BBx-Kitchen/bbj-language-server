import { AstNode, AstNodeDescription, AstUtils, GrammarAST, isJSDoc, MaybePromise, ReferenceInfo, UriUtils } from "langium";
import type { AstNodeLocator, CommentProvider, FileSystemProvider, LangiumDocument, LangiumDocumentFactory, LangiumDocuments, Stream } from "langium";
import { CompletionAcceptor, CompletionContext, CompletionValueItem, DefaultCompletionProvider, NextFeature } from "langium/lsp";
import { CancellationToken, CompletionItem, CompletionItemKind, CompletionItemTag, CompletionList, CompletionParams, TextEdit } from "vscode-languageserver";
import { URI } from "vscode-uri";
import { AsyncLocalStorage } from "node:async_hooks";
import { documentationHeader, methodSignature } from "./bbj-hover.js";
import { isFunctionNodeDescription, type FunctionNodeDescription, getClass } from "./bbj-nodedescription-provider.js";
import { BbjClass, ConstructorCall, FieldDecl, isBbjClass, isBBjTypeRef, isConstructorCall, isDocumented, isFieldDecl, isJavaClass, isJavaField, isJavaMethod, isJavaTypeRef, isMethodDecl, isSimpleTypeRef, LibEventType, LibSymbolicLabelDecl, MethodDecl } from "./generated/ast.js";
import { bbjConstructors, isBbjConstructor } from "./bbj-constructors.js";
import { findLeafNodeAtOffset } from "./bbj-validator.js";
import { BBjServices } from "./bbj-module.js";
import { JavaInteropService } from "./java-interop.js";
import { escapeJavadocMarkdown, escapeMarkdown, isJavaQualifiedName, toFenceSafeLine } from "./java-peer-guard.js";
import { BBjWorkspaceManager } from "./bbj-ws-manager.js";
import { useInsertPosition } from "./bbj-use-insert.js";
import { programPathBaseDirectories } from "./program-path-resolution.js";
import { logger } from "./logger.js";
import { suffixType, variableHover } from "./bbj-variable-hover.js";
import type { TypeInferer } from "./bbj-type-inferer.js";


/**
 * Cache size for {@link BBjCompletionProvider.findClassCandidatesByPrefixCached}'s memoization
 * (P61-D3-004). Small and fixed — this only needs to absorb duplicate lookups for the *same*
 * prefix within a short window (Langium's own completion engine can invoke
 * `completionForCrossReference` more than once for the same cross-reference feature at one
 * offset), not to serve as a long-lived class-index cache in its own right.
 */
const AUTO_IMPORT_PREFIX_CACHE_SIZE = 20;

/**
 * How long a cached prefix result is trusted before a fresh `findClassCandidatesByPrefix` lookup
 * is required (ms). Bounds staleness against `JavaInteropService`'s class index growing mid-session
 * (a class resolving after its simple-name prefix was first cached) to at most this window; the
 * index only grows over a session, so a short-lived stale hit self-heals on the next completion
 * request for that prefix.
 */
const AUTO_IMPORT_PREFIX_CACHE_TTL_MS = 2000;

/**
 * Holds the cancellation token of the completion request currently executing, scoped per request
 * rather than per provider instance. `completionForCrossReference` is invoked deep inside the base
 * provider's own completion algorithm without a cancellation token in its signature, so an instance
 * field used to be the only way for it to reach the request's token — but a singleton provider
 * serves every open document, and a second concurrent request on a different document would
 * overwrite that field before the first request's async chain ever read it (issue #498).
 * `AsyncLocalStorage` instead follows each request's own async continuation, so two concurrent
 * requests each keep observing only their own token no matter how their awaits interleave.
 */
const completionRequestToken = new AsyncLocalStorage<CancellationToken | undefined>();

/**
 * Set while a member completion request runs, per request like {@link completionRequestToken}: a
 * global completion running beside it must not be restricted too. In that mode we only want the
 * receiver's members, not the keywords / lexical symbols the parser also predicts because the
 * MemberCall `member` reference is grammatically optional (see getCompletion). Holds the labels
 * of the items to leave out (see {@link BBjCompletionProvider.getMemberCompletion}).
 */
const memberDropLabels = new AsyncLocalStorage<Set<string>>();

export class BBjCompletionProvider extends DefaultCompletionProvider {

    protected readonly typeInferer: TypeInferer;
    protected readonly langiumDocuments: LangiumDocuments;
    protected readonly astNodeLocator: AstNodeLocator;

    /** Minimum typed prefix before offering (potentially many) auto-import class suggestions. */
    protected static readonly AUTO_IMPORT_MIN_PREFIX = 2;

    override readonly completionOptions = {
        // '"' auto-triggers file-path completion inside a RUN/CALL file id (`RUN "`); it is a no-op
        // (empty list) for every other string literal — see getCompletion.
        triggerCharacters: ['#', '(', '.', '"']
    };

    /**
     * Prefix -> cached `findClassCandidatesByPrefix` lookup memoization for
     * {@link completeAutoImportClasses} (P61-D3-004). Keyed on the lowercased prefix only, not
     * per-document: the underlying lookup depends solely on `JavaInteropService`'s workspace-wide
     * Java class index, which every document shares, so a hit computed for one document's prefix
     * is exactly the answer another document's identical prefix would compute too — no
     * cross-document data leak (T-67-04-04). Bounded by both a small LRU-style size cap
     * ({@link AUTO_IMPORT_PREFIX_CACHE_SIZE}) and a short TTL ({@link AUTO_IMPORT_PREFIX_CACHE_TTL_MS})
     * so a prefix cached before the class index grew mid-session goes stale for at most that
     * window, never for the life of the server process (T-67-04-02).
     *
     * Caches the in-flight `Promise`, not just its resolved value: Langium's own completion engine
     * awaits every matched grammar feature concurrently (`Promise.all`), so two
     * `completeAutoImportClasses` calls for the same prefix within one request can both reach this
     * cache before either has resolved. Caching the promise itself (set synchronously, before any
     * `await`) means the second caller shares the first caller's in-flight request instead of
     * racing a duplicate one.
     */
    protected readonly autoImportPrefixCache = new Map<string, { promise: Promise<string[]>; cachedAt: number }>();

    protected readonly documentFactory: LangiumDocumentFactory;
    protected readonly javaInterop: JavaInteropService;
    protected readonly fileSystemProvider: FileSystemProvider;
    protected readonly wsManager: BBjWorkspaceManager;
    protected readonly commentProvider: CommentProvider;

    constructor(services: BBjServices) {
        super(services);
        this.typeInferer = services.types.Inferer;
        this.langiumDocuments = services.shared.workspace.LangiumDocuments;
        this.astNodeLocator = services.workspace.AstNodeLocator;
        this.documentFactory = services.shared.workspace.LangiumDocumentFactory;
        this.javaInterop = services.java.JavaInteropService;
        this.fileSystemProvider = services.shared.workspace.FileSystemProvider;
        this.wsManager = services.shared.workspace.WorkspaceManager as BBjWorkspaceManager;
        this.commentProvider = services.documentation.CommentProvider;
    }

    /** A BBj class, method or field whose `/** ... *\/` doc comment has a `@deprecated` tag. */
    protected hasDeprecatedDocComment(node: AstNode): boolean {
        if (!isMethodDecl(node) && !isFieldDecl(node) && !isBbjClass(node)) {
            return false;
        }
        const comment = this.commentProvider.getComment(node);
        // Not Langium's parseJSDoc: it throws on an inline tag without text, such as `{@inheritDoc}`.
        return !!comment && isJSDoc(comment) && /^\s*(?:\/\*\*|\*)?\s*@deprecated(?![\p{L}\p{N}])/mu.test(comment);
    }

    protected override async completionForCrossReference(context: CompletionContext, next: NextFeature<GrammarAST.CrossReference>, acceptor: CompletionAcceptor): Promise<void> {
        // Record the simple names the default (in-scope) completion already offers, so an
        // auto-import suggestion is not duplicated for a class that is already imported.
        const offered = new Set<string>();
        const recording: CompletionAcceptor = (ctx, item) => { if (item.label) { offered.add(item.label); } acceptor(ctx, item); };
        await super.completionForCrossReference(context, next, recording);

        if (!memberDropLabels.getStore() && this.isClassCrossReference(next.feature) && this.isTypeReferencePosition(context)) {
            await this.completeAutoImportClasses(context, offered, acceptor, completionRequestToken.getStore());
        }
    }

    /**
     * One candidate per name and type, the innermost first: `this!` is in the scope of the class
     * and of each BBj superclass. Langium merges only items with the same detail, and the detail
     * is the declaration, which differs. Overloads (functions) and events keep their own detail.
     */
    protected override getReferenceCandidates(refInfo: ReferenceInfo, context: CompletionContext): Stream<AstNodeDescription> {
        return super.getReferenceCandidates(refInfo, context).distinct(candidate =>
            isFunctionNodeDescription(candidate) || candidate.type === LibEventType.$type
                ? candidate
                : `${candidate.type}_${candidate.name}`);
    }

    /** True if the cross-reference being completed targets a `Class` (BBj or Java type reference). */
    protected isClassCrossReference(feature: GrammarAST.AbstractElement): boolean {
        if (!GrammarAST.isCrossReference(feature)) {
            return false;
        }
        return (feature.type.ref?.name ?? feature.type.$refText) === 'Class';
    }

    /**
     * True only where inserting a class name makes sense as a *type*: a declared/cast/extends type
     * reference node, or a constructor class right after `new`. A bare class name is also grammatically
     * a valid expression, so without this guard auto-import would fire in argument/assignment
     * positions (e.g. `new TreeMap(Tree|)`) and nest a class where a value is expected.
     */
    protected isTypeReferencePosition(context: CompletionContext): boolean {
        const node = context.node;
        if (node && (isSimpleTypeRef(node) || isBBjTypeRef(node) || isJavaTypeRef(node))) {
            return true;
        }
        // A not-yet-completed `new X` does not parse as a ConstructorCall, so detect it from the
        // preceding `new` keyword (BBj is case-insensitive).
        const textBefore = context.textDocument.getText().substring(0, context.tokenOffset);
        return /\bnew\s+$/i.test(textBefore);
    }

    /**
     * Offers Java classes whose simple name matches the typed prefix but which are not yet
     * imported, inserting the class name and the corresponding `use` statement in one step
     * (issue #447). Coverage depends on the class index (complete when the augmented bbj-ls is
     * present, otherwise classes already resolved this session).
     */
    protected async completeAutoImportClasses(context: CompletionContext, alreadyOffered: Set<string>, acceptor: CompletionAcceptor, cancelToken?: CancellationToken): Promise<void> {
        if (cancelToken?.isCancellationRequested) {
            return;
        }
        const prefix = context.textDocument.getText().substring(context.tokenOffset, context.offset);
        if (prefix.length < BBjCompletionProvider.AUTO_IMPORT_MIN_PREFIX) {
            return;
        }
        const fqns = await this.findClassCandidatesByPrefixCached(prefix);
        if (cancelToken?.isCancellationRequested) {
            return;
        }
        if (fqns.length === 0) {
            return;
        }
        const insertPosition = useInsertPosition(context.document);
        let dropped = 0;
        for (const fqn of fqns) {
            // A candidate that is not a Java qualified name is dropped before its simple name is
            // even computed (issue #525), so it never consumes — and hides — a valid candidate
            // that happens to share the same simple name.
            if (!isJavaQualifiedName(fqn)) {
                dropped++;
                continue;
            }
            const simple = fqn.substring(fqn.lastIndexOf('.') + 1);
            if (alreadyOffered.has(simple)) {
                continue; // already reachable in scope — no `use` needed
            }
            alreadyOffered.add(simple);
            acceptor(context, {
                label: simple,
                kind: CompletionItemKind.Class,
                detail: `Auto-import ${fqn}`,
                labelDetails: { description: fqn },
                sortText: `zzzz${simple}`, // rank below in-scope suggestions
                additionalTextEdits: [TextEdit.insert(insertPosition, `use ${fqn}\n`)],
                documentation: { kind: 'markdown', value: `Adds \`use ${fqn}\`` }
            });
        }
        if (dropped > 0) {
            logger.debug(() => `Dropped ${dropped} auto-import candidate(s) that are not Java qualified names`);
        }
    }

    /**
     * Memoizes {@link JavaInteropService.findClassCandidatesByPrefix} by lowercased prefix:
     * typing continues to hit a fresh lookup per distinct prefix, but a repeated lookup for the
     * *same* prefix within {@link AUTO_IMPORT_PREFIX_CACHE_TTL_MS} is served from cache instead of
     * re-running the underlying scan. See {@link autoImportPrefixCache}'s own doc comment for the
     * cache-key/invalidation rationale.
     *
     * Takes no cancellation token: the underlying lookup this creates can be shared by several
     * concurrent completion requests for the same prefix (see the in-flight-promise comment
     * below), so it must not be tied to any one caller's token — cancelling the request that
     * happens to create it must not reject the promise every other concurrent waiter is sharing
     * (issue #498). Each waiter still checks its own token right after this call returns, in
     * {@link completeAutoImportClasses}.
     */
    protected findClassCandidatesByPrefixCached(prefix: string): Promise<string[]> {
        const key = prefix.toLowerCase();
        const now = Date.now();
        const cached = this.autoImportPrefixCache.get(key);
        if (cached && (now - cached.cachedAt) < AUTO_IMPORT_PREFIX_CACHE_TTL_MS) {
            // Refresh recency: delete + re-insert so Map's insertion-order iteration (used below
            // to evict the oldest entry) treats this key as freshly used.
            this.autoImportPrefixCache.delete(key);
            this.autoImportPrefixCache.set(key, cached);
            return cached.promise;
        }
        // Set the in-flight promise into the cache synchronously, before awaiting it, so a
        // concurrent call for the same prefix (see this field's own doc comment) shares this
        // request instead of starting a duplicate one.
        const promise = this.javaInterop.findClassCandidatesByPrefix(prefix, undefined, undefined);
        this.autoImportPrefixCache.set(key, { promise, cachedAt: now });
        // A failed lookup must not poison the cache for the rest of the TTL window — drop it so
        // the next call retries instead of re-throwing a stale rejection.
        promise.catch(() => { this.autoImportPrefixCache.delete(key); });
        if (this.autoImportPrefixCache.size > AUTO_IMPORT_PREFIX_CACHE_SIZE) {
            const oldestKey = this.autoImportPrefixCache.keys().next().value;
            if (oldestKey !== undefined) {
                this.autoImportPrefixCache.delete(oldestKey);
            }
        }
        return promise;
    }

    protected override completionFor(context: CompletionContext, next: NextFeature, acceptor: CompletionAcceptor): MaybePromise<void> {
        if (memberDropLabels.getStore() && !this.isMemberReference(next.feature) && !this.isJavaSymbolReference(next.feature)) {
            // Suppress everything except the `member` cross-reference of a MemberCall and the
            // `symbol` cross-reference of a JavaSymbol (the package/class parts of a `use` path).
            return;
        }
        return super.completionFor(context, next, acceptor);
    }

    /** `this!`, `super!` and BBj constructors: in scope inside a class, but no members of a receiver. */
    protected isNotAMember(nodeDescription: AstNodeDescription): boolean {
        if (nodeDescription.name === 'this!' || nodeDescription.name === 'super!') {
            return true;
        }
        const node = nodeDescription.node;
        return !!node && isMethodDecl(node) && isBbjConstructor(node);
    }

    /** True if `feature` is the cross-reference of the `member=[...]` assignment in the MemberCall rule. */
    protected isMemberReference(feature: GrammarAST.AbstractElement): boolean {
        if (!GrammarAST.isCrossReference(feature)) {
            return false;
        }
        const assignment = GrammarAST.isAssignment(feature.$container) ? feature.$container : undefined;
        return assignment?.feature === 'member';
    }

    /**
     * True if `feature` is the `symbol=[JavaPackageLike:ID]` cross-reference of the JavaSymbol rule,
     * i.e. a package/class part of a `use` path (`use java.util.HashMap`). Checked so the '.' trigger
     * still offers package/class suggestions after a dot in a USE statement (issue #453). The rule
     * check keeps this precise so an unrelated `symbol` assignment cannot slip through.
     */
    protected isJavaSymbolReference(feature: GrammarAST.AbstractElement): boolean {
        if (!GrammarAST.isCrossReference(feature)) {
            return false;
        }
        const assignment = GrammarAST.isAssignment(feature.$container) ? feature.$container : undefined;
        if (assignment?.feature !== 'symbol') {
            return false;
        }
        const rule = GrammarAST.isParserRule(assignment.$container) ? assignment.$container : undefined;
        return rule?.name === 'JavaSymbol';
    }

    override async getCompletion(document: LangiumDocument, params: CompletionParams, cancelToken?: CancellationToken): Promise<CompletionList | undefined> {
        // Enter per-request storage for the whole lifetime of this request (see
        // completionRequestToken's own doc comment) so completeAutoImportClasses, reached deep
        // inside the base provider's own completion algorithm, still observes this request's own
        // token even while another concurrent request for a different document is in flight on
        // this same singleton provider instance.
        return completionRequestToken.run(cancelToken, () => this.computeCompletion(document, params, cancelToken));
    }

    /**
     * The actual completion algorithm, run inside {@link completionRequestToken}'s per-request
     * storage by {@link getCompletion}. `cancelToken` is threaded through to
     * getFieldCompletion/getFilePathCompletion as a direct parameter, and reaches
     * completeAutoImportClasses via a read of that per-request storage in
     * completionForCrossReference, so a request the client has already superseded stops at the
     * next await boundary instead of running to completion.
     */
    protected async computeCompletion(document: LangiumDocument, params: CompletionParams, cancelToken?: CancellationToken): Promise<CompletionList | undefined> {
        if (params.context?.triggerCharacter === '#') {
            return this.getFieldCompletion(document, params, cancelToken);
        }
        if (params.context?.triggerCharacter === '(') {
            // '(' auto-trigger: return constructor items or an empty list — NEVER fall through
            // to the slow default provider, which would produce irrelevant keyword suggestions.
            return this.getConstructorCompletion(document, params) ?? { items: [], isIncomplete: false };
        }
        if (params.context?.triggerCharacter === '"') {
            // '"' auto-trigger: the opening quote of a RUN/CALL file id (`RUN "`, `CALL "`). Offer
            // reachable file paths, or an empty list for any other string literal — NEVER fall
            // through to the default provider, which would offer irrelevant keywords inside a string.
            return await this.getFilePathCompletion(document, params, cancelToken) ?? { items: [], isIncomplete: false };
        }
        if (params.context?.triggerCharacter === '.') {
            // '.' is the member-access operator (MemberCall). The grammar makes the member
            // reference optional so a not-yet-typed member (`receiver.`) doesn't abort the
            // enclosing class/method rule — otherwise error recovery strips the class from the
            // AST and the receiver (a field, `this!`/`super!`, ...) can no longer be resolved.
            // The trade-off is that the parser now also predicts a *following statement* at this
            // position, so the default provider would offer keywords and every lexically visible
            // symbol. While the dot trigger is active we restrict completion to the MemberCall
            // `member` reference (see completionFor), so only the receiver's members are offered.
            return this.getMemberCompletion(document, params, cancelToken);
        }
        // Non-trigger completion (Ctrl+Space). `:` is not a trigger character, so inside the
        // `::...::` file-path segment of a `use`/`declare` only a plain Ctrl+Space reaches here.
        // Offer reachable `.bbj` files / subdirectories there — the grammar treats the path as a
        // single opaque terminal, so the default completion engine has nothing to offer.
        const filePathCompletion = await this.getFilePathCompletion(document, params, cancelToken);
        if (filePathCompletion) {
            return filePathCompletion;
        }
        if (isInsideStringOrRem(textBeforeCursor(document, params.position))) {
            return { items: [], isIncomplete: false };
        }
        if (isMemberAccessPosition(document, params.position)) {
            // Ctrl+Space right after `receiver.` (or `receiver.pre`): the same members as the '.'
            // trigger, not the members buried among every keyword and visible symbol (#774).
            return this.getMemberCompletion(document, params, cancelToken);
        }
        // Non-trigger completion (Ctrl+Space) — try constructor first, then fall through to default
        const constructorCompletion = this.getConstructorCompletion(document, params);
        if (constructorCompletion) {
            return constructorCompletion;
        }
        const completion = await super.getCompletion(document, params, cancelToken);
        return completion ? this.dedupeAutoImportItems(completion) : completion;
    }

    /**
     * Members of the receiver before the '.', and nothing else. `this!`/`super!` are left out:
     * they are valid only as `#this!`/`#super!`, which '#' completion offers; so are a BBj
     * class's constructors, which are called with `new`, never through a receiver (#774).
     */
    protected async getMemberCompletion(document: LangiumDocument, params: CompletionParams, cancelToken?: CancellationToken): Promise<CompletionList | undefined> {
        const dropLabels = new Set<string>();
        const list = await memberDropLabels.run(dropLabels, () => super.getCompletion(document, params, cancelToken));
        if (list) {
            list.items = list.items.filter(item => !dropLabels.has(item.label));
        }
        return list;
    }

    /**
     * Drops auto-import suggestions that duplicate a class already offered in scope (which needs no
     * `use`), or that another grammar feature already produced. Cross-reference completion runs
     * per grammar feature, so this cross-feature pass is where such duplicates are removed.
     */
    protected dedupeAutoImportItems(list: CompletionList): CompletionList {
        const isAutoImport = (item: CompletionItem) => item.detail?.startsWith('Auto-import ') ?? false;
        const inScopeLabels = new Set(list.items.filter(item => !isAutoImport(item)).map(item => item.label));
        const seenAutoImport = new Set<string>();
        list.items = list.items.filter(item => {
            if (!isAutoImport(item)) {
                return true;
            }
            if (inScopeLabels.has(item.label) || seenAutoImport.has(item.label)) {
                return false;
            }
            seenAutoImport.add(item.label);
            return true;
        });
        return list;
    }

    /**
     * File-path completion inside the `::...::` segment of a `use`/`declare` statement, and inside
     * the file-name string literal of a `RUN`/`CALL` statement (issue #456). Returns subdirectory
     * (drill-down) and `.bbj` file items reachable from the working directory (the workspace folder
     * that contains the file, or the file's directory outside every folder) and every configured
     * PREFIX path; returns undefined when the cursor is not in such a
     * path position (so completion falls through to the default provider — e.g. class completion
     * after the closing `::`).
     *
     * Fail-safe: any file-system/resolution error yields an empty list rather than a thrown
     * exception, so a broken prefix never breaks completion.
     */
    protected async getFilePathCompletion(document: LangiumDocument, params: CompletionParams, cancelToken?: CancellationToken): Promise<CompletionList | undefined> {
        if (cancelToken?.isCancellationRequested) {
            return undefined;
        }
        const text = document.textDocument.getText();
        const cursorOffset = document.textDocument.offsetAt(params.position);
        const lineStartOffset = document.textDocument.offsetAt({ line: params.position.line, character: 0 });
        let lineEndOffset = text.indexOf('\n', cursorOffset);
        if (lineEndOffset === -1) {
            lineEndOffset = text.length;
        }
        const lineText = text.substring(lineStartOffset, lineEndOffset);
        const pathContext = parseFilePathCompletionContext(lineText, params.position.character)
            ?? parseRunCallFilePathContext(lineText, params.position.character);
        if (!pathContext) {
            return undefined;
        }

        // Range covering only the leaf prefix already typed, so accepting an item replaces just
        // that prefix (not the whole path) regardless of how the client tokenises `/` and `.`.
        const prefixStart = document.textDocument.positionAt(cursorOffset - pathContext.prefix.length);
        const replaceRange = { start: prefixStart, end: params.position };

        const items = await this.collectFilePathItems(document.uri, pathContext, replaceRange);
        if (cancelToken?.isCancellationRequested) {
            return undefined;
        }
        // isIncomplete so the client re-queries as the path is typed further (e.g. crossing into a
        // subdirectory after a '/'), rather than filtering the first directory's list forever.
        return { items, isIncomplete: true };
    }

    /**
     * Enumerates the subdirectories and `.bbj` files of `pathContext.dir` under each base directory
     * (the working directory, then every PREFIX path), filtered by the leaf prefix. Deduplicated
     * by name across bases; never throws.
     */
    protected async collectFilePathItems(
        docUri: URI,
        pathContext: FilePathCompletionContext,
        replaceRange: { start: { line: number, character: number }, end: { line: number, character: number } }
    ): Promise<CompletionItem[]> {
        let baseDirs: URI[];
        try {
            baseDirs = programPathBaseDirectories(
                docUri,
                this.wsManager.getWorkspaceFolderUris(),
                this.wsManager.getSettings()?.prefixes ?? []
            );
        } catch {
            // Settings/workspace not available — the current file's directory is still usable.
            baseDirs = [UriUtils.dirname(docUri)];
        }

        const prefixLower = pathContext.prefix.toLowerCase();
        const seen = new Set<string>();
        const items: CompletionItem[] = [];
        for (const baseDir of baseDirs) {
            let dirUri: URI;
            try {
                dirUri = pathContext.dir ? UriUtils.resolvePath(baseDir, pathContext.dir) : baseDir;
            } catch {
                continue;
            }
            let entries;
            try {
                entries = await this.fileSystemProvider.readDirectory(dirUri);
            } catch {
                // Missing/unreadable directory (e.g. an unresolved prefix) — skip this base.
                continue;
            }
            for (const entry of entries) {
                const name = UriUtils.basename(entry.uri);
                if (!name || !name.toLowerCase().startsWith(prefixLower)) {
                    continue;
                }
                if (entry.isDirectory) {
                    const key = 'dir:' + name.toLowerCase();
                    if (seen.has(key)) {
                        continue;
                    }
                    seen.add(key);
                    items.push({
                        label: name + '/',
                        kind: CompletionItemKind.Folder,
                        sortText: '0_' + name.toLowerCase(), // directories first (drill-down)
                        textEdit: TextEdit.replace(replaceRange, name + '/'),
                        // Re-open completion after the slash so the user can keep drilling down.
                        command: { title: 'Suggest', command: 'editor.action.triggerSuggest' }
                    });
                } else if (entry.isFile && name.toLowerCase().endsWith('.bbj')) {
                    const key = 'file:' + name.toLowerCase();
                    if (seen.has(key)) {
                        continue;
                    }
                    seen.add(key);
                    items.push({
                        label: name,
                        kind: CompletionItemKind.File,
                        sortText: '1_' + name.toLowerCase(),
                        textEdit: TextEdit.replace(replaceRange, name)
                    });
                }
            }
        }
        return items;
    }

    protected async getFieldCompletion(document: LangiumDocument, params: CompletionParams, cancelToken?: CancellationToken): Promise<CompletionList | undefined> {
        if (cancelToken?.isCancellationRequested) {
            return undefined;
        }
        // Get cursor position (the # has already been typed)
        const offset = document.textDocument.offsetAt(params.position);
        const rootNode = document.parseResult.value;

        // Find the leaf node at the # character position (cursor is after #, so offset - 1)
        if (!rootNode.$cstNode) {
            return undefined;
        }
        const leafNode = findLeafNodeAtOffset(rootNode.$cstNode, offset - 1);

        // Locate the enclosing class method. A dangling `#` (no field name typed yet)
        // is an unsatisfiable cross-reference: because newlines are hidden whitespace,
        // the parser scans past the line end and error recovery unwinds the enclosing
        // class/method out of the AST, so the container lookup below finds nothing.
        // In that case, recover the class/method by reparsing a copy of the document
        // with a synthetic identifier inserted after the `#` (issue #445).
        let method = leafNode ? AstUtils.getContainerOfType(leafNode.astNode, isMethodDecl) : undefined;
        let klass = leafNode ? AstUtils.getContainerOfType(leafNode.astNode, isBbjClass) : undefined;

        // Only reparse when the class may have collapsed. A clean parse means the AST is
        // trustworthy: if it says we are not in a class method (e.g. a channel `#1` at
        // program scope), we are not, and there is nothing to recover — so skip the cost.
        if ((!method || !klass) && document.parseResult.parserErrors.length > 0) {
            const recovered = this.recoverCollapsedClassMethod(document, offset);
            method = recovered.method;
            klass = recovered.klass;
        }

        if (!method || !klass) {
            // Not inside a class method — don't provide field completion
            return undefined;
        }
        if (cancelToken?.isCancellationRequested) {
            // Recovery above may have reparsed a throwaway document copy; don't build items for a
            // request the client has already superseded.
            return undefined;
        }

        const items = this.buildInstanceMemberItems(klass);
        for (const item of items) {
            if (followingSuffixLength(document.textDocument, offset, item.label) > 0) {
                item.textEdit = TextEdit.replace(
                    { start: params.position, end: document.textDocument.positionAt(offset + 1) }, item.label);
            }
        }
        return { items, isIncomplete: false };
    }

    /**
     * Builds the completion items offered after a `#` inside a class method (issue #455):
     * the class's fields and methods (own = all visibilities; inherited = public/protected),
     * plus the pseudo-members `this!` and `super!`. All insert their bare name without the
     * leading `#` (which the user has already typed), matching the `#name!` / `#name` syntax.
     */
    protected buildInstanceMemberItems(klass: BbjClass): CompletionItem[] {
        const items: CompletionItem[] = [];

        // Fields (own: all visibilities; inherited: public/protected)
        for (const field of this.collectFields(klass)) {
            const fieldType = getClass(field.type)?.name ?? 'Object';
            items.push({
                label: field.name,
                kind: CompletionItemKind.Variable,
                detail: `${fieldType} field`,
                insertText: field.name,  // Insert field name without #
                sortText: field.name
            });
        }

        // Methods (own: all visibilities; inherited: public/protected)
        for (const methodMember of this.collectMethods(klass)) {
            const paramList = methodMember.params.map(p => p.name).join(', ');
            const returnType = methodMember.voidReturn || !methodMember.returnType
                ? 'void'
                : (getClass(methodMember.returnType)?.name ?? 'Object');
            items.push({
                label: methodMember.name,
                kind: CompletionItemKind.Method,
                detail: `${methodMember.name}(${paramList}): ${returnType} method`,
                insertText: methodMember.name,  // Insert method name without #
                sortText: methodMember.name
            });
        }

        // Pseudo-members `this!` and `super!` — valid as `#this!` / `#super!` in BBj.
        // `super!` only exists when the class actually extends a superclass.
        items.push({
            label: 'this!',
            kind: CompletionItemKind.Keyword,
            detail: 'Current instance',
            insertText: 'this!',
            sortText: 'this!'
        });
        if (klass.extends.length > 0) {
            items.push({
                label: 'super!',
                kind: CompletionItemKind.Keyword,
                detail: 'Superclass instance',
                insertText: 'super!',
                sortText: 'super!'
            });
        }

        return items;
    }

    /**
     * Recover the class/method enclosing a dangling `#` when error recovery has
     * collapsed them out of the AST (issue #445). A dangling `#` has no field name,
     * so the `SymbolRef.symbol` reference is unsatisfiable; because newlines are hidden
     * whitespace the parser scans past the line end and unwinds the whole class. This
     * reparses a throwaway copy of the document with a synthetic identifier inserted
     * right after the `#`, which keeps the class intact, and reads the enclosing
     * class/method back from that copy at the same offset.
     *
     * The copy is only parsed — never registered, indexed, or built — so it cannot
     * pollute the workspace and has no side effects; it is discarded when this returns.
     * The recovered class always yields the class's own fields; inherited fields resolve
     * on a best-effort basis via the global index in a running server.
     */
    protected recoverCollapsedClassMethod(document: LangiumDocument, offset: number): { method?: MethodDecl, klass?: BbjClass } {
        const text = document.textDocument.getText();
        // The cursor sits directly after the triggering `#`; bail if that is not the case.
        if (text.charAt(offset - 1) !== '#') {
            return {};
        }
        const patched = text.slice(0, offset) + FIELD_COMPLETION_PROBE_ID + text.slice(offset);
        // Keep the `.bbj` extension so the service registry resolves BBj services for the probe.
        const probeUri = document.uri.with({ path: document.uri.path + '.__field-probe__.bbj' });
        const probeRoot = this.documentFactory.fromString(patched, probeUri).parseResult.value;
        if (!probeRoot.$cstNode) {
            return {};
        }
        const probeLeaf = findLeafNodeAtOffset(probeRoot.$cstNode, offset);
        if (!probeLeaf) {
            return {};
        }
        return {
            method: AstUtils.getContainerOfType(probeLeaf.astNode, isMethodDecl),
            klass: AstUtils.getContainerOfType(probeLeaf.astNode, isBbjClass)
        };
    }

    /** The constructors of `X` where the argument list of `new X(` is still empty; `undefined` elsewhere. */
    protected getConstructorCompletion(document: LangiumDocument, params: CompletionParams): CompletionList | undefined {
        const offset = document.textDocument.offsetAt(params.position);
        const rootNode = document.parseResult.value;
        if (!rootNode.$cstNode) return undefined;

        const leafNode = findLeafNodeAtOffset(rootNode.$cstNode, offset);
        if (!leafNode) return undefined;

        // Walk up to find ConstructorCall
        const constructorCall = AstUtils.getContainerOfType(leafNode.astNode, isConstructorCall) as ConstructorCall | undefined;
        if (!constructorCall) return undefined;

        // Any other position in the call takes an expression or the class name, not a constructor
        const textBefore = document.textDocument.getText().substring(0, offset);
        if (constructorCall.args.length > 0 || !/\bnew\s+(?:::.*?::)?[\w.@\s:]+\([\s:]*$/i.test(textBefore)) return undefined;

        // Resolve the class being constructed
        const klass = getClass(constructorCall.klass);
        if (!klass) return undefined;

        const items: CompletionItem[] = [];

        if (isJavaClass(klass)) {
            const constructors = klass.constructors ?? [];
            for (const ctor of constructors) {
                const paramList = ctor.parameters.map(p => {
                    const typeName = p.type.split('.').pop() || p.type;
                    const name = p.realName ?? p.name;
                    return `${typeName} ${name}`;
                }).join(', ');
                const className = klass.name;
                items.push({
                    label: `${className}(${paramList})`,
                    kind: CompletionItemKind.Constructor,
                    detail: `new ${className}(${paramList})`,
                    // Use a textEdit (not insertText): the cursor is between the just-typed `()`, so
                    // a no-arg constructor must insert nothing. An empty insertText is falsy and the
                    // client would fall back to the label `Type()`, nesting it as `new Type(Type())`.
                    textEdit: TextEdit.insert(params.position, ctor.parameters.map((p, i) =>
                        '${' + (i + 1) + ':' + (p.realName ?? p.name) + '}'
                    ).join(', ')),
                    insertTextFormat: 2, // SnippetString
                    tags: ctor.deprecated ? [CompletionItemTag.Deprecated] : undefined,
                });
            }
        } else if (isBbjClass(klass)) {
            // BBj class constructors are the methods named like the class
            for (const method of bbjConstructors(klass)) {
                const paramList = method.params.map(p => p.name).join(', ');
                items.push({
                    label: `${klass.name}(${paramList})`,
                    kind: CompletionItemKind.Constructor,
                    detail: `new ${klass.name}(${paramList})`,
                    // textEdit (not insertText) so a no-arg constructor inserts nothing rather than
                    // falling back to the label — see the Java-class branch above.
                    textEdit: TextEdit.insert(params.position, method.params.map((p, i) =>
                        '${' + (i + 1) + ':' + p.name + '}'
                    ).join(', ')),
                    insertTextFormat: 2,
                });
            }
        }

        if (items.length === 0) return undefined;
        return { items, isIncomplete: false };
    }

    protected collectFields(klass: BbjClass): FieldDecl[] {
        const fields: FieldDecl[] = [];
        const visited = new Set<BbjClass>();
        const maxDepth = 20;

        // Add fields from current class (all visibilities)
        fields.push(...klass.members.filter(isFieldDecl));

        // Add inherited fields (protected and public only)
        this.collectInheritedFields(klass, fields, visited, 0, maxDepth);

        return fields;
    }

    protected collectInheritedFields(
        klass: BbjClass,
        fields: FieldDecl[],
        visited: Set<BbjClass>,
        depth: number,
        maxDepth: number
    ): void {
        // Cycle protection
        if (visited.has(klass) || depth >= maxDepth) {
            return;
        }
        visited.add(klass);

        // Walk superclass chain
        for (const extendsQualifiedClass of klass.extends) {
            const superClass = getClass(extendsQualifiedClass);

            // Skip unresolved superclass references or non-BBj classes
            if (!superClass || !isBbjClass(superClass)) {
                continue;
            }

            // Collect inherited fields (protected and public only, not private)
            const inheritedFields = superClass.members
                .filter(isFieldDecl)
                .filter(f => {
                    const visibility = f.visibility?.toUpperCase() ?? 'PUBLIC';
                    return visibility === 'PUBLIC' || visibility === 'PROTECTED';
                });

            fields.push(...inheritedFields);

            // Recursively get superclass hierarchy
            this.collectInheritedFields(superClass, fields, visited, depth + 1, maxDepth);
        }
    }

    protected collectMethods(klass: BbjClass): MethodDecl[] {
        const methods: MethodDecl[] = [];
        const visited = new Set<BbjClass>();
        const maxDepth = 20;

        // Add methods from current class (all visibilities)
        methods.push(...klass.members.filter(isMethodDecl));

        // Add inherited methods (protected and public only)
        this.collectInheritedMethods(klass, methods, visited, 0, maxDepth);

        return methods;
    }

    protected collectInheritedMethods(
        klass: BbjClass,
        methods: MethodDecl[],
        visited: Set<BbjClass>,
        depth: number,
        maxDepth: number
    ): void {
        // Cycle protection
        if (visited.has(klass) || depth >= maxDepth) {
            return;
        }
        visited.add(klass);

        // Walk superclass chain
        for (const extendsQualifiedClass of klass.extends) {
            const superClass = getClass(extendsQualifiedClass);

            // Skip unresolved superclass references or non-BBj classes
            if (!superClass || !isBbjClass(superClass)) {
                continue;
            }

            // Collect inherited methods (protected and public only, not private)
            const inheritedMethods = superClass.members
                .filter(isMethodDecl)
                .filter(m => {
                    const visibility = m.visibility?.toUpperCase() ?? 'PUBLIC';
                    return visibility === 'PUBLIC' || visibility === 'PROTECTED';
                });

            methods.push(...inheritedMethods);

            // Recursively get superclass hierarchy
            this.collectInheritedMethods(superClass, methods, visited, depth + 1, maxDepth);
        }
    }

    override createReferenceCompletionItem(nodeDescription: AstNodeDescription | FunctionNodeDescription, _refInfo: ReferenceInfo, _context: CompletionContext): CompletionValueItem {
        const superImpl = super.createReferenceCompletionItem(nodeDescription, _refInfo, _context)
        superImpl.kind = this.nodeKindProvider.getCompletionItemKind(nodeDescription)
        const dropLabels = memberDropLabels.getStore();
        if (dropLabels && this.isNotAMember(nodeDescription)) {
            dropLabels.add(isFunctionNodeDescription(nodeDescription)
                ? `${nodeDescription.name}(${nodeDescription.parameters.filter(p => !p.optional).map(p => p.realName ?? p.name).join(', ')})`
                : nodeDescription.name);
        }
        superImpl.sortText = undefined
        // Apply deprecated strikethrough tag based on the resolved AST node's deprecated flag
        if (nodeDescription.node) {
            const node = nodeDescription.node;
            if ((isJavaMethod(node) && node.deprecated) ||
                (isJavaField(node) && node.deprecated) ||
                (isJavaClass(node) && node.deprecated) ||
                this.hasDeprecatedDocComment(node)) {
                superImpl.tags = [CompletionItemTag.Deprecated];
            }
        }
        if (isFunctionNodeDescription(nodeDescription)) {

            const label = (paramAdjust: ((param: string, index: number) => string) = (p) => p) =>
                `${nodeDescription.name}(${nodeDescription.parameters.filter(p => !p.optional).map((p, idx) => paramAdjust(p.realName ?? p.name, idx)).join(', ')})`

            const returnType = toSimpleName(nodeDescription.returnType)
            const isConstructor = !!nodeDescription.node && isMethodDecl(nodeDescription.node) && isBbjConstructor(nodeDescription.node)
            // A BBj `void` method has no return type in its MethodData: show `void`, not `: `.
            const retType = returnType ? ': ' + returnType : isConstructor ? '' : ': void'
            const signature = methodSignature(nodeDescription, type => toSimpleName(type))

            superImpl.label = label()
            superImpl.labelDetails = {
                detail: retType,
                description: signature
            }
            const { textDocument, offset } = _context
            const nameEnd = offset + followingSuffixLength(textDocument, offset, nodeDescription.name)
            if (textDocument.getText().charAt(nameEnd) === '(') {
                // The argument list is already there: insert the name only
                superImpl.insertText = nodeDescription.name
            } else {
                superImpl.insertTextFormat = 2 // activate snippet syntax
                superImpl.insertText = label((p, i) => "${" + (i + 1) + ":" + p + "}")  // snippet syntax: ${1:foo} ${2:bar}
            }
            superImpl.detail = signature
            if (nodeDescription.node) {
                // Build documentation from node's pre-populated docu field (set by java-interop.ts
                // during class resolution from Javadoc) or fall back to the signature header.
                const node = nodeDescription.node;
                if (isDocumented(node) && node.docu) {
                    // Render-boundary treatment (issue #524): the fenced signature is made
                    // fence-safe (no backslash-escaping inside a fence), the javadoc part
                    // keeps its one trailing BASIS documentation link clickable and is
                    // otherwise Markdown-escaped so link/image syntax renders literally.
                    const parts: string[] = [];
                    if (node.docu.signature) {
                        parts.push(`\`\`\`java\n${toFenceSafeLine(node.docu.signature)}\n\`\`\``);
                    }
                    if (node.docu.javadoc) {
                        parts.push(escapeJavadocMarkdown(node.docu.javadoc));
                    }
                    if (parts.length > 0) {
                        superImpl.documentation = { kind: 'markdown', value: parts.join('\n\n') };
                    }
                }
                if (!superImpl.documentation) {
                    const content = documentationHeader(node);
                    if (content) {
                        // A Java node's documentationHeader() is peer-supplied text; a BBj or
                        // lib node's is not (issue #524) — only the former is escaped.
                        superImpl.documentation = { kind: 'markdown', value: isDocumented(node) ? escapeMarkdown(content) : content };
                    }
                }
            }
        } else if (nodeDescription.type === LibSymbolicLabelDecl.$type) {
            superImpl.label = nodeDescription.name
            superImpl.sortText = superImpl.label.slice(1) // remove * so that symbolic labels appear in the alphabetical order
        } else if (nodeDescription.type === LibEventType.$type && 'docu' in nodeDescription && typeof nodeDescription.docu === "string") {
            superImpl.detail = nodeDescription.docu;
        }
        if (superImpl.detail === nodeDescription.type) {
            // Langium's default detail is the internal AST type name ("FieldDecl", "BbjClass").
            superImpl.detail = this.declarationDetail(nodeDescription);
        }
        return superImpl;
    }

    /**
     * Langium ends the range at the cursor. With the cursor between a name and its suffix
     * (`cus|!`) the suffix is replaced too, otherwise accepting `cust!` gives `cust!!`. Letters
     * after the cursor stay, as everywhere else in completion.
     */
    protected override buildCompletionTextEdit(context: CompletionContext, label: string, newText: string): TextEdit | undefined {
        const edit = super.buildCompletionTextEdit(context, label, newText);
        const name = label.split('(', 1)[0]; // the label of a function has its parameters
        const suffixLength = followingSuffixLength(context.textDocument, context.offset, name);
        if (edit && suffixLength > 0) {
            edit.range.end = context.textDocument.positionAt(context.offset + suffixLength);
        }
        return edit;
    }

    /**
     * The declaration as one line for a completion item's detail: `BBjNumber total`,
     * `class Calc`, `string name$`. Variables found by assignment, ENTER or READ have a
     * synthetic description without a node: it is located through its path.
     */
    protected declarationDetail(nodeDescription: AstNodeDescription): string | undefined {
        if (nodeDescription.type === LibSymbolicLabelDecl.$type) {
            return 'symbolic label';
        }
        let node: AstNode | undefined;
        try {
            node = nodeDescription.node ?? this.locateNode(nodeDescription);
            if (node) {
                const detail = documentationHeader(node) ?? variableHover(node, this.typeInferer)?.header;
                if (detail) {
                    return detail;
                }
            }
        } catch (e) {
            logger.debug(() => `Completion detail for ${nodeDescription.name} failed: ${String(e)}`);
        }
        return nodeDescription.type === FieldDecl.$type ? `${suffixType(nodeDescription.name)} ${nodeDescription.name}` : undefined;
    }

    protected locateNode(nodeDescription: AstNodeDescription): AstNode | undefined {
        const root = this.langiumDocuments.getDocument(nodeDescription.documentUri)?.parseResult?.value;
        return root ? this.astNodeLocator.getAstNode(root, nodeDescription.path) : undefined;
    }

    protected override completionForKeyword(context: CompletionContext, keyword: GrammarAST.Keyword, acceptor: CompletionAcceptor): MaybePromise<void> {
        // Filter out keywords that do not contain any word character
        if (!keyword.value.match(/[\w]/)) {
            return;
        }
        acceptor(context, {
            label: keyword.value?.toLowerCase(),
            kind: CompletionItemKind.Keyword,
            detail: 'Keyword',
            sortText: undefined
        });
    }
}


// Synthetic identifier inserted after a dangling `#` so the class survives reparse
// during field-completion recovery (see recoverCollapsedClassMethod). Its value is
// irrelevant — it is only used to keep the parser from unwinding the class.
const FIELD_COMPLETION_PROBE_ID = 'a';

/**
 * 1 when the character at `offset` is the suffix (`!`, `$` or `%`) that `name` ends with, else 0.
 * Only right after a part of a name, `.` or `#`: in `print |$41$` the `$` starts a hex string.
 */
function followingSuffixLength(textDocument: LangiumDocument['textDocument'], offset: number, name: string): number {
    const text = textDocument.getText();
    const next = text.charAt(offset);
    return /[!$%]/.test(next) && name.endsWith(next) && /[\w.#]/.test(text.charAt(offset - 1)) ? 1 : 0;
}

function toSimpleName(type: string): string {
    return type.split('.').pop() || type
}

/** Result of detecting the file-path completion position inside a `::...::` segment. */
export interface FilePathCompletionContext {
    /** Full partial path typed between the opening `::` and the cursor (e.g. `util/foo`). */
    typed: string;
    /** The already-typed directory portion, with trailing slash, or '' when none (e.g. `util/`). */
    dir: string;
    /** The leaf prefix to filter directory entries by, or '' (e.g. `foo`). */
    prefix: string;
}

/**
 * Detects whether the cursor sits inside an unclosed `::...::` file-path segment of a `use` or
 * `declare` statement, and if so splits the partial path already typed into a directory portion
 * plus a leaf prefix. Returns undefined otherwise: not a use/declare line, no opening `::` before
 * the cursor, or the segment is already closed by a second `::` (the class-name portion, which the
 * scope provider completes on its own).
 *
 * Pure string logic (unit-tested directly). BBj is case-insensitive.
 *
 * @param lineText     full text of the current line
 * @param cursorColumn 0-based column of the cursor within the line
 */
export function parseFilePathCompletionContext(lineText: string, cursorColumn: number): FilePathCompletionContext | undefined {
    const beforeCursor = lineText.substring(0, cursorColumn);
    // Only inside a `use`/`declare` statement (leading whitespace allowed). BBj is case-insensitive.
    if (!/^\s*(use|declare)\b/i.test(beforeCursor)) {
        return undefined;
    }
    const openIdx = beforeCursor.indexOf('::');
    if (openIdx === -1) {
        return undefined;
    }
    const afterOpen = beforeCursor.substring(openIdx + 2);
    // A second `::` before the cursor closes the path segment — the cursor is in the class-name
    // portion (`::path::Class`), handled by the default class completion, not here.
    if (afterOpen.includes('::')) {
        return undefined;
    }
    return splitTypedPath(afterOpen);
}

/**
 * Splits a partial path into the already-typed directory portion (with trailing slash) and the leaf
 * prefix to filter directory entries by. Shared by the USE/DECLARE `::...::` and RUN/CALL `"..."`
 * detectors so both produce the same {@link FilePathCompletionContext}.
 */
function splitTypedPath(typed: string): FilePathCompletionContext {
    const slashIdx = Math.max(typed.lastIndexOf('/'), typed.lastIndexOf('\\'));
    const dir = slashIdx === -1 ? '' : typed.substring(0, slashIdx + 1);
    const prefix = slashIdx === -1 ? typed : typed.substring(slashIdx + 1);
    return { typed, dir, prefix };
}

/**
 * Detects whether the cursor sits inside the file-name string literal of a `RUN` or `CALL` statement
 * (`RUN "prog"`, `CALL "prog"`) and, if so, splits the partial path already typed into a directory
 * portion plus a leaf prefix — the same shape used for the `::...::` path of USE/DECLARE (issue #456,
 * extended per the issue comment: RUN/CALL also accept a string-literal file name).
 *
 * Returns undefined when: the line is not a RUN/CALL statement, the cursor is not inside a string
 * literal, the string is a later `CALL` argument (a comma precedes its opening quote — only the first
 * operand is the file id), or the cursor is past a `program::label` separator (only the program part
 * is a path). Pure string logic (unit-tested directly). BBj is case-insensitive.
 *
 * @param lineText     full text of the current line
 * @param cursorColumn 0-based column of the cursor within the line
 */
export function parseRunCallFilePathContext(lineText: string, cursorColumn: number): FilePathCompletionContext | undefined {
    const beforeCursor = lineText.substring(0, cursorColumn);
    // Anchor the RUN/CALL verb at statement start (leading whitespace allowed) and require a space or
    // quote after it, so an assignment to a `run$`/`call$` variable is not mistaken for the verb.
    const kwMatch = /^\s*(run|call)(?=\s|")/i.exec(beforeCursor);
    if (!kwMatch) {
        return undefined;
    }
    const afterKw = beforeCursor.substring(kwMatch.index + kwMatch[0].length);
    // Inside a string literal iff an odd number of quotes precede the cursor.
    if (((afterKw.match(/"/g) ?? []).length) % 2 === 0) {
        return undefined;
    }
    const openQuoteIdx = afterKw.lastIndexOf('"');
    // A comma before the opening quote means this string is a later CALL argument, not the file id.
    if (afterKw.substring(0, openQuoteIdx).includes(',')) {
        return undefined;
    }
    const typed = afterKw.substring(openQuoteIdx + 1);
    // `CALL "program::label"` — only the part before `::` is a file path; once the cursor is past the
    // separator it is in the label, not the file name.
    if (typed.includes('::')) {
        return undefined;
    }
    return splitTypedPath(typed);
}

/** The current line up to the cursor, with the lines it continues (a `:` in column 0) joined on. */
function textBeforeCursor(document: LangiumDocument, position: { line: number, character: number }): string {
    let line = position.line;
    let text = document.textDocument.getText({ start: { line, character: 0 }, end: position });
    while (line > 0 && text.startsWith(':')) {
        line--;
        const previous = document.textDocument.getText({ start: { line, character: 0 }, end: { line: line + 1, character: 0 } });
        text = previous.replace(/\r?\n$/, '') + text.substring(1);
    }
    return text;
}

/** True when `text`, a line up to the cursor, ends inside a string literal or a REM comment. */
function isInsideStringOrRem(text: string): boolean {
    const code = text.replace(/"[^"]*"/g, ' ');
    return code.includes('"') || /\brem[ \t]/i.test(code);
}

/**
 * True when the cursor follows `receiver.` with at most a partly typed member name: an
 * identifier (with an optional `!`, `$` or `%` suffix) or a closing `)`/`]` right before the
 * dot. A number such as `1.` does not count: its dot starts no member. Nor does text inside a
 * string literal or a REM comment.
 */
export function isMemberAccessPosition(document: LangiumDocument, position: { line: number, character: number }): boolean {
    const text = textBeforeCursor(document, position);
    return !isInsideStringOrRem(text) && /(?:[A-Za-z_][A-Za-z0-9_]*[!$%]?|[)\]])\.[A-Za-z0-9_]*$/.test(text);
}
