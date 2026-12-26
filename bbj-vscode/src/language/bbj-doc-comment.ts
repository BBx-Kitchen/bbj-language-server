import { AstNode, AstUtils, JSDocComment, JSDocDocumentationProvider, JSDocParagraph, JSDocRenderOptions, JSDocTag, LangiumDocuments, NameProvider, isJSDoc, parseJSDoc } from 'langium';
import type { LangiumServices } from 'langium/lsp';
import { BbjClass, ClassMember, isBbjClass, isProgram } from './generated/ast.js';
import { logger } from './logger.js';

/**
 * Parses a `/** ... *\/` doc comment. A block tag whose text starts with an inline tag
 * (`@throws {@link X} when bad`) has that text as its content; Langium's parser leaves the
 * tag empty and puts the text in a paragraph of its own after it.
 */
export function parseDocComment(comment: string): JSDocComment {
    const doc = parseJSDoc(comment);
    for (let i = doc.elements.length - 2; i >= 0; i--) {
        const element = doc.elements[i];
        const next = doc.elements[i + 1];
        // Text after an empty line does not match: the empty line is part of the tag's content.
        if (isBlockTag(element) && element.content.inlines.length === 0 && !isBlockTag(next)) {
            Object.assign(element, { content: next });
            doc.elements.splice(i + 1, 1);
        }
    }
    return doc;
}

/**
 * Renders a parsed `/** ... *\/` doc comment the way Javadoc presents it: a deprecation
 * notice first, then the summary, then Parameters, Returns, Throws, See and Since sections.
 * Tags it does not know keep Langium's default rendering, after the known sections.
 *
 * Langium's own `JSDocComment.toMarkdown()` renders every block tag as `*@param* — text`,
 * one paragraph per tag, and leaves `{@code x}` as `{*@code* — x}`.
 *
 * @param doc        the parsed comment ({@link parseDocComment})
 * @param renderLink resolves `{@link X}` to a markdown link; `undefined` falls back to Langium's default
 * @param omitParameters leave out the Parameters section (signature help shows each parameter's text itself)
 */
export function renderDocComment(doc: JSDocComment, renderLink?: JSDocRenderOptions['renderLink'], omitParameters = false): string {
    // An unresolved `{@link X label}` shows its label (Langium's default shows only X);
    // a URL stays a link.
    const link = (target: string, display: string) => renderLink?.(target, display)
        ?? (/^[a-z][a-z0-9+.-]*:/i.test(target) ? `[${display}](${target})` : display);
    const options: JSDocRenderOptions = {
        renderLink: link,
        renderTag: (tag) => tag.inline ? renderInlineTag(tag, link) : undefined
    };
    const summary: string[] = [];
    const params: string[] = [];
    const returns: string[] = [];
    const throws: string[] = [];
    const sees: string[] = [];
    const deprecated: string[] = [];
    const since: string[] = [];
    const authors: string[] = [];
    const versions: string[] = [];
    const others: string[] = [];

    for (const element of doc.elements) {
        if (!isBlockTag(element)) {
            const text = normalizeLines(element.toMarkdown(options));
            if (text) {
                summary.push(text);
            }
            continue;
        }
        const content = oneLine(element.content.toMarkdown(options));
        switch (element.name) {
            case 'param':
                params.push(namedItem(element, options));
                break;
            case 'return':
            case 'returns':
                returns.push(content);
                break;
            case 'throws':
            case 'exception':
                throws.push(namedItem(element, options));
                break;
            case 'see':
                sees.push(startsWithInlineTag(element) ? `- ${content}` : seeItem(content, renderLink));
                break;
            case 'deprecated':
                deprecated.push(content);
                break;
            case 'since':
                since.push(content);
                break;
            case 'author':
                authors.push(content);
                break;
            case 'version':
                versions.push(content);
                break;
            default:
                others.push(element.toMarkdown(options));
        }
    }

    const sections: string[] = [];
    if (deprecated.length > 0) {
        sections.push(`**Deprecated** ${deprecated.join(' ')}`.trimEnd());
    }
    sections.push(...summary);
    if (params.length > 0 && !omitParameters) {
        sections.push(`**Parameters**\n${params.join('\n')}`);
    }
    if (returns.length > 0) {
        sections.push(`**Returns** ${returns.join(' ')}`.trimEnd());
    }
    if (throws.length > 0) {
        sections.push(`**Throws**\n${throws.join('\n')}`);
    }
    if (sees.length > 0) {
        sections.push(`**See**\n${sees.join('\n')}`);
    }
    if (since.length > 0) {
        sections.push(`**Since** ${since.join(', ')}`.trimEnd());
    }
    if (versions.length > 0) {
        sections.push(`**Version** ${versions.join(', ')}`.trimEnd());
    }
    if (authors.length > 0) {
        sections.push(`**Author** ${authors.join(', ')}`.trimEnd());
    }
    sections.push(...others);
    return sections.join('\n\n');
}

/**
 * Each `@param` text by parameter name, lower case (BBj names are case-insensitive).
 *
 * @param doc        the parsed comment ({@link parseDocComment})
 * @param renderLink as for {@link renderDocComment}
 */
export function docCommentParameters(doc: JSDocComment, renderLink?: JSDocRenderOptions['renderLink']): Map<string, string> {
    const link = (target: string, display: string) => renderLink?.(target, display) ?? display;
    const options: JSDocRenderOptions = {
        renderLink: link,
        renderTag: (tag) => tag.inline ? renderInlineTag(tag, link) : undefined
    };
    const result = new Map<string, string>();
    for (const tag of doc.getTags('param')) {
        const [name, text] = splitName(tag, options);
        const key = name.replace(/^`|`$/g, '').toLowerCase(); // `@param {@code p_a} text`
        if (key && !result.has(key)) {
            result.set(key, text);
        }
    }
    return result;
}

function isBlockTag(element: JSDocParagraph | JSDocTag): element is JSDocTag {
    return 'name' in element && !element.inline;
}

function startsWithInlineTag(tag: JSDocTag): boolean {
    return tag.content.inlines.length > 0 && 'name' in tag.content.inlines[0];
}

/**
 * `{@code x}` and `{@literal x}` as inline code, links through `link`; other inline tags keep
 * Langium's rendering. Langium's own link rendering ends the target at the first space, also
 * inside a parameter list: `{@link #add(BBjNumber, BBjNumber) label}`.
 */
function renderInlineTag(tag: JSDocTag, link: (target: string, display: string) => string): string | undefined {
    const text = tag.content.toString().trim();
    if (tag.name === 'code' || tag.name === 'literal') {
        return `\`${text}\``;
    }
    if (tag.name === 'link' || tag.name === 'linkplain' || tag.name === 'linkcode') {
        const [target] = /^(?:\([^)]*\)|\S)*/.exec(text)!;
        const display = text.substring(target.length).trim() || target;
        return link(target, tag.name === 'linkcode' ? `\`${display}\`` : display);
    }
    return undefined;
}

/** The name a `@param` or `@throws` text starts with, a word or an inline tag, and the text after it. */
function splitName(tag: JSDocTag, options: JSDocRenderOptions): [name: string, text: string] {
    const content = oneLine(tag.content.toMarkdown(options));
    const name = startsWithInlineTag(tag)
        ? oneLine(tag.content.inlines[0].toMarkdown(options))
        : /^\S*/.exec(content)![0];
    return [name, content.substring(name.length).trim()];
}

/** `name rest of text` as a list item `- \`name\` — rest of text`; a name that is a link stays one. */
function namedItem(tag: JSDocTag, options: JSDocRenderOptions): string {
    const [name, text] = splitName(tag, options);
    const isMarkdown = startsWithInlineTag(tag) && /^[[`]/.test(name);
    const item = !name || isMarkdown ? `- ${name}` : `- \`${name}\``;
    return text ? `${item} — ${text}` : item;
}

/** `@see X more text`: X becomes a link to its definition when it resolves. */
function seeItem(content: string, renderLink?: JSDocRenderOptions['renderLink']): string {
    const match = /^([\w.#$!%]+(?:\([^)]*\))?)(\s+[\s\S]*)?$/.exec(content);
    if (!match) {
        return `- ${content}`;
    }
    const [, target, rest] = match;
    return `- ${renderLink?.(target, target) ?? target}${rest ?? ''}`;
}

/** Drops the indentation a comment line keeps after its `*`, outside fenced code blocks. */
function normalizeLines(text: string): string {
    let fenced = false;
    return text.split('\n').map(line => {
        if (line.trimStart().startsWith('```')) {
            fenced = !fenced;
            return line.trimStart();
        }
        return fenced ? line : line.trim();
    }).join('\n').trim();
}

/** A tag's text on one line, so it stays inside its list item or heading line. */
function oneLine(text: string): string {
    return text.split('\n').map(line => line.trim()).filter(line => line.length > 0).join(' ');
}

/**
 * Langium's JSDoc documentation provider with BBj's rendering ({@link renderDocComment}).
 * Link resolution (`{@link X}` to X's definition) stays Langium's.
 */
export class BBjDocumentationProvider extends JSDocDocumentationProvider {
    protected readonly nameProvider: NameProvider;
    protected readonly langiumDocuments: LangiumDocuments;

    constructor(services: LangiumServices) {
        super(services);
        this.nameProvider = services.references.NameProvider;
        this.langiumDocuments = services.shared.workspace.LangiumDocuments;
    }

    /**
     * Javadoc member links as well as Langium's name links: `#member` names a field or method of
     * the documented node's class, `Class#member` one of the BBj class `Class`; a `(...)`
     * parameter list after the member is ignored. BBj names compare without case (#774).
     */
    override documentationLinkRenderer(node: AstNode, name: string, display: string): string | undefined {
        const hash = name.indexOf('#');
        if (hash < 0) {
            return super.documentationLinkRenderer(node, name, display);
        }
        const className = name.substring(0, hash);
        const memberName = name.substring(hash + 1).replace(/\(.*$/, '').toLowerCase();
        const klass = className ? this.findBbjClass(node, className) : AstUtils.getContainerOfType(node, isBbjClass);
        const member = klass?.members.find((m: ClassMember) => m.name?.toLowerCase() === memberName);
        return member ? this.linkTo(member, display) : undefined;
    }

    /** The BBj class named `name`: in the documented node's program first, then in the index. */
    protected findBbjClass(node: AstNode, name: string): BbjClass | undefined {
        const simple = name.split('.').pop()!.toLowerCase();
        const local = this.findClassInProgram(AstUtils.getContainerOfType(node, isProgram), simple);
        if (local) {
            return local;
        }
        // By type: the index keeps each document's classes apart until that document changes.
        const description = this.indexManager.allElements(BbjClass.$type).find(e => e.name.toLowerCase() === simple);
        const indexed = description?.node ?? (description && this.langiumDocuments.hasDocument(description.documentUri)
            ? this.findClassInProgram(this.langiumDocuments.getDocument(description.documentUri)!.parseResult.value, simple)
            : undefined);
        return isBbjClass(indexed) ? indexed : undefined;
    }

    /** The class with the lower-case name `name`; the grammar allows classes only as a program's own statements. */
    protected findClassInProgram(program: AstNode | undefined, name: string): BbjClass | undefined {
        return isProgram(program)
            ? program.statements.find((s): s is BbjClass => isBbjClass(s) && s.name?.toLowerCase() === name)
            : undefined;
    }

    /** A markdown link to `target`'s name, in the form Langium's own links use (`uri#Lline,col`). */
    protected linkTo(target: AstNode, display: string): string | undefined {
        const nameNode = this.nameProvider.getNameNode(target) ?? target.$cstNode;
        if (!nameNode) {
            return undefined;
        }
        const { line, character } = nameNode.range.start;
        const uri = AstUtils.getDocument(target).uri.with({ fragment: `L${line + 1},${character + 1}` });
        return `[${display}](${uri.toString()})`;
    }

    override getDocumentation(node: AstNode): string | undefined {
        const comment = this.commentProvider.getComment(node);
        if (!comment || !isJSDoc(comment)) {
            return undefined;
        }
        try {
            return renderDocComment(parseDocComment(comment), (link, display) => this.documentationLinkRenderer(node, link, display));
        } catch (e) {
            // An error here would end the completion list at this item: show the comment as it is.
            logger.warn(`Rendering a doc comment failed: ${String(e)}`);
            return comment;
        }
    }

    /**
     * Documentation for signature help: the comment without its Parameters section, and each
     * `@param` text by lower-case parameter name. `undefined` when the node has no doc comment.
     */
    getSignatureDocumentation(node: AstNode): { documentation: string, parameters: Map<string, string> } | undefined {
        const comment = this.commentProvider.getComment(node);
        if (!comment || !isJSDoc(comment)) {
            return undefined;
        }
        const doc = parseDocComment(comment);
        const renderLink = (link: string, display: string) => this.documentationLinkRenderer(node, link, display);
        return {
            documentation: renderDocComment(doc, renderLink, true),
            parameters: docCommentParameters(doc, renderLink)
        };
    }
}
