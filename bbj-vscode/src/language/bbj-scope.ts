/******************************************************************************
 * Copyright 2023 TypeFox GmbH
 * This program and the accompanying materials are made available under the
 * terms of the MIT License, which is available in the project root.
 ******************************************************************************/

import {
    AstNode, AstNodeDescription, AstNodeLocator,
    AstNodeTypesWithCrossReferences,
    AstReflection,
    AstUtils,
    CrossReferencesOfAstNodeType,
    CstNode, DefaultNameProvider,
    DefaultScopeProvider,
    EMPTY_SCOPE, EMPTY_STREAM,
    GrammarUtils,
    IndexManager, isAstNode,
    ReferenceInfo, Scope, Stream, stream,
    StreamScope
} from 'langium';
import { BBjServices } from './bbj-module.js';
import { isBbjDocument, isJavaDocument } from './bbj-scope-local.js';
import { TypeInferer } from './bbj-type-inferer.js';
import { logger } from './logger.js';
import {
    BBjAstType,
    BbjClass, BBjTypeRef, Class,
    isAssignment,
    isBbjClass,
    isBinaryExpression,
    isCallbackStatement,
    isClasspath, isCompoundStatement,
    isJavaClass, isJavaField, isJavaMethod, isJavaMethodParameter,
    isJavaPackage,
    isJavaSymbol,
    isJavaTypeRef,
    JavaTypeRef,
    isLibFunction,
    isMemberCall,
    isMethodCall,
    isMethodDecl,
    isParameterCall,
    isProgram,
    isRemoveCallbackStatement,
    isStatement, isSymbolRef, isUse, JavaClass, JavaField, JavaMethod,
    JavaSymbol,
    LibEventType,
    LibMember, MethodDecl, NamedElement, Program,
    Statement, Use, VariableDecl
} from './generated/ast.js';
import { JavaInteropService, JAVA_PRIMITIVE_TYPE_NAMES } from './java-interop.js';
import { BBjWorkspaceManager } from './bbj-ws-manager.js';
import type { BBjIndexManager } from './bbj-index-manager.js';
import { programPathCandidates } from './program-path-resolution.js';
import { assertType } from './utils.js';
import { getClass } from './bbj-nodedescription-provider.js';
import { canUseProtectedMembers, javaSuperclassOf } from './java-protected-access.js';

export const BBjClassNamePattern = /^::(.*)::([_a-zA-Z][\w_]*@?)$/;
export const BBjPathPattern = /^::(.*)::$/;
const MAX_INHERITANCE_DEPTH = 20;

export class BbjScopeProvider extends DefaultScopeProvider {

    protected readonly javaInterop: JavaInteropService;
    protected readonly astNodeLocator: AstNodeLocator;
    protected readonly typeInferer: TypeInferer;
    protected readonly workspaceManager: BBjWorkspaceManager;
    protected readonly astReflection: AstReflection;

    constructor(services: BBjServices) {
        super(services);
        this.astReflection = services.shared.AstReflection;
        this.javaInterop = services.java.JavaInteropService;
        this.astNodeLocator = services.workspace.AstNodeLocator;
        this.typeInferer = services.types.Inferer;
        this.workspaceManager = services.shared.workspace.WorkspaceManager as BBjWorkspaceManager;
    }

    override getScope(context: ReferenceInfo): Scope {
        if (!this.isReferenceProperty(context)) {
            // Completion (e.g. after typing `x.`) can request a scope for a property that is not
            // a cross-reference on the container's type — Langium reuses the parsed receiver node
            // (a SymbolRef, MethodCall, ...) as the container while completing the MemberCall
            // `member` feature. There is no scope to resolve for such a mismatch, and letting it
            // fall through would either throw or yield spurious suggestions (e.g. imported class
            // names). The real member scope is contributed by the MemberCall-container candidate.
            return EMPTY_SCOPE;
        }
        const container = context.container as AstNodeTypesWithCrossReferences<BBjAstType>;
        switch (container.$type) {
            case 'SimpleTypeRef': {
                const property = context.property as CrossReferencesOfAstNodeType<typeof container>;
                if (property === 'simpleClass') {
                    // Read the reference text from context.reference, not from the container:
                    // during completion Langium passes a synthetic container whose cross-ref
                    // property is undefined, so container.simpleClass.$refText would throw.
                    return this.resolveClassScopeByName(context, context.reference.$refText);
                }
                return EMPTY_SCOPE;
            }
            case 'BBjTypeRef': {
                assertType<BBjTypeRef>(container);
                const property = context.property as CrossReferencesOfAstNodeType<typeof container>;
                if (property === 'klass') {
                    return this.resolveClassScopeByName(context, context.reference.$refText);
                }
                return EMPTY_SCOPE;
            }
            case 'JavaSymbol': {
                assertType<JavaSymbol>(container);
                const property = context.property as CrossReferencesOfAstNodeType<typeof container>;
                if (property === 'symbol') {
                    // Resolve which JavaTypeRef path we are in and the index of the segment being
                    // completed, across the three shapes the scope is queried with (issue #453):
                    //  1. linking / a real parsed part:  container.$container is the JavaTypeRef and
                    //     container.$containerIndex is the part's position;
                    //  2. completion right after a '.':  Langium synthesizes a new JavaSymbol whose
                    //     $container is the JavaTypeRef and whose $containerIndex is undefined — a new
                    //     part appended after the last parsed one (`use java.|`);
                    //  3. completion on a partially-typed part (`use java.ut|`): the synthetic
                    //     JavaSymbol's $container is the EXISTING part node, so the JavaTypeRef is one
                    //     level up and the completed part's index is that existing node's index.
                    // Typed as AstNode: the generated AST fixes JavaSymbol.$container to JavaTypeRef,
                    // but Langium's synthetic completion node (case 3) makes it a JavaSymbol at runtime.
                    const parent = container.$container as AstNode | undefined;
                    let typeRef: JavaTypeRef | undefined = undefined;
                    let completingIndex = -1;
                    if (isJavaTypeRef(parent)) {
                        typeRef = parent;
                        completingIndex = container.$containerIndex ?? typeRef.pathParts.length;
                    } else if (isJavaSymbol(parent) && isJavaTypeRef(parent.$container)) {
                        typeRef = parent.$container;
                        completingIndex = parent.$containerIndex ?? typeRef.pathParts.length;
                    }
                    if (typeRef) {
                        const pathParts = typeRef.pathParts;
                        const previousIndex = completingIndex - 1;
                        if (previousIndex < 0) {
                            return this.createScopeForNodes(this.javaInterop.getChildrenOf());
                        } else {
                            const previousPart = pathParts[previousIndex]?.symbol.ref;
                            if (previousPart) {
                                let outerScope: Scope | undefined = undefined;
                                if (isJavaClass(previousPart)) {
                                    // nested class
                                    const pack = AstUtils.getContainerOfType(previousPart, isJavaPackage)
                                    if (pack) {
                                        const nestedClasses = this.javaInterop.getChildrenOf(pack).filter(it => isJavaClass(it) && it.name.startsWith(previousPart.name + '.'))
                                        outerScope = new StreamScope(stream(nestedClasses).map((it) => {
                                            const simpleName = it.name.split('.').pop()
                                            if (simpleName) {
                                                return this.descriptions.createDescription(it, simpleName);
                                            }
                                            return undefined;
                                        }).nonNullable());
                                    }
                                }
                                return this.createScopeForNodes(this.javaInterop.getChildrenOf(previousPart), outerScope);
                            }
                        }
                    }
                }
                return EMPTY_SCOPE;
            }
        }
        if (
            (context.property === 'resolvedType' && (isJavaField(context.container) || isJavaMethodParameter(context.container)))
            || (context.property === 'resolvedReturnType' && isJavaMethod(context.container))
        ) {
            // Scope for JavaClass only
            const doc = AstUtils.getDocument(context.container)
            const precomputed = doc.localSymbols
            if (precomputed) {
                if (isJavaDocument(doc)) {
                    if (doc.classesMapScope) {
                        // return cached JavaClass MapScope
                        return doc.classesMapScope
                    }
                    logger.warn('JavaDocument without classesMapScope.')
                }
                logger.warn('Resolving JavaMember from outside of JavaDocument.')
                const classPath = AstUtils.getContainerOfType(context.container, isClasspath);
                if (classPath) {
                    const allDescriptions = precomputed.getStream(classPath).toArray();
                    return new StreamScope(stream(allDescriptions)) // don't filter as we only have classes as children
                }
            }
            console.error(`Can not retrieve scope for JavaClass type.`)
            return EMPTY_SCOPE;
        }
        if (context.property === 'member' && isMemberCall(context.container)) {
            const receiver = context.container.receiver
            const receiverType = this.typeInferer.getType(receiver);
            if (!receiverType) {
                return EMPTY_SCOPE;
            }
            // Detect class-reference access: receiver is a SymbolRef directly referencing a JavaClass
            // (e.g., `String.` after `USE java.lang.String`), or a fully-qualified MemberCall whose
            // last segment names the class itself (e.g., `java.lang.String.`, no USE) — either way,
            // show only static members.
            //
            // The member text alone cannot tell the `class` pseudo-member (`String.class`,
            // `java.lang.String.class`) apart from a fully-qualified reference to a class literally
            // named `Class` (`java.lang.Class.`): BBj is case-insensitive, and the pseudo-member's
            // own linked reference is the very same java.lang.Class node. So the segment before it
            // decides instead: after a Java package, `class` names a class in that package and is a
            // class reference (static members only); after a class or a value, it is the pseudo-
            // member, an instance of java.lang.Class (all instance members, per issue #577).
            let isClassRef = false;
            if (isSymbolRef(receiver)) {
                try {
                    const ref = receiver.symbol.ref;
                    isClassRef = isJavaClass(ref);
                } catch {
                    // cyclic reference, ignore
                }
            } else if (isMemberCall(receiver) && receiver.member) {
                const isPseudoClassMember = receiver.member.$refText.toLowerCase() === 'class'
                    && !isJavaPackage(this.typeInferer.getType(receiver.receiver));
                if (!isPseudoClassMember) {
                    try {
                        isClassRef = isJavaClass(receiver.member.ref);
                    } catch {
                        // cyclic reference, ignore
                    }
                }
            }
            if (isJavaClass(receiverType)) {
                const javaLangClass = this.javaInterop.getResolvedClass('java.lang.Class');
                const classDesc = javaLangClass
                    ? this.descriptions.createDescription(javaLangClass, 'class')
                    : undefined;
                if (isClassRef) {
                    // Class reference access — static members only. Static fields cover the BBj
                    // event constants (e.g. `BBjHtmlView.ON_HTMLVIEW_DOWNLOAD`, #440), which
                    // java-interop exposes as inherited `public static final int` fields, matching
                    // Java semantics for `ClassName.STATIC_FIELD`.
                    // Protected members only inside a BBj class that extends the class (bug 35686).
                    const protectedOk = canUseProtectedMembers(context.container, receiverType,
                        this.javaInterop.getResolvedClass('java.lang.Object'));
                    const staticMethods = receiverType.methods.filter(m => m.isStatic && (protectedOk || !m.isProtected));
                    const staticFields = receiverType.fields.filter(f => f.isStatic && (protectedOk || !f.isProtected));
                    const scope = this.createScopeForNodes(stream(staticFields).concat(staticMethods));
                    if (classDesc) {
                        return new StreamScopeWithPredicate(stream([classDesc]), scope);
                    }
                    return scope;
                }
                // Instance access — all methods and fields plus .class; protected ones only inside a
                // BBj class that extends the receiver's class (bug 35686).
                const protectedOk = canUseProtectedMembers(context.container, receiverType,
                    this.javaInterop.getResolvedClass('java.lang.Object'));
                const members = stream<JavaField | JavaMethod>(receiverType.fields).concat(receiverType.methods)
                    .filter(m => protectedOk || !m.isProtected);
                const membersScope = this.createScopeForNodes(members);
                if (classDesc) {
                    return new StreamScopeWithPredicate(stream([classDesc]), membersScope);
                }
                return membersScope;
            } else if (isBbjClass(receiverType)) {
                const javaLangClass = this.javaInterop.getResolvedClass('java.lang.Class');
                const classDesc = javaLangClass
                    ? this.descriptions.createDescription(javaLangClass, 'class')
                    : undefined;
                // A BBj receiver reaches the protected members of the Java class it extends only
                // from inside a BBj class that extends that Java class too (bug 35686).
                const javaObject = this.javaInterop.getResolvedClass('java.lang.Object');
                const receiverJavaSuper = javaSuperclassOf(receiverType, javaObject);
                const protectedOk = receiverJavaSuper !== undefined
                    && canUseProtectedMembers(context.container, receiverJavaSuper, javaObject);
                const bbjScope = this.createBBjClassMemberScope(receiverType, false, new Set(), 0, protectedOk);
                const bbjMemberScope = new StreamScopeWithPredicate(bbjScope.getAllElements());
                if (classDesc) {
                    return new StreamScopeWithPredicate(stream([classDesc]), bbjMemberScope);
                }
                return bbjMemberScope;
            } else if (isJavaPackage(receiverType)) {
                return this.createScopeForNodes(this.javaInterop.getChildrenOf(receiverType));
            }
        } else if (isUse(context.container)) {
            const match = context.container.bbjFilePath?.match(BBjPathPattern);
            if (match) {
                return this.getBBjClassesFromFile(context.container, match[1], true);
            }
            return EMPTY_SCOPE;
        } else if (isSymbolRef(context.container)) {
            const bbjType = AstUtils.getContainerOfType(context.container, isBbjClass)
            // Instance access is either flagged on the SymbolRef itself (e.g. `#field!`
            // in expression position) or, on an assignment LHS like `#field! = value`,
            // consumed by the enclosing Assignment's `instanceAccess` (the grammar binds
            // the `#` to the Assignment rule, not the inner SymbolRef).
            if (bbjType && (context.container.instanceAccess || isInstanceAccessAssignment(context.container))) {
                // `#name` explicitly addresses an instance member of the enclosing BBj class
                // (fields, methods, this!/super! and inherited members — all provided by
                // createBBjClassMemberScope). It must NOT fall back to the lexical scope,
                // otherwise a same-named method parameter or local variable would satisfy a
                // reference to an undefined field, hiding the error (#80).
                // Inside the class itself: protected members of its Java superclass are usable.
                return this.createBBjClassMemberScope(bbjType, false, new Set(), 0, true)
            }
            const program = AstUtils.getContainerOfType(context.container, isProgram);
            const memberAndImports = new StreamScopeWithPredicate(
                stream(this.importedBBjClasses(program)),
                this.lexicalScope(context)
            );

            if (context.container.$containerProperty === 'left' // left side of an assignment
                && isBinaryExpression(context.container.$container)
                && context.container.$container.$containerProperty === 'expression' // parameter call args
                && isParameterCall(context.container.$container.$container)
                && context.container.$container.$container.$containerProperty === 'args'  // method call args
                && isMethodCall(context.container.$container.$container.$container)
            ) {
                // named parameter scope
                const method = context.container.$container.$container.$container.method;
                if (isSymbolRef(method)) {
                    const symbol = method.symbol.ref;
                    if (isLibFunction(symbol)) {
                        const namedParams = stream(symbol.parameters)
                            .filter(param => param.refByName === true)
                            .map(param => this.descriptions.createDescription(param, param.name));
                        return this.createScope(namedParams, memberAndImports)
                    }
                }
            }
            return memberAndImports
        }
        if (!context.container.$container && context.container.$cstNode?.astNode.$container) {
            // Langium AST lifecycle: nodes may lose their $container chain during
            // re-parsing, but $cstNode.astNode retains a valid container reference.
            // Fall back to the CST-based container to maintain scope resolution.
            return this.superGetScope({ ...context, container: context.container.$cstNode?.astNode });
        }
        if (isCallbackStatement(context.container) || isRemoveCallbackStatement(context.container)) {
            if (context.property === 'eventType') {
                return this.getGlobalScope(LibEventType.$type, context);
            }
        }
        return this.superGetScope(context);
    }

    private getBBjClassesFromFile(container: AstNode, bbjFilePath: string, simpleName: boolean) {
        const currentDocUri = AstUtils.getDocument(container).uri;
        // Working directory first, then PREFIX (#378, #526); see program-path-resolution.ts.
        const adjustedFileUris = programPathCandidates(
            bbjFilePath,
            currentDocUri,
            this.workspaceManager.getWorkspaceFolderUris(),
            this.workspaceManager.getSettings()?.prefixes ?? []
        );
        let bbjClasses = stream((this.indexManager as BBjIndexManager).getBBjClassesForFiles(adjustedFileUris));
        if (!simpleName) {
            bbjClasses = bbjClasses.map(d => {
                if (d.node) {
                    return this.descriptions.createDescription(d.node, `::${bbjFilePath}::${d.name}`);
                }
                // Fallback for synthetic index entries (e.g. regex-extracted classes
                // from files with parser errors) that have no AST node.
                return { ...d, name: `::${bbjFilePath}::${d.name}` };
            });
        }
        return new StreamScopeWithPredicate(bbjClasses);
    }

    private resolveClassScopeByName(context: ReferenceInfo, qualifiedClassName: string): Scope {
        // `qualifiedClassName` is empty during completion (Ctrl+Space): Langium asks for the scope
        // with an empty `$refText` and then fuzzy-filters the candidates by the typed prefix itself.
        // So an empty name must still yield the full class scope (local BBj classes, imports and the
        // global Java index) — returning EMPTY_SCOPE here left extends/implements/declare completion
        // with no candidates (#454). Only the `::file::Class` form needs the name up front.
        const match = qualifiedClassName ? qualifiedClassName.match(BBjClassNamePattern) : null;
        if (match) {
            const relativeFilePath = match[1];
            return this.getBBjClassesFromFile(context.container, relativeFilePath, false);
        } else {
            const program = AstUtils.getContainerOfType(context.container, isProgram)!;
            const document = AstUtils.getDocument(program);
            const locals = document.localSymbols?.getStream(program).toArray()
                ?.filter((descr: AstNodeDescription) => this.astReflection.isSubtype(descr.type, Class.$type)) ?? EMPTY_STREAM;
            const imports = this.importedBBjClasses(program);
            let globals = this.getGlobalScope(Class.$type, context);
            // #660: a Java primitive (byte, int, boolean, ...) resolves locally through
            // JavaInteropService's own no-network path, but that resolved class lives inside the
            // java.lang package, never as a direct classpath child — so it is never exported to
            // the IndexManager global scope the getGlobalScope() call above reads from. Offer the
            // already-resolved primitive class ahead of that global scope so a SimpleTypeRef/
            // BBjTypeRef naming a primitive links, exactly like the qualified-JavaTypeRef branch
            // in bbj-scope-local.ts's processNode resolves it beforehand. Every other name
            // (including a capitalized class like Byte) is unaffected.
            if (JAVA_PRIMITIVE_TYPE_NAMES.has(qualifiedClassName)) {
                const primitiveClass = this.javaInterop.getResolvedClass(qualifiedClassName);
                if (primitiveClass) {
                    globals = this.createScope(stream([this.descriptions.createDescription(primitiveClass, qualifiedClassName)]), globals);
                }
            }
            return this.createScope(stream(imports).concat(locals), globals);
        }
    }

    /**
     * A class METHOD body is its own BBj variable scope
     * (https://documentation.basis.cloud/BASISHelp/WebHelp/commands/method_verb.htm): "The only
     * variables that are visible within that scope are the parameters specified in the method
     * parameter list and the fields defined in the class." Program-level variables — implicit
     * assignments, READ/DREAD/ENTER targets, FOR loop variables, DIM arrays and program-level
     * DECLAREs — are therefore not visible from inside a method. Class-keyed entries (fields,
     * methods, this!/super!, accessors), class names, USE'd Java classes and program-level DEF FN
     * functions stay visible: only Program-level variable descriptions are excluded, and only
     * when the reference sits inside a MethodDecl. Program variables are collected on the
     * Program node on purpose (see the local-symbol collection), so the boundary belongs here,
     * in resolution, not in collection.
     *
     * Mirrors Langium's DefaultScopeProvider.getScope ancestor walk exactly, except for that one
     * exclusion, so every reference outside a method keeps today's exact path unchanged.
     */
    private lexicalScope(context: ReferenceInfo): Scope {
        if (!AstUtils.getContainerOfType(context.container, isMethodDecl)) {
            return this.superGetScope(context);
        }
        const scopes: Stream<AstNodeDescription>[] = [];
        const referenceType = this.astReflection.getReferenceType(context);
        const localSymbols = AstUtils.getDocument(context.container).localSymbols;
        if (localSymbols) {
            let currentNode: AstNode | undefined = context.container;
            do {
                if (localSymbols.has(currentNode)) {
                    const dropProgramVariables = isProgram(currentNode);
                    scopes.push(localSymbols.getStream(currentNode).filter(desc =>
                        this.astReflection.isSubtype(desc.type, referenceType)
                        && !(dropProgramVariables && this.astReflection.isSubtype(desc.type, VariableDecl.$type))));
                }
                currentNode = currentNode.$container;
            } while (currentNode);
        }
        let result = this.getGlobalScope(referenceType, context);
        for (let i = scopes.length - 1; i >= 0; i--) {
            result = this.createScope(scopes[i], result);
        }
        return result;
    }

    private superGetScope(context: ReferenceInfo) {
        // Extracted one point access to super impl for performance and debugging purposes
        if (!this.isReferenceProperty(context)) {
            // During completion Langium builds a synthetic ReferenceInfo whose container is the
            // parsed receiver node (e.g. a SymbolRef or MethodCall from `x.` / `x.foo().`) while
            // the feature being completed is `member` from the MemberCall rule. That property is
            // not a cross-reference on the receiver's type, so super.getScope would throw
            // "Property member of type <T> is not a reference." The real member scope is
            // contributed by the MemberCall-container completion candidate; return EMPTY_SCOPE.
            return EMPTY_SCOPE;
        }
        return super.getScope(context)
    }

    /** True if `context.property` is an actual cross-reference on `context.container`'s type. */
    private isReferenceProperty(context: ReferenceInfo): boolean {
        return this.astReflection.getTypeMetaData(context.container.$type)
            .properties[context.property]?.referenceType !== undefined;
    }

    protected override createScope(elements: Stream<AstNodeDescription>, outerScope: Scope): Scope {
        // By default scope is case insensitive
        return new StreamScopeWithPredicate(elements, outerScope, { caseInsensitive: true });
    }

    protected override getGlobalScope(referenceType: string, _context: ReferenceInfo): Scope {

        function libraryIndex(indexManager: IndexManager): Stream<AstNodeDescription> {
            return indexManager.allElements(LibMember.$type);
        }
        // Add java root packages to be linked in expressions like: java.util.List
        const javaRoots = this.javaInterop.getChildrenOf().filter(it => isJavaPackage(it));
        let javaPackageScope: Scope = EMPTY_SCOPE;
        if (javaRoots.length > 0) {
            javaPackageScope = this.createCaseSensitiveScope(javaRoots);
        }

        switch (referenceType) {
            case Class.$type: {
                const program = AstUtils.getContainerOfType(_context.container, isProgram)
                // when looking for classes return only JavaClasses. References are case sensitive
                // Temporally add imported BBjClasses
                return new StreamScopeWithPredicate(stream(this.importedBBjClasses(program)), new StreamScopeWithPredicate(this.indexManager.allElements(JavaClass.$type)));
            }
            case LibEventType.$type: {
                return new StreamScopeWithPredicate(this.indexManager.allElements(LibEventType.$type), undefined, { caseInsensitive: true });
            }
            case NamedElement.$type: {
                if (isSymbolRef(_context.container) && _context.property === 'symbol') {
                    // when looking for NamedElement Symbols consider:
                    // - LibMembers (case insensitive)
                    // - JavaClasses (case sensitive)
                    // - JavaPackageRoots (case sensitive)
                    return new StreamScopeWithPredicate(libraryIndex(this.indexManager),
                        new StreamScopeWithPredicate(this.indexManager.allElements(JavaClass.$type), javaPackageScope),
                        { caseInsensitive: true }
                    );
                }
            }
            default:
                return new StreamScopeWithPredicate(libraryIndex(this.indexManager), javaPackageScope, { caseInsensitive: true });
        }


    }

    importedBBjClasses(root: Program | undefined): AstNodeDescription[] {
        if (root) {
            const useStatements = collectAllUseStatements(root);
            return useStatements.filter(it => it.bbjClass?.ref)
                .map(it => it.bbjClass!.$nodeDescription!);
        }
        return []
    }

    importedClasses(root: Program | undefined): AstNodeDescription[] {
        if (root) {
            const useStatements = collectAllUseStatements(root);
            return useStatements.map(use => {
                if (use.bbjClass && use.bbjClass.ref) {
                    return this.descriptions.createDescription(use.bbjClass.ref, use.bbjClass.ref.name);
                } else if (use.javaClass) {
                    const lastPart = use.javaClass.pathParts[use.javaClass.pathParts.length - 1];
                    const klass = lastPart.symbol.ref;
                    if (klass) {
                        return this.descriptions.createDescription(klass, klass.name);
                    }
                }
                return undefined;
            }).filter(a => a) as AstNodeDescription[];
        }
        return []
    }

    /**
     * The members of a BBj class, its BBj superclasses and the Java class it finally extends.
     * `includeProtected`: also the protected members of that Java class (bug 35686); only when
     * the reference is written inside a BBj class that extends it (see java-protected-access.ts).
     */
    createBBjClassMemberScope(bbjType: BbjClass, methodsOnly: boolean = false, visited: Set<BbjClass> = new Set(), depth: number = 0, includeProtected: boolean = false): StreamScope {
        // Cycle protection: stop if we've already visited this class or depth exceeded
        if (visited.has(bbjType) || depth >= MAX_INHERITANCE_DEPTH) {
            return this.createCaseSensitiveScope([]);
        }
        visited.add(bbjType);

        const document = AstUtils.getDocument(bbjType)
        const typeScope = document?.localSymbols?.getStream(bbjType).toArray()
        const descriptions: AstNodeDescription[] = []
        if (typeScope) {
            descriptions.push(...typeScope.filter((member: AstNodeDescription) => !methodsOnly || member.type === MethodDecl.$type))
        }
        if (bbjType.extends.length == 1) {
            const superType = getClass(bbjType.extends[0]);
            if (isBbjClass(superType)) {
                return this.createCaseSensitiveScope(descriptions, this.createBBjClassMemberScope(superType, methodsOnly, visited, depth + 1, includeProtected))
            } else if (isJavaClass(superType)) {
                // Recursively traverse Java class inheritance chain
                return this.createCaseSensitiveScope(descriptions, this.createJavaClassMemberScope(superType, includeProtected))
            } else if (bbjType.extends[0]) {
                // Super class is unresolvable - fall through to Object fallback
                // (Warning diagnostic will be added in validator)
            }
        }
        // handle implicit extends java.lang.Object (or unresolvable extends)
        const javaObject = this.javaInterop.getResolvedClass('java.lang.Object');
        if (javaObject) {
            return this.createCaseSensitiveScope(descriptions, this.createJavaClassMemberScope(javaObject, includeProtected))
        }
        return this.createCaseSensitiveScope(descriptions)
    }

    createJavaClassMemberScope(javaClass: JavaClass, includeProtected: boolean = false): Scope {
        // Members of the Java class (java-interop lists inherited ones too); protected ones only
        // when the caller allows them (bug 35686).
        const members = stream<JavaField | JavaMethod>(javaClass.fields).concat(javaClass.methods)
            .filter(m => includeProtected || !m.isProtected);

        // Note: JavaClass does not include superclass information from java-interop
        // Superclass traversal is not currently supported for Java classes
        return this.createScopeForNodes(members);
    }

    createCaseSensitiveScope(elements: (AstNode | AstNodeDescription)[], outerScope?: Scope): StreamScope {
        const s = stream(elements).map(e => {
            if (isAstNode(e)) {
                const name = this.nameProvider.getName(e);
                if (name) {
                    return this.descriptions.createDescription(e, name);
                }
                return undefined;
            }
            return e
        }).nonNullable();
        return new StreamScopeWithPredicate(s, outerScope);
    }
}

export class StreamScopeWithPredicate extends StreamScope {

    override getElement(name: string, predicate: (descr: AstNodeDescription) => boolean = () => true): AstNodeDescription | undefined {
        const nameToLower = name.toLowerCase()
        const local = this.caseInsensitive
            ? this.elements.find(e => e.name.toLowerCase() === nameToLower && predicate(e))
            : this.elements.find(e => e.name === name && predicate(e));
        if (local) {
            return local;
        }
        if (this.outerScope) {
            if (this.outerScope instanceof StreamScopeWithPredicate) {
                return this.outerScope.getElement(name, predicate);
            } else {
                return this.outerScope.getElement(name);
            }
        }
        return undefined;
    }
}

export class BbjNameProvider extends DefaultNameProvider {

    static called = new Map<string | undefined, number>

    override getNameNode(node: AstNode): CstNode | undefined {
        if (!AstUtils.getDocument(node)) {
            // synthetic nodes
            return undefined
        }
        return GrammarUtils.findNodeForProperty(node.$cstNode, 'name');
    }
}


/**
 * Detects whether `node` is the head symbol of an assignment LHS that carries
 * instance access, i.e. `#field! = value` or `#field!.member = value`. In the
 * grammar the leading `#` is consumed by the `Assignment.instanceAccess` slot
 * rather than the inner `SymbolRef`, so the SymbolRef's own `instanceAccess`
 * flag is false and must be recovered from the enclosing Assignment.
 */
export function isInstanceAccessAssignment(node: AstNode): boolean {
    // Walk up any `receiver` chain (e.g. `#a!.b! = v` links from the `a!` receiver).
    let current: AstNode = node;
    while (isMemberCall(current.$container) && current.$containerProperty === 'receiver') {
        current = current.$container;
    }
    return isAssignment(current.$container)
        && current.$containerProperty === 'variable'
        && current.$container.instanceAccess === true;
}

export function collectAllUseStatements(program: Program): Use[] {
    // Check if USE statements are already cached in the document
    const document = AstUtils.getDocument(program);
    if (isBbjDocument(document) && document.cachedUseStatements) {
        return document.cachedUseStatements;
    }
    return collectUseStatements(program.statements.filter(isStatement))
}

function collectUseStatements(statements: Statement[]): Use[] {
    const uses: Use[] = []
    for (const statement of statements) {
        if (isUse(statement)) {
            uses.push(statement)
        } else if (isCompoundStatement(statement)) {
            uses.push(...collectUseStatements(statement.statements))
        }
        // TODO inspect `use` inside classes? 
    }
    return uses
}