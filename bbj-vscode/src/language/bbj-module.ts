/******************************************************************************
 * Copyright 2023 TypeFox GmbH
 * This program and the accompanying materials are made available under the
 * terms of the MIT License, which is available in the project root.
 ******************************************************************************/

import {
    DeepPartial,
    LangiumCompletionParser,
    LangiumParser,
    Module,
    createParser,
    inject,
    prepareLangiumParser,
    type CstNodeBuilder
} from 'langium';
import { LangiumSharedServices, LangiumServices, PartialLangiumServices, createDefaultSharedModule, createDefaultModule, DefaultSharedModuleContext, NormalizedTextDocuments } from 'langium/lsp';
import { BBjCodeActionProvider } from './bbj-code-action-provider.js';
import { BBjCommentProvider } from './bbj-comment-provider.js';
import { BBjDocumentationProvider } from './bbj-doc-comment.js';
import { BBjServiceRegistry } from './bbj-service-registry.js';
import { BBjCompletionParser } from './bbj-completion-parser.js';
import { BBjCompletionProvider } from './bbj-completion-provider.js';
import { BBjDefinitionProvider } from './bbj-definition-provider.js';
import { BBjDocumentBuilder } from './bbj-document-builder.js';
import { BBjDocumentSymbolProvider } from './bbj-document-symbol-provider.js';
import { BBjDocumentUpdateHandler } from './bbj-document-update-handler.js';
import { BBjDocumentValidator } from './bbj-document-validator.js';
import { BBjHoverProvider } from './bbj-hover.js';
import { BBjIndexManager } from './bbj-index-manager.js';
import { BBjInlayHintProvider } from './bbj-inlay-hint-provider.js';
import { BBjCstNodeBuilder } from './bbj-cst-node-builder.js';
import { BbjLexer } from './bbj-lexer.js';
import { BbjLinker } from './bbj-linker.js';
import { skipAlternativesInErrors } from './bbj-no-alternative-error.js';
import { BBjNodeKindProvider } from './bbj-node-kind.js';
import { BBjAstNodeDescriptionProvider } from './bbj-nodedescription-provider.js';
import { BbjNameProvider, BbjScopeProvider } from './bbj-scope.js';
import { BbjScopeComputation } from './bbj-scope-local.js';
import { BBjTokenBuilder } from './bbj-token-builder.js';
import { BBjValidator, registerValidationChecks } from './bbj-validator.js';
import { BBjValueConverter } from './bbj-value-converter.js';
import { BBjWorkspaceManager } from './bbj-ws-manager.js';
import { BBjGeneratedModule, BBjGeneratedSharedModule } from './generated/module.js';
import { JavaInteropService } from './java-interop.js';
import { JavadocProvider } from './java-javadoc.js';
import { BBjTypeInferer, TypeInferer } from './bbj-type-inferer.js';
import { BBjSemanticTokenProvider } from './bbj-semantic-token-provider.js';
import { BBjSignatureHelpProvider } from './bbj-signature-help-provider.js';
import { BBjCPLService } from './bbj-cpl-service.js';
import { BBjParserService } from './bbj-parser-service.js';
import { BBjFormatService } from './bbj-format-service.js';
import { BBjDenumService } from './bbj-denum-service.js';
import { BBjFormatter } from './bbj-formatter.js';
import { BBjComposerCodeLensProvider } from './composer-codelens.js';
import { createChangeRecordingTextDocumentsConfiguration } from './bbj-kept-check.js';
import { logger } from './logger.js';


/**
 * Declaration of custom services - add your own service classes here.
 */
export type BBjAddedServices = {
    validation: {
        BBjValidator: BBjValidator
    },
    java: {
        JavaInteropService: JavaInteropService,
        JavadocProvider: JavadocProvider
    },
    types: {
        Inferer: TypeInferer
    },
    compiler: {
        BBjCPLService: BBjCPLService,
        BBjParserService: BBjParserService,
        BBjFormatService: BBjFormatService,
        BBjDenumService: BBjDenumService
    }
}

/**
 * Union of Langium default services and your custom services - use this as constructor parameter
 * of custom service classes.
 */
export type BBjServices = LangiumServices & BBjAddedServices

/**
 * Dependency injection module that overrides Langium default services and contributes the
 * declared custom services. The Langium defaults can be partially specified to override only
 * selected services, while the custom services must be fully specified.
 */
export const BBjModule: Module<BBjServices, PartialLangiumServices & BBjAddedServices> = {
    types: {
        Inferer: (services) => new BBjTypeInferer(services),
    },
    references: {
        ScopeComputation: (services) => new BbjScopeComputation(services),
        ScopeProvider: (services) => new BbjScopeProvider(services),
        NameProvider: () => new BbjNameProvider(),
        Linker: (services) => new BbjLinker(services)
    },
    validation: {
        BBjValidator: (services) => new BBjValidator(services),
        DocumentValidator: (services) => new BBjDocumentValidator(services)
    },
    java: {
        JavaInteropService: (services) => new JavaInteropService(services),
        JavadocProvider: () => new JavadocProvider()
    },
    compiler: {
        BBjCPLService: (services) => new BBjCPLService(services),
        BBjParserService: (services) => new BBjParserService(services),
        BBjFormatService: (services) => new BBjFormatService(services),
        BBjDenumService: (services) => new BBjDenumService(services),
    },
    documentation: {
        CommentProvider: () => new BBjCommentProvider(),
        DocumentationProvider: (services) => new BBjDocumentationProvider(services)
    },
    lsp: {
        DocumentSymbolProvider: (services) => new BBjDocumentSymbolProvider(services),
        DefinitionProvider: (services) => new BBjDefinitionProvider(services),
        HoverProvider: (services) => new BBjHoverProvider(services),
        CompletionProvider: (services) => new BBjCompletionProvider(services),
        SemanticTokenProvider: (services) => new BBjSemanticTokenProvider(services),
        SignatureHelp: (services) => new BBjSignatureHelpProvider(services),
        InlayHintProvider: (services) => new BBjInlayHintProvider(services),
        CodeActionProvider: (services) => new BBjCodeActionProvider(services),
        CodeLensProvider: () => new BBjComposerCodeLensProvider(),
        Formatter: (services) => new BBjFormatter(services),
    },
    parser: {
        LangiumParser: (services) => createBBjParser(services),
        CompletionParser: (services) => createBBjCompletionParser(services),
        ValueConverter: () => new BBjValueConverter(),
        TokenBuilder: () => new BBjTokenBuilder(),
        Lexer: services => new BbjLexer(services)
    },
    workspace: {
        AstNodeDescriptionProvider: (services) => new BBjAstNodeDescriptionProvider(services)
    }
};

let ambiguitiesReported = false;

/**
 * Chevrotain's parser internals (the `wrapper.lookaheadStrategy.logging` chain) are not part of
 * any published type — this narrow structural type describes only the shape this module reads
 * and writes, so the cast below doesn't need `any`.
 */
type ChevrotainParserInternals = {
    wrapper?: {
        lookaheadStrategy?: {
            logging?: (message: string) => void;
        };
    };
};

/**
 * Reroute Chevrotain's ambiguity logging (from chevrotain-allstar's LLStar
 * lookahead strategy) so it doesn't spam the LS output channel. The strategy
 * captures `this.logging` into its per-alternation prediction closures during
 * `finalize()`, so this MUST run before `finalize()` to take effect at runtime.
 */
function overrideAmbiguityLogging(parser: LangiumParser | LangiumCompletionParser): void {
    const lookaheadStrategy = (parser as unknown as ChevrotainParserInternals).wrapper?.lookaheadStrategy;
    if (lookaheadStrategy) {
        lookaheadStrategy.logging = (message: string) => {
            if (logger.isDebug()) {
                logger.debug(`Parser: ${message}`);
            } else if (!ambiguitiesReported) {
                ambiguitiesReported = true;
                logger.debug('Parser: Ambiguous Alternatives Detected. Enable bbj.debug to see details.');
            }
        }
    }
}

function createBBjParser(services: LangiumServices): LangiumParser {
    const parser = prepareLangiumParser(services);
    // Langium keeps the builder private and has no service for it.
    (parser as unknown as { nodeBuilder: CstNodeBuilder }).nodeBuilder = new BBjCstNodeBuilder();
    overrideAmbiguityLogging(parser);
    skipAlternativesInErrors(parser);
    parser.finalize();
    return parser;
}

/**
 * Mirror of Langium's createCompletionParser, but overriding ambiguity logging
 * before finalize(). Without a custom CompletionParser the default one keeps
 * chevrotain's console.log logging, leaking "Ambiguous Alternatives Detected"
 * noise during completion (the main LangiumParser is already handled above).
 */
function createBBjCompletionParser(services: LangiumServices): LangiumCompletionParser {
    const grammar = services.Grammar;
    const lexer = services.parser.Lexer;
    const parser = new BBjCompletionParser(services);
    createParser(grammar, parser, lexer.definition);
    overrideAmbiguityLogging(parser);
    skipAlternativesInErrors(parser);
    parser.finalize();
    return parser;
}

export const BBjSharedModule: Module<LangiumSharedServices, DeepPartial<LangiumSharedServices>> = {
    ServiceRegistry: (services: LangiumSharedServices) => new BBjServiceRegistry(services),
    lsp: {
        NodeKindProvider: () => new BBjNodeKindProvider(),
        DocumentUpdateHandler: (services) => new BBjDocumentUpdateHandler(services)
    },
    workspace: {
        DocumentBuilder: (services: LangiumSharedServices) => new BBjDocumentBuilder(services),
        WorkspaceManager: (services: LangiumSharedServices) => new BBjWorkspaceManager(services),
        IndexManager: (services: LangiumSharedServices) => new BBjIndexManager(services),
        // Records every incremental (or whole-document) change the client sends into
        // bbj-kept-check.ts's per-document change log, so a kept compiler check's diagnostics
        // can be re-placed on their shifted lines between saves under the on-save trigger.
        TextDocuments: () => new NormalizedTextDocuments(createChangeRecordingTextDocumentsConfiguration())
    },
}

/**
 * Create the full set of services required by Langium.
 *
 * First inject the shared services by merging two modules:
 *  - Langium default shared services
 *  - Services generated by langium-cli
 *
 * Then inject the language-specific services by merging three modules:
 *  - Langium default language-specific services
 *  - Services generated by langium-cli
 *  - Services specified in this file
 *
 * @param context Optional module context with the LSP connection
 * @returns An object wrapping the shared services and the language-specific services
 */
export function createBBjServices(context: DefaultSharedModuleContext): {
    shared: LangiumSharedServices,
    BBj: BBjServices
} {
    const shared = inject(
        createDefaultSharedModule(context),
        BBjGeneratedSharedModule,
        BBjSharedModule
    );
    const BBj = inject(
        createDefaultModule({ shared }),
        BBjGeneratedModule,
        BBjModule
    );
    shared.ServiceRegistry.register(BBj);
    registerValidationChecks(BBj);
    return { shared, BBj };
}


