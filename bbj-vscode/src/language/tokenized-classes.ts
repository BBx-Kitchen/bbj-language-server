/**
 * Decides which unresolved names are only unresolved because a USE names a tokenized file
 * (#764, #90). BBj runs such code, but the classes in the file cannot be read, so the USE carries
 * one warning and nothing that follows from it is reported.
 *
 * A class name is always traced back to the USE (or the inline `::file::Class` form) that
 * introduces it, in the program that contains the name. Names from missing files, and names that
 * no USE introduces, are therefore never covered.
 */
import { AstNode, AstUtils, Reference, ReferenceInfo, URI } from 'langium';
import { getClass } from './bbj-nodedescription-provider.js';
import { BBjClassNamePattern, BBjPathPattern, collectAllUseStatements, isInstanceAccessAssignment } from './bbj-scope.js';
import type { BBjWorkspaceManager } from './bbj-ws-manager.js';
import {
    BbjClass, Expression, QualifiedClass, SymbolRef, Use, isArrayDecl, isAssignment, isBBjTypeRef, isBbjClass,
    isCastExpression, isConstructorCall, isFieldDecl, isMemberCall, isMethodCall, isMethodDecl, isProgram,
    isSimpleTypeRef, isSymbolRef, isUse, isVariableDecl
} from './generated/ast.js';

export function tokenizedFileMessage(file: URI): string {
    return `Found '${file.fsPath}', but the file is tokenized, so its classes cannot be checked.`;
}

/** The tokenized file that `use` names, if it names one. */
function tokenizedFileOfUse(use: Use, wsManager: BBjWorkspaceManager): URI | undefined {
    const path = use.bbjFilePath?.match(BBjPathPattern)?.[1];
    return path === undefined ? undefined : wsManager.findTokenizedUseTarget(path, AstUtils.getDocument(use).uri);
}

/** The tokenized files that the USE statements of the program around `node` name, as uri strings. */
export function tokenizedFilesInUse(node: AstNode, wsManager: BBjWorkspaceManager): Set<string> {
    const program = AstUtils.getContainerOfType(node, isProgram);
    const files = program ? collectAllUseStatements(program).map(use => tokenizedFileOfUse(use, wsManager)?.toString()) : [];
    return new Set(files.filter(file => file !== undefined));
}

/** The tokenized file that `node` names inline as `::file::Class`, if it is such a reference. */
export function tokenizedFileOfInlineReference(node: AstNode, wsManager: BBjWorkspaceManager): URI | undefined {
    const path = isBBjTypeRef(node) ? node.klass.$refText.match(BBjClassNamePattern)?.[1] : undefined;
    return path === undefined ? undefined : wsManager.findTokenizedUseTarget(path, AstUtils.getDocument(node).uri);
}

/** Whether `type` is unresolved because its class is in a tokenized file. */
export function isTokenizedClass(type: QualifiedClass | undefined, wsManager: BBjWorkspaceManager): boolean {
    if (!type || getClass(type)) {
        return false;
    }
    if (isBBjTypeRef(type)) {
        return tokenizedFileOfInlineReference(type, wsManager) !== undefined
            || isTokenizedClassName(type.klass.$refText, type, wsManager);
    }
    return isSimpleTypeRef(type) && isTokenizedClassName(type.simpleClass.$refText, type, wsManager);
}

/** Whether the linking error of `info` only follows from a tokenized file. */
export function followsFromTokenizedFile(info: ReferenceInfo, wsManager: BBjWorkspaceManager): boolean {
    const container = info.container;
    if (isUse(container)) {
        return info.property === 'bbjClass' && tokenizedFileOfUse(container, wsManager) !== undefined;
    }
    if (isMemberCall(container)) {
        return hasTokenizedType(container.receiver, wsManager);
    }
    if (isSymbolRef(container)) {
        return isUnresolvedSymbolTokenized(container, wsManager);
    }
    return (isBBjTypeRef(container) || isSimpleTypeRef(container)) && isTokenizedClass(container, wsManager);
}

function isTokenizedClassName(name: string, node: AstNode, wsManager: BBjWorkspaceManager): boolean {
    const program = AstUtils.getContainerOfType(node, isProgram);
    return program !== undefined && collectAllUseStatements(program).some(use =>
        use.bbjClass?.$refText.toLowerCase() === name.toLowerCase() && tokenizedFileOfUse(use, wsManager) !== undefined);
}

/** An unresolved `#name` can be inherited from a tokenized class; any other name can be the class itself. */
function isUnresolvedSymbolTokenized(symbol: SymbolRef, wsManager: BBjWorkspaceManager): boolean {
    if (symbol.instanceAccess || isInstanceAccessAssignment(symbol)) {
        const klass = AstUtils.getContainerOfType(symbol, isBbjClass);
        return klass !== undefined && inheritsTokenizedClass(klass, wsManager);
    }
    return isTokenizedClassName(symbol.symbol.$refText, symbol, wsManager);
}

function inheritsTokenizedClass(klass: BbjClass, wsManager: BBjWorkspaceManager, visited = new Set<BbjClass>()): boolean {
    if (visited.has(klass)) {
        return false;
    }
    visited.add(klass);
    return klass.extends.some(type => {
        const superType = getClass(type);
        return isBbjClass(superType) ? inheritsTokenizedClass(superType, wsManager, visited) : isTokenizedClass(type, wsManager);
    });
}

/** Whether members of `type` can be missing because it is, or inherits, a class of a tokenized file. */
function hasTokenizedMembers(type: QualifiedClass | undefined, wsManager: BBjWorkspaceManager): boolean {
    const klass = getClass(type);
    return isBbjClass(klass) ? inheritsTokenizedClass(klass, wsManager) : isTokenizedClass(type, wsManager);
}

/** Follows `expression` to its type the way the type inferer does (see bbj-type-inferer.ts). */
function hasTokenizedType(expression: Expression, wsManager: BBjWorkspaceManager, visited = new Set<AstNode>()): boolean {
    if (visited.has(expression)) {
        return false;
    }
    visited.add(expression);
    if (isMethodCall(expression)) {
        return hasTokenizedType(expression.method, wsManager, visited);
    }
    if (isConstructorCall(expression)) {
        return hasTokenizedMembers(expression.klass, wsManager);
    }
    if (isCastExpression(expression)) {
        return hasTokenizedMembers(expression.castType, wsManager);
    }
    if (isBBjTypeRef(expression)) {
        return hasTokenizedMembers(expression, wsManager);
    }
    if (!isSymbolRef(expression) && !isMemberCall(expression)) {
        return false;
    }
    const reference = isSymbolRef(expression) ? expression.symbol : expression.member;
    const target = reference && targetOf(reference);
    if (target) {
        if (isAssignment(target)) {
            return hasTokenizedType(target.value, wsManager, visited);
        }
        if (isBbjClass(target)) {
            return inheritsTokenizedClass(target, wsManager);
        }
        if (isFieldDecl(target) || isArrayDecl(target) || isVariableDecl(target)) {
            return hasTokenizedMembers(target.type, wsManager);
        }
        return isMethodDecl(target) && hasTokenizedMembers(target.returnType, wsManager);
    }
    return isSymbolRef(expression)
        ? isUnresolvedSymbolTokenized(expression, wsManager)
        : hasTokenizedType(expression.receiver, wsManager, visited);
}

function targetOf(reference: Reference): AstNode | undefined {
    try {
        return reference.ref;
    } catch {
        // Langium throws on cyclic reference resolution.
        return undefined;
    }
}
